import { BlockList, isIP, isIPv4 } from 'node:net';
import type { FastifyRequest } from 'fastify';

/**
 * Whose X-Forwarded-* headers count. Anyone can send such a header, so it says who a visitor
 * is only when it comes from a proxy that is trusted: by COLONY_TRUST_PROXY, or by the
 * admin's list in Settings → Security (which works without a restart). The address of a
 * request is the last one in the chain that isn't a trusted proxy.
 */

/** Addresses that can't be a visitor from the internet: loopback, private, link-local. */
const PRIVATE = blockList([
  '127.0.0.0/8',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '169.254.0.0/16',
  '100.64.0.0/10',
  '::1',
  'fc00::/7',
  'fe80::/10',
]);

/** "10.0.0.5", "10.0.0.0/8" or the IPv6 forms. */
export function isAddressOrRange(v: string): boolean {
  const [addr = '', bits, ...rest] = v.split('/');
  const family = isIP(addr);
  if (!family || rest.length) return false;
  return (
    bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= (family === 4 ? 32 : 128))
  );
}

function blockList(entries: string[]): BlockList {
  const list = new BlockList();
  for (const e of entries) {
    const [addr = '', bits] = e.split('/');
    const family = isIPv4(addr) ? 'ipv4' : 'ipv6';
    if (bits === undefined) list.addAddress(addr, family);
    else list.addSubnet(addr, Number(bits), family);
  }
  return list;
}

/** IPv4 addresses on a dual-stack socket look like "::ffff:10.0.0.5". */
const plain = (addr: string) => addr.replace(/^::ffff:(?=\d+\.)/i, '');

function has(list: BlockList, addr: string): boolean {
  const a = plain(addr);
  const family = isIP(a);
  return family !== 0 && list.check(a, family === 4 ? 'ipv4' : 'ipv6');
}

/**
 * Fastify's `trustProxy` function: is the address `hop` steps from us a trusted proxy?
 *
 * With COLONY_TRUST_PROXY=1 whoever connects is one, but further along the chain only private
 * addresses are. Proxies append to X-Forwarded-For, so trusting the whole chain would let a
 * visitor pick their own address by sending the header themselves.
 */
export function proxyTrust(
  env: boolean | string,
  extra: () => readonly string[],
): (address: string, hop: number) => boolean {
  const named = typeof env === 'string' ? blockList(env.split(',')) : null;
  let from: readonly string[] = [];
  let list = blockList([]);
  return (address, hop) => {
    if (!address) return false;
    if (env === true && (hop === 0 || has(PRIVATE, address))) return true;
    if (named && has(named, address)) return true;
    const now = extra();
    if (now !== from) {
      list = blockList([...now]);
      from = now;
    }
    return has(list, address);
  };
}

export interface ConnectionInfo {
  /** The address Colony writes down for this browser. */
  address: string;
  /** What is connected to Colony's port: the browser itself, or a proxy. */
  peer: string;
  /** Headers say the request was passed on by a proxy. */
  forwarded: boolean;
  /** ...and that proxy is trusted, so `address` is the visitor's. */
  trusted: boolean;
  /** The request came through Cloudflare. */
  cloudflare: boolean;
}

/** How the person asking is connected, so the UI can offer to trust their proxy. */
export function connectionInfo(
  req: FastifyRequest,
  trust: (address: string, hop: number) => boolean,
): ConnectionInfo {
  const peer = req.socket.remoteAddress ?? '';
  return {
    address: plain(req.ip),
    peer: plain(peer),
    forwarded: req.headers['x-forwarded-for'] !== undefined,
    trusted: trust(peer, 0),
    cloudflare: req.headers['cf-ray'] !== undefined,
  };
}
