import { execFile } from 'node:child_process';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { connect, isIP, type LookupFunction } from 'node:net';
import { parseCheckUrl, parseDnsServers, type CheckTarget } from '@colony/sdk';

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
 *
 * Names are looked up by the machine Colony runs on, or at `dnsServer` when the check has one.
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

export interface ProbeOptions {
  timeoutMs?: number;
  /** The DNS servers to look names up at (`parseDnsServers`); null: Colony's own. */
  dnsServer?: string | null;
}

type Address = { address: string; family: number };
/** Finds a host's addresses, IPv4 first; an IP address is its own. */
type Resolve = (host: string) => Promise<Address[]>;

/** A failed lookup at the chosen DNS servers, with a reason that names them. */
class LookupError extends Error {}

type Server = { host: string; port: number };

/** Answers, too: asking another server about the same name is no use. */
const FINAL = ['ENOTFOUND', 'ENODATA'];

/**
 * Ask the servers in order until one answers: the next one is asked when one doesn't answer,
 * fails or refuses. Twice around, the second time with more patience; together they get the
 * time one would have. (c-ares can take several servers too, but stops at one that refuses.)
 * Without servers it's Colony's own.
 */
async function ask<T>(
  servers: Server[],
  timeoutMs: number,
  question: (resolver: dns.Resolver) => Promise<T>,
): Promise<T> {
  const tryMs = Math.floor(timeoutMs / 3 / Math.max(1, servers.length));
  if (!servers.length) return question(new dns.Resolver({ timeout: tryMs, tries: 2 }));
  let failure: unknown;
  for (const patience of [1, 2]) {
    for (const s of servers) {
      const resolver = new dns.Resolver({ timeout: tryMs * patience, tries: 1 });
      resolver.setServers([`${isIP(s.host) === 6 ? `[${s.host}]` : s.host}:${s.port}`]);
      try {
        return await question(resolver);
      } catch (err) {
        const code = codeOf(err);
        if (FINAL.includes(code)) throw err;
        // A server that said no is a better reason than one that said nothing.
        if (!failure || !SILENT.includes(code)) failure = err;
      }
    }
  }
  throw failure;
}

const SILENT = ['ETIMEOUT', 'ECONNREFUSED'];
const codeOf = (err: unknown) => (err as NodeJS.ErrnoException).code ?? '';

function resolverFor(dnsServer: string | null, timeoutMs: number): Resolve {
  const chosen = dnsServer ? parseDnsServers(dnsServer) : null;
  return async (host) => {
    const family = isIP(host);
    if (family) return [{ address: host, family }];
    // `localhost` and containers' names: only Colony's own lookup can know those.
    if (!chosen || !host.includes('.')) {
      const all = await dns.lookup(host, { all: true });
      return all.sort((a, b) => a.family - b.family);
    }
    const { servers } = chosen;
    try {
      return (await ask(servers, timeoutMs, (r) => r.resolve4(host))).map((address) => ({
        address,
        family: 4,
      }));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENODATA') throw lookupError(err, chosen);
    }
    // The name exists without an IPv4 address.
    try {
      return (await ask(servers, timeoutMs, (r) => r.resolve6(host))).map((address) => ({
        address,
        family: 6,
      }));
    } catch (err) {
      throw lookupError(err, chosen);
    }
  };
}

function lookupError(err: unknown, asked: { servers: Server[]; text: string }): LookupError {
  const many = asked.servers.length > 1;
  const who = many ? `The DNS servers ${asked.text}` : `The DNS server ${asked.text}`;
  switch ((err as NodeJS.ErrnoException).code) {
    case 'ENOTFOUND':
      return new LookupError(`${who} ${many ? "don't" : "doesn't"} know this name`);
    case 'ENODATA':
      return new LookupError(`${who} ${many ? 'have' : 'has'} no address for this name`);
    case 'ESERVFAIL':
      return new LookupError(`${who} failed to look up this name`);
    case 'EREFUSED':
      return new LookupError(`${who} refused the question`);
    default:
      return new LookupError(
        many ? `None of the DNS servers ${asked.text} answered` : `${who} didn't answer`,
      );
  }
}

