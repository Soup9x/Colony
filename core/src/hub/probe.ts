import { execFile } from 'node:child_process';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { connect, isIP } from 'node:net';
import { parseCheckUrl, type CheckTarget } from '@colony/sdk';

/**
 * One check of one address (`parseCheckUrl` in the SDK reads them):
 *
 * - http(s): up for any answer below 500 (a login page or 401 still means the app is alive);
 *   down: 5xx, timeout, refused, DNS failure. TLS certificates aren't verified: homelab apps
 *   often have self-signed ones, and nothing is read from the response. `connectMs` is the
 *   TCP connect time to the URL's host and port.
 * - tcp: up when the port accepts a connection. Nothing is sent or read.
 * - ping: up when the host answers one of two ICMP echoes.
 * - dns: up when the server has at least one record of that type for the name.
 */

export const PROBE_TIMEOUT_MS = 8000;

export interface Probe {
  /** `unknown`: Colony couldn't do the check at all, which says nothing about the address. */
  state: 'up' | 'down' | 'unknown';
  httpStatus: number | null;
  responseMs: number | null;
  connectMs: number | null;
  reason: string | null;
}

const NOTHING = { httpStatus: null, responseMs: null, connectMs: null };
const down = (reason: string): Probe => ({ ...NOTHING, state: 'down', reason });
const elapsed = (since: number) => Math.max(0, Math.round(performance.now() - since));

export async function probe(url: string, timeoutMs = PROBE_TIMEOUT_MS): Promise<Probe> {
  const target = parseCheckUrl(url);
  if ('error' in target) return { ...NOTHING, state: 'unknown', reason: target.error };
  switch (target.kind) {
    case 'http':
      return probeHttp(new URL(target.url), timeoutMs);
    case 'tcp':
      return probeTcp(target.host, target.port, timeoutMs);
    case 'ping':
      return probePing(target.host, timeoutMs);
    case 'dns':
      return probeDns(target, timeoutMs);
  }
}

/** TCP connect time, then a GET whose headers decide up or down. */
async function probeHttp(u: URL, timeoutMs: number): Promise<Probe> {
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const connectMs = await tcpConnect(host, port, timeoutMs).catch(() => null);
  const started = performance.now();
  try {
    const status = await headersOf(u, timeoutMs);
    return {
      state: status < 500 ? 'up' : 'down',
      httpStatus: status,
      responseMs: elapsed(started),
      connectMs,
      reason: status < 500 ? null : `HTTP ${status}`,
    };
  } catch (err) {
    return { ...down(describe(err)), connectMs };
  }
}

async function probeTcp(host: string, port: number, timeoutMs: number): Promise<Probe> {
  try {
    const ms = await tcpConnect(host, port, timeoutMs);
    return { state: 'up', httpStatus: null, responseMs: ms, connectMs: ms, reason: null };
  } catch (err) {
    return down(describe(err));
  }
}

/** Runs `ping` with these arguments. */
export type RunPing = (
  args: string[],
  timeoutMs: number,
) => Promise<{ code: number | string; stdout: string; stderr: string }>;

const runPing: RunPing = (args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(
      'ping',
      args,
      { timeout: timeoutMs, maxBuffer: 64 * 1024, env: { PATH: process.env.PATH, LC_ALL: 'C' } },
      (err, stdout, stderr) => resolve({ code: err ? (err.code ?? 'killed') : 0, stdout, stderr }),
    );
  });

/**
 * Node has no ICMP, so this runs the image's `ping`. The core isn't root and has no raw
 * sockets; Linux lets it send echoes anyway where `net.ipv4.ping_group_range` covers its
 * group, which Docker sets for every container (since 20.10; not with host networking).
 * The name is resolved here, so only an IP address ever reaches the command line.
 */
