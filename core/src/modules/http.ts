import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { rootCertificates } from 'node:tls';
import { hostAllowed } from '@colony/sdk';
import { HTTP_STREAM_MAX_MS, RpcError } from '@colony/sdk/ipc';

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
  /** sdk.http.stream: the longest silence, and the whole answer. */
  defaultIdleMs: 60_000,
  maxIdleMs: 300_000,
  maxStreamMs: HTTP_STREAM_MAX_MS,
};

export interface ModuleHttpRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  /**
   * PEM certificates to trust for this request, on top of the usual ones: the CA of a
   * homelab service (Caddy's `tls internal` root, an internal CA) or its self-signed
   * certificate. The certificate is still checked, name included.
   */
  caCert?: string;
  /** The answer's body as base64 instead of text. */
  encoding?: 'base64';
}

export interface ModuleHttpResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: string;
}

export { hostAllowed };

const deny = (msg: string) => new RpcError(msg, 'ERR_PERMISSION');

/** An IPv6 address as 16 bytes (any spelling: compressed, full, with a dotted IPv4 tail). */
function ipv6Bytes(a: string): number[] | null {
  let s = a;
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const [w, x, y, z] = v4[1]!.split('.').map(Number) as [number, number, number, number];
    s =
      s.slice(0, -v4[1]!.length) + `${((w << 8) | x).toString(16)}:${((y << 8) | z).toString(16)}`;
  }
  const [head = '', tail] = s.split('::');
  const parts = (p: string) => (p ? p.split(':') : []);
  const h = parts(head);
  const t = tail === undefined ? [] : parts(tail);
  const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  if (groups.length !== 8) return null;
  return groups.flatMap((g) => {
    const n = parseInt(g, 16);
    return [n >> 8, n & 255];
  });
}

function sensitiveV4(a: string): boolean {
  const [x, y] = a.split('.').map(Number);
  return x === 127 || x === 0 || (x === 169 && y === 254);
}

/**
 * Loopback, link-local (cloud metadata) and unspecified addresses, however they're written:
 * IPv4, IPv6, and IPv4 inside IPv6 (mapped `::ffff:`, compatible `::`, NAT64 `64:ff9b::`).
 */
export function isSensitiveAddress(addr: string): boolean {
  const a = addr
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/%.*$/, '');
  if (isIP(a) === 4) return sensitiveV4(a);
  if (isIP(a) !== 6) return false;
  const b = ipv6Bytes(a);
  if (!b) return true; // can't read it: don't connect
  const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  const tailV4 = b.slice(12).join('.');
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return sensitiveV4(tailV4); // mapped
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zero(4, 12))
    return sensitiveV4(tailV4); // NAT64
  if (zero(0, 12)) return zero(12, 15) ? b[15]! <= 1 : sensitiveV4(tailV4); // ::, ::1, ::a.b.c.d
  return b[0] === 0xfe && (b[1]! & 0xc0) === 0x80; // fe80::/10 link-local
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

interface RawResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  body: Buffer;
}

/**
 * A GET for the core itself (not for modules): any http(s) host, following redirects, with
 * the same guard as modules (never loopback or link-local, however the address is written or
 * resolved), TLS verified, and the body as bytes, at most `maxBytes`.
 */
export async function guardedGet(
  input: string,
  opts: { maxBytes: number; timeoutMs: number; accept?: string },
  resolver: Resolver = systemResolver,
): Promise<RawResponse & { url: string }> {
  const deadline = Date.now() + opts.timeoutMs;
  const headers: Record<string, string> = { 'user-agent': 'Colony', accept: opts.accept ?? '*/*' };
  let url = new URL(input);
  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new RpcError('Only http and https addresses work.', 'ERR_INVALID');
    }
    const res = await requestOnce(
      url,
      'GET',
      headers,
      undefined,
      deadline,
      undefined,
      [],
      resolver,
      opts.maxBytes,
    );
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      if (hop >= HTTP_LIMITS.maxRedirects) throw new RpcError('Too many redirects.', 'ERR_HTTP');
      url = new URL(res.headers.location, url);
      continue;
    }
    return { ...res, url: url.toString() };
  }
}

/**
 * http → https on the same host, both on their usual ports: the server moving a request to
 * TLS. The allowlist names the host (with the port of the address the admin gave, for
 * integrations and widgets), so this stays within what was approved.
 */
function isTlsUpgrade(from: URL, to: URL): boolean {
  return (
    from.protocol === 'http:' &&
    to.protocol === 'https:' &&
    from.hostname === to.hostname &&
    from.port === '' &&
    to.port === ''
  );
}

export interface ModuleFetchOptions {
  /**
   * Hosts the admin entered themselves in this module's widgets (`"widgets"` in
   * permissions.network). A GET or HEAD that starts at one of them may be redirected to
   * hosts outside the allowlist, as feeds and calendars often are (a CDN, a new address).
   * Every hop still passes the address guard, and a hop outside the allowlist never reaches
   * loopback or link-local addresses. Fixed hosts from the manifest and integrations get no
   * such leeway.
   */
  openRedirectsFrom?: string[];
  /** Hand over the text of a 2xx answer as it arrives instead of returning it. */
  stream?: StreamSink;
}

export interface StreamSink {
  onText(text: string): void;
  idleTimeoutMs?: number;
  signal?: AbortSignal;
}