/** For `net` and `http`: connect to addresses that were already found. */
const lookupOf =
  (addresses: Address[]): LookupFunction =>
  (_host, options, done) => {
    if (options.all) done(null, addresses);
    else done(null, addresses[0]!.address, addresses[0]!.family);
  };

export async function probe(url: string, options: ProbeOptions = {}): Promise<Probe> {
  const { timeoutMs = PROBE_TIMEOUT_MS, dnsServer = null } = options;
  const target = parseCheckUrl(url);
  if ('error' in target) return { ...NOTHING, state: 'unknown', reason: target.error };
  const resolve = resolverFor(dnsServer, timeoutMs);
  switch (target.kind) {
    case 'http':
      return probeHttp(new URL(target.url), timeoutMs, resolve);
    case 'tcp':
      return probeTcp(target.host, target.port, timeoutMs, resolve);
    case 'ping':
      return probePing(target.host, { timeoutMs, resolve });
    case 'dns':
      return probeDns(target, timeoutMs, resolve, dnsServer);
  }
}

/** TCP connect time, then a GET whose headers decide up or down. */
async function probeHttp(u: URL, timeoutMs: number, resolve: Resolve): Promise<Probe> {
  const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
  const host = u.hostname.replace(/^\[|\]$/g, '');
  let addresses: Address[];
  try {
    addresses = await resolve(host);
  } catch (err) {
    return down(describe(err));
  }
  const connectMs = await tcpConnect(addresses, port, timeoutMs).catch(() => null);
  const started = performance.now();
  try {
    const status = await headersOf(u, addresses, timeoutMs);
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

async function probeTcp(
  host: string,
  port: number,
  timeoutMs: number,
  resolve: Resolve,
): Promise<Probe> {
  try {
    const ms = await tcpConnect(await resolve(host), port, timeoutMs);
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
  {
    timeoutMs = PROBE_TIMEOUT_MS,
    run = runPing,
    resolve = resolverFor(null, timeoutMs),
  }: { timeoutMs?: number; run?: RunPing; resolve?: Resolve } = {},
): Promise<Probe> {
  let ip: string;
  try {
    // IPv4 first: a container usually has no IPv6 route.
    ip = (await resolve(host))[0]!.address;
  } catch (err) {
    return down(describe(err));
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
  resolve: Resolve,
  dnsServer: string | null,
): Promise<Probe> {
  // The check's own server, else the one the check's owner chose, else Colony's.
  let servers: Server[] = (dnsServer && parseDnsServers(dnsServer)?.servers) || [];
  if (t.server) {
    try {
      const host = (await resolve(t.server.host))[0]!.address;
      servers = [{ host, port: t.server.port }];
    } catch {
      return down('DNS server not found');
    }
  }
  const started = performance.now();
  try {
    const records = (await ask(servers, timeoutMs, (r) => r.resolve(t.name, t.type))) as unknown[];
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
        return down(
          servers.length > 1 ? 'None of the DNS servers answered' : "The DNS server didn't answer",
        );
      case 'ESERVFAIL':
        return down('The DNS server failed to look it up');
      case 'EREFUSED':
        return down('The DNS server refused the question');
      default:
        return down(describe(err));
    }
  }
}

function tcpConnect(addresses: Address[], port: number, timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const s = connect({ host: 'host', port, timeout: timeoutMs, lookup: lookupOf(addresses) });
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

function headersOf(u: URL, addresses: Address[], timeoutMs: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(
      u,
      {
        method: 'GET',
        headers: { 'user-agent': 'Colony-check/1', accept: '*/*' },
        rejectUnauthorized: false,
        timeout: timeoutMs,
        lookup: lookupOf(addresses),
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
