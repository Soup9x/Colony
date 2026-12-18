import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { RpcError } from '@colony/sdk/ipc';

/**
 * sdk.http.fetch, run by the core on a module's behalf. Modules have no network access of
 * their own; every request here is checked against the hosts the admin approved.
 */

export const HTTP_LIMITS = {
  maxResponseBytes: 5 * 1024 * 1024,
  maxRequestBytes: 1024 * 1024,
  maxRedirects: 5,
  defaultTimeoutMs: 10_000,
  maxTimeoutMs: 60_000,
};

export interface ModuleHttpRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  insecureTls?: boolean;
}

export interface ModuleHttpResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: string;
}

const deny = (msg: string) => new RpcError(msg, 'ERR_PERMISSION');

/** Does `allow` (manifest permissions.network + integration hosts) permit this URL? */
export function hostAllowed(url: URL, allow: string[]): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return allow.some((entry) => {
    const [h = '', p] = entry.toLowerCase().split(/:(?=\d+$)/);
    if (p && p !== port) return false;
    if (h.startsWith('*.')) return host.endsWith(h.slice(1)) && host.length > h.length - 1;
    return host === h;
  });
}

/** Loopback, link-local (cloud metadata) and unspecified addresses. */
export function isSensitiveAddress(addr: string): boolean {
  const a = addr.toLowerCase().replace(/^::ffff:/, '');
  if (isIP(a) === 4) {
    const [x, y] = a.split('.').map(Number);
    return x === 127 || x === 0 || (x === 169 && y === 254);
  }
  return (
    a === '::1' ||
    a === '::' ||
    a.startsWith('fe8') ||
    a.startsWith('fe9') ||
    a.startsWith('fea') ||
    a.startsWith('feb')
  );
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-authorization',
  'te',
  'trailer',
  'host',
  'content-length',
]);

/** DNS resolver; injectable for tests. */
export type Resolver = (
  hostname: string,
  cb: (err: NodeJS.ErrnoException | null, addrs: LookupAddress[]) => void,
) => void;
const systemResolver: Resolver = (hostname, cb) =>
  dnsLookup(hostname, { all: true }, (err, addrs) => cb(err, addrs));

export async function moduleFetch(
  req: ModuleHttpRequest,
  allow: string[],
  resolver: Resolver = systemResolver,
): Promise<ModuleHttpResponse> {
  const timeoutMs = Math.min(
    Math.max(req.timeoutMs ?? HTTP_LIMITS.defaultTimeoutMs, 100),
    HTTP_LIMITS.maxTimeoutMs,
  );
  const deadline = Date.now() + timeoutMs;
  if (req.body && Buffer.byteLength(req.body) > HTTP_LIMITS.maxRequestBytes) {
    throw new RpcError('Request body is larger than 1 MB.', 'ERR_TOO_LARGE');
  }
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    throw new RpcError(`Invalid URL: ${req.url}`, 'ERR_INVALID');
  }
  let method = (req.method ?? 'GET').toUpperCase();
  let body = req.body;
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.headers ?? {})) {
    if (!HOP_BY_HOP.has(k.toLowerCase())) headers[k.toLowerCase()] = String(v);
  }
  headers['user-agent'] ??= 'Colony';

  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new RpcError(
        `Only http and https URLs are allowed (got ${url.protocol}).`,
        'ERR_INVALID',
      );
    }
    if (!hostAllowed(url, allow)) {
      throw deny(
        `This module may not connect to ${url.host}. Allowed hosts: ${allow.length ? allow.join(', ') : 'none'}.`,
      );
    }
    const res = await requestOnce(
      url,
      method,
      headers,
      body,
      deadline,
      req.insecureTls === true,
      allow,
      resolver,
    );
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      if (hop >= HTTP_LIMITS.maxRedirects) throw new RpcError('Too many redirects.', 'ERR_HTTP');
      const next = new URL(res.headers.location, url);
      if (next.host !== url.host) {
        delete headers.authorization;
        delete headers.cookie;
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }
      url = next;
      continue;
    }
    return res;
  }
}

function requestOnce(
  url: URL,
  method: string,
  headers: Record<string, string>,
  body: string | undefined,
  deadline: number,
  insecureTls: boolean,
  allow: string[],
  resolver: Resolver,
): Promise<ModuleHttpResponse> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // Only an allowlist entry that *is* the address (a literal IP or "localhost") approves a
  // loopback/link-local target. An approved name that resolves there (DNS rebinding) does not.
  const literal = isIP(host) !== 0 || host.toLowerCase() === 'localhost';
  const literalAllowed =
    literal && allow.some((a) => a.split(/:(?=\d+$)/)[0]?.toLowerCase() === host.toLowerCase());
  const lookup = (
    hostname: string,
    opts: object,
    cb: (
      err: NodeJS.ErrnoException | null,
      address: string | LookupAddress[],
      family?: number,
    ) => void,
  ) => {
    const wantAll = (opts as { all?: boolean }).all === true;
    resolver(hostname, (err, list) => {
      if (err) return cb(err, []);
      if (!literalAllowed && list.some((a) => isSensitiveAddress(a.address))) {
        return cb(
          Object.assign(new Error(`${hostname} resolves to a loopback or link-local address`), {
            code: 'ERR_PERMISSION',
          }),
          [],
        );
      }
      if (wantAll) return cb(null, list);
      const first = list[0];
      if (!first)
        return cb(
          Object.assign(new Error(`${hostname} has no addresses`), { code: 'ENOTFOUND' }),
          [],
        );
      cb(null, first.address, first.family);
    });
  };

  return new Promise((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new RpcError('Request timed out.', 'ERR_TIMEOUT'));
    if (isIP(host) && !literalAllowed && isSensitiveAddress(host)) {
      return reject(deny(`Connecting to ${host} is not allowed.`));
    }
    const mod = url.protocol === 'https:' ? https : http;
    const r = mod.request(
      url,
      {
        method,
        headers:
          body !== undefined
            ? { ...headers, 'content-length': String(Buffer.byteLength(body)) }
            : headers,
        lookup: lookup as never,
        rejectUnauthorized: !insecureTls,
        timeout: remaining,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > HTTP_LIMITS.maxResponseBytes) {
            res.destroy();
            reject(new RpcError('Response is larger than 5 MB.', 'ERR_TOO_LARGE'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          const out: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers))
            if (v !== undefined) out[k] = Array.isArray(v) ? v.join(', ') : v;
          const status = res.statusCode ?? 0;
          resolve({
            status,
            ok: status >= 200 && status < 300,
            headers: out,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', (e) => reject(new RpcError(e.message, 'ERR_HTTP')));
      },
    );
    const timer = setTimeout(() => r.destroy(new Error('timeout')), remaining);
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (e.message === 'timeout') return reject(new RpcError('Request timed out.', 'ERR_TIMEOUT'));
      if (e.code === 'ERR_PERMISSION') return reject(deny(e.message));
      reject(new RpcError(`Request to ${url.host} failed: ${e.code ?? e.message}`, 'ERR_HTTP'));
    });
    r.on('close', () => clearTimeout(timer));
    r.end(body);
  });
}