export async function probePing(
  host: string,
  timeoutMs = PROBE_TIMEOUT_MS,
  run: RunPing = runPing,
): Promise<Probe> {
  let ip = host;
  if (!isIP(host)) {
    try {
      const all = await dns.lookup(host, { all: true });
      // IPv4 first: a container usually has no IPv6 route.
      ip = (all.find((a) => a.family === 4) ?? all[0]!).address;
    } catch (err) {
      return down(describe(err));
    }
  }
  const waitSec = Math.max(1, Math.floor(timeoutMs / 2000) - 1);
  let reason = 'No reply';
  // A single lost packet isn't an outage: ask twice.
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = performance.now();
    const r = await run(['-c', '1', '-W', String(waitSec), ip], (waitSec + 1) * 1000);
    if (r.code === 0) {
      const ms = /time[=<]([\d.]+)/.exec(r.stdout)?.[1];
      const responseMs = ms === undefined ? elapsed(started) : Math.round(Number(ms));
      return { ...NOTHING, state: 'up', responseMs, reason: null };
    }
    if (r.code === 'ENOENT')
      return { ...NOTHING, state: 'unknown', reason: 'The ping program is not installed' };
    if (/not permitted|permission denied/i.test(r.stderr))
      return { ...NOTHING, state: 'unknown', reason: "Colony isn't allowed to send pings here" };
    if (/address family not supported/i.test(r.stderr))
      return { ...NOTHING, state: 'unknown', reason: 'Colony has no IPv6 here' };
    reason = /unreachable|not available/i.test(r.stderr + r.stdout)
      ? 'Host unreachable'
      : 'No reply';
  }
  return down(reason);
}

async function probeDns(
  t: Extract<CheckTarget, { kind: 'dns' }>,
  timeoutMs: number,
): Promise<Probe> {
  // Two tries; c-ares waits longer for the second one.
  const resolver = new dns.Resolver({ timeout: Math.floor(timeoutMs / 3), tries: 2 });
  if (t.server) {
    let ip = t.server.host;
    if (!isIP(ip)) {
      try {
        ip = (await dns.lookup(ip)).address;
      } catch {
        return down('DNS server not found');
      }
    }
    resolver.setServers([`${isIP(ip) === 6 ? `[${ip}]` : ip}:${t.server.port}`]);
  }
  const started = performance.now();
  try {
    const records = (await resolver.resolve(t.name, t.type)) as unknown[];
    if (!records.length) return down(`No ${t.type} record`);
    return { ...NOTHING, state: 'up', responseMs: elapsed(started), reason: null };
  } catch (err) {
    switch ((err as NodeJS.ErrnoException).code) {
      case 'ENOTFOUND':
        return down('Name not found');
      case 'ENODATA':
        return down(`No ${t.type} record`);
      case 'ETIMEOUT':
      case 'ECONNREFUSED':
        return down("The DNS server didn't answer");
      case 'ESERVFAIL':
        return down('The DNS server failed to look it up');
      case 'EREFUSED':
        return down('The DNS server refused the question');
      default:
        return down(describe(err));
    }
  }
}

function tcpConnect(host: string, port: number, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const s = connect({ host, port, timeout: timeoutMs });
    s.once('connect', () => {
      resolve(elapsed(started));
      s.destroy();
    });
    s.once('timeout', () => {
      s.destroy();
      reject(new Error('Timed out'));
    });
    s.once('error', reject);
  });
}

function headersOf(u: URL, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(
      u,
      {
        method: 'GET',
        headers: { 'user-agent': 'Colony-check/1', accept: '*/*' },
        rejectUnauthorized: false,
        timeout: timeoutMs,
      },
      (res) => {
        resolve(res.statusCode ?? 0);
        res.destroy(); // the body is never read
      },
    );
    req.once('timeout', () => req.destroy(new Error('Timed out')));
    req.once('error', reject);
    req.end();
  });
}

export function describe(err: unknown): string {
  const e = err as NodeJS.ErrnoException;
  switch (e.code) {
    case 'ECONNREFUSED':
      return 'Connection refused';
    // Say whose lookup failed: the name may well work in a browser that asks other DNS servers.
    case 'ENOTFOUND':
      return "The Colony server's DNS doesn't know this name";
    case 'EAI_AGAIN':
      return "The Colony server's DNS didn't answer";
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return 'Host unreachable';
    case 'ETIMEDOUT':
      return 'Timed out';
    case 'ECONNRESET':
      return 'Connection reset';
    default:
      return (e.message || 'Check failed').slice(0, 200);
  }
}
