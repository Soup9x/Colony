/** What `sdk.checks.watch` can check. Shared by the core, the fake core and modules. */

export const DNS_RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT'] as const;
export type DnsRecordType = (typeof DNS_RECORD_TYPES)[number];

/** A check's address, taken apart. `url` is the normalized address. */
export type CheckTarget =
  | { kind: 'http'; url: string }
  | { kind: 'ping'; url: string; host: string }
  | { kind: 'tcp'; url: string; host: string; port: number }
  | {
      kind: 'dns';
      url: string;
      name: string;
      type: DnsRecordType;
      /** The DNS server to ask; null: the one Colony itself uses. */
      server: { host: string; port: number } | null;
    };

const LABEL = '[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?';
const HOST = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`);

/** The host without the brackets of an IPv6 address, or null when it isn't one. */
function hostOf(u: URL): string | null {
  const h = u.hostname.toLowerCase();
  // The URL parser only lets a valid IPv6 address through in brackets.
  if (h.startsWith('[')) return h.slice(1, -1);
  return HOST.test(h) ? h : null;
}

const inUrl = (host: string) => (host.includes(':') ? `[${host}]` : host);

/**
 * Read a check's address:
 *
 * - `http://…`, `https://…`: a web request
 * - `ping://host`: an ICMP echo
 * - `tcp://host:port`: does the port accept a connection?
 * - `dns://server/name?type=A`: does the name resolve? `dns:///name` asks Colony's own
 *   DNS server; the type is A when left out.
 */
export function parseCheckUrl(input: string): CheckTarget | { error: string } {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return { error: `"${input.slice(0, 100)}" is not an address that can be checked.` };
  }
  if (u.username || u.password)
    return { error: "A checked address can't carry a user name or password." };
  if (u.protocol === 'http:' || u.protocol === 'https:') return { kind: 'http', url: u.toString() };
  if (!['ping:', 'tcp:', 'dns:'].includes(u.protocol))
    return { error: 'Only http(s), ping, tcp and dns addresses can be checked.' };

  const host = hostOf(u);
  if (u.protocol === 'dns:') {
    if (u.hash) return { error: 'A DNS check is dns://server/name?type=A.' };
    const name = u.pathname.slice(1).toLowerCase().replace(/\.$/, '');
    if (!HOST.test(name)) return { error: 'A DNS check needs a valid name to look up.' };
    const type = (u.searchParams.get('type') ?? 'A').toUpperCase() as DnsRecordType;
    if (!DNS_RECORD_TYPES.includes(type))
      return { error: `DNS checks can look up ${DNS_RECORD_TYPES.join(', ')} records.` };
    if (u.hostname && !host) return { error: 'That is not a valid DNS server.' };
    const port = u.port === '' ? 53 : Number(u.port);
    if (port === 0) return { error: 'A port is a number from 1 to 65535.' };
    const server = host ? { host, port } : null;
    const at = server ? `${inUrl(server.host)}${port === 53 ? '' : `:${port}`}` : '';
    return { kind: 'dns', url: `dns://${at}/${name}?type=${type}`, name, type, server };
  }

  if (!host) return { error: 'That is not a valid host name or IP address.' };
  if ((u.pathname && u.pathname !== '/') || u.search || u.hash)
    return { error: 'A ping or port check takes a host, without a path.' };
  if (u.protocol === 'ping:') {
    if (u.port) return { error: 'A ping has no port. Use a port check for that.' };
    return { kind: 'ping', url: `ping://${inUrl(host)}`, host };
  }
  const port = Number(u.port);
  if (!port) return { error: 'A port check needs a port from 1 to 65535.' };
  return { kind: 'tcp', url: `tcp://${inUrl(host)}:${port}`, host, port };
}
