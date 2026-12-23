import type { Cluster, Guest, GuestDetail, Power } from './vms.ts';

/** Errors in words someone can act on; their text goes to boards. */
export class VmsError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }
}

export type Range = '1h' | '24h' | '7d';

/** One server (or cluster) that runs virtual machines. Each kind of integration makes one. */
export interface Platform {
  /** "Proxmox", "ESXi": for texts and links. */
  name: string;
  /** The same for the same address and account: what is remembered goes by it. */
  key: string;
  /** Its address, without anything secret. */
  base: string;
  read(): Promise<Cluster>;
  /** What the connection test says it found: "Proxmox VE 9.1.2". */
  version(): Promise<string>;
  /** Whether a stopped guest is set to start with its host, when `read` couldn't tell. */
  startsWithHost?(g: Guest): Promise<boolean>;
  history(g: Guest, range: Range): Promise<GuestDetail['history']>;
  /** What `read` doesn't have. Parts the account may not see are left out. */
  detail(g: Guest): Promise<Omit<GuestDetail, 'guest' | 'history' | 'platform'>>;
  /** True when it's done, false when the platform is still at it. */
  power(g: Guest, what: Power): Promise<boolean>;
  /** How to give the account the right to start and stop. */
  powerHelp: string;
}

/** A failed request, without secrets, and with what to do about certificates. */
export function explain(
  err: unknown,
  who: string,
  help: { untrusted: string; wrongCert: string; name: string },
  hasCert: boolean,
  secret: string,
): Error {
  const e = err as Error & { code?: string };
  const message = err instanceof Error ? err.message : String(err);
  if (e.code === 'ERR_PERMISSION' || e.code === 'ERR_RATE_LIMIT') return e;
  if (/SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|CERT_UNTRUSTED/.test(message)) {
    return new VmsError(hasCert ? help.wrongCert : help.untrusted);
  }
  if (/ALTNAME/.test(message)) return new VmsError(help.name);
  if (/CERT_HAS_EXPIRED|CERT_NOT_YET_VALID/.test(message)) {
    return new VmsError("The server's certificate has expired, or isn't valid yet.");
  }
  return new VmsError(`${who} did not answer: ${message.split(secret).join('…').slice(0, 200)}`);
}

/** The address in an integration's settings; people paste the page they have open. */
export function originOf(url: unknown, who: string): string {
  let u: URL;
  try {
    u = new URL(typeof url === 'string' ? url.trim() : '');
  } catch {
    throw new VmsError(`Set the address of the ${who} server.`);
  }
  if (u.protocol !== 'https:') throw new VmsError('The address has to start with https://.');
  return u.origin;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