export async function moduleFetch(
  req: ModuleHttpRequest,
  allow: string[],
  resolver: Resolver = systemResolver,
  opts: ModuleFetchOptions = {},
): Promise<ModuleHttpResponse> {
  const timeoutMs = opts.stream
    ? HTTP_LIMITS.maxStreamMs
    : Math.min(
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
  const openRedirects =
    (method === 'GET' || method === 'HEAD') && hostAllowed(url, opts.openRedirectsFrom ?? []);
  let previous: URL | null = null;
  const ca = req.caCert ? trustedWith(req.caCert) : undefined;

  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new RpcError(
        `Only http and https URLs are allowed (got ${url.protocol}).`,
        'ERR_INVALID',
      );
    }
    // A redirect may leave the allowlist only as described above; the first URL never does.
    const listed = hostAllowed(url, allow) || (previous !== null && isTlsUpgrade(previous, url));
    if (!listed && !(previous !== null && openRedirects)) {
      throw deny(
        `This module may not connect to ${url.host}${previous ? ` (redirected from ${previous.host})` : ''}. Allowed hosts: ${allow.length ? allow.join(', ') : 'none'}.`,
      );
    }
    const raw = await requestOnce(
      url,
      method,
      headers,
      body,
      deadline,
      // Outside the allowlist no entry speaks for the target: not a literal loopback one, and
      // not the certificates given for the approved hosts.
      listed ? ca : undefined,
      listed ? allow : [],
      resolver,
      HTTP_LIMITS.maxResponseBytes,
      opts.stream,
    );
    const res = { ...raw, body: raw.body.toString(req.encoding ?? 'utf8') };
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
      previous = url;
      url = next;
      continue;
    }
    return res;
  }
}

/** The certificates a request with `caCert` trusts: Node's usual ones, plus these. */
export function trustedWith(pem: string): string[] {
  const certs = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) ?? [];
  if (!certs.length) throw new RpcError('caCert holds no PEM certificate.', 'ERR_INVALID');
  for (const c of certs) {
    try {
      new X509Certificate(c);
    } catch {
      throw new RpcError("caCert holds a certificate that can't be read.", 'ERR_INVALID');
    }
  }
  return [...rootCertificates, ...certs];
}

/**
 * Keeps a connection to `host` away from loopback and link-local addresses, however they are
 * written or resolved. Only an allowlist entry that *is* the address (a literal IP or
 * "localhost") approves such a target; an approved name that resolves there (DNS rebinding)
 * does not.
 */
export function addressGuard(host: string, allow: string[], resolver: Resolver = systemResolver) {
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
  return { denied: isIP(host) !== 0 && !literalAllowed && isSensitiveAddress(host), lookup };
}

function requestOnce(
  url: URL,
  method: string,
  headers: Record<string, string>,
  body: string | undefined,
  deadline: number,
  ca: string[] | undefined,
  allow: string[],
  resolver: Resolver,
  maxBytes: number,
  stream?: StreamSink,
): Promise<RawResponse> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const guard = addressGuard(host, allow, resolver);

  return new Promise((resolve, reject) => {
    const signal = stream?.signal;
    const aborted = () => new RpcError('The request was aborted.', 'ERR_ABORTED');
    if (signal?.aborted) return reject(aborted());
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new RpcError('Request timed out.', 'ERR_TIMEOUT'));
    if (guard.denied) return reject(deny(`Connecting to ${host} is not allowed.`));
    const mod = url.protocol === 'https:' ? https : http;
    /** Why this side ended the request, when it did. */
    let stopped: RpcError | null = null;
    const stop = (why: RpcError) => {
      stopped ??= why;
      r.destroy(why);
    };
    const timedOut = () => stop(new RpcError('Request timed out.', 'ERR_TIMEOUT'));
    const onAbort = () => stop(aborted());
    const r = mod.request(
      url,
      {
        method,
        headers:
          body !== undefined
            ? { ...headers, 'content-length': String(Buffer.byteLength(body)) }
            : headers,
        lookup: guard.lookup as never,
        // Always: no caller, and so no module, can turn this off.
        rejectUnauthorized: true,
        // A certificate that was given is trusted itself, also when another one issued it (ESXi's
        // own are like that). Its name and dates, and the chain up to it, are still checked.
        ...(ca ? { ca, allowPartialTrustChain: true } : {}),
        // Of the socket: how long it may stay silent.
        timeout: stream
          ? Math.min(
              Math.max(stream.idleTimeoutMs ?? HTTP_LIMITS.defaultIdleMs, 100),
              HTTP_LIMITS.maxIdleMs,
              remaining,
            )
          : remaining,
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const status = res.statusCode ?? 0;
        const ok = status >= 200 && status < 300;
        const decoder = stream && ok ? new StringDecoder('utf8') : null;
        const pass = (text: string) => void (text && !stopped && stream!.onText(text));
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            res.destroy();
            reject(
              new RpcError(
                `Response is larger than ${Math.round(maxBytes / 1024)} KB.`,
                'ERR_TOO_LARGE',
              ),
            );
            return;
          }
          if (decoder) pass(decoder.write(c));
          else chunks.push(c);
        });
        res.on('end', () => {
          const out: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers))
            if (v !== undefined) out[k] = Array.isArray(v) ? v.join(', ') : v;
          if (decoder) pass(decoder.end());
          resolve({
            status,
            ok,
            headers: out,
            body: Buffer.concat(chunks),
          });
        });
        // Once the answer has started, stopping the request surfaces here.
        res.on('error', (e) => reject(stopped ?? new RpcError(e.message, 'ERR_HTTP')));
      },
    );
    const timer = setTimeout(timedOut, remaining);
    r.on('timeout', timedOut);
    signal?.addEventListener('abort', onAbort, { once: true });
    r.on('error', (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (stopped) return reject(stopped);
      if (e.code === 'ERR_PERMISSION') return reject(deny(e.message));
      reject(new RpcError(`Request to ${url.host} failed: ${e.code ?? e.message}`, 'ERR_HTTP'));
    });
    r.on('close', () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    });
    r.end(body);
  });
}
