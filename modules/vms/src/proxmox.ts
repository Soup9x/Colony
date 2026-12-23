import type { Json, Sdk } from '@colony/sdk';
import type { Cluster, Guest, History, State } from './vms.ts';

/**
 * Proxmox VE's API (`/api2/json`, https://pve.proxmox.com/pve-docs/api-viewer/) with an API
 * token. One call, `cluster/resources`, lists every server, guest and storage of a cluster with
 * its load; any server of the cluster answers for all. Fields a version doesn't have, or the
 * token may not see, are missing: they read as unknown.
 */

export interface Conn {
  base: string;
  token: string;
  secret: string;
  caCert?: string;
}

export class ProxmoxError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** Proxmox (Perl) sends numbers as strings here and there. */
const num = (v: unknown) => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const pct = (fraction: number | null) =>
  fraction === null ? null : Math.max(0, Math.min(100, fraction * 100));

export function connOf(config: Record<string, Json>, secrets: Record<string, string>): Conn {
  let url: URL;
  try {
    url = new URL(typeof config.url === 'string' ? config.url.trim() : '');
  } catch {
    throw new ProxmoxError('Set the address of the Proxmox server.');
  }
  if (url.protocol !== 'https:') throw new ProxmoxError('The address has to start with https://.');
  const id = typeof config.tokenId === 'string' ? config.tokenId.trim() : '';
  if (!/^[^\s!=]+@[^\s!=]+![^\s!=]+$/.test(id)) {
    throw new ProxmoxError('The token ID has to look like colony@pve!colony.');
  }
  const secret = (secrets.tokenSecret ?? '').trim();
  if (!secret) throw new ProxmoxError('Set the token secret.');
  const caCert = typeof config.caCert === 'string' ? config.caCert.trim() : '';
  // Only the host counts: people paste the page they have open.
  return {
    base: url.origin,
    token: `PVEAPIToken=${id}=${secret}`,
    secret,
    ...(caCert ? { caCert } : {}),
  };
}

/** What went wrong with the connection, in words someone can act on. */
function explain(err: unknown, conn: Conn): Error {
  const e = err as Error & { code?: string };
  const message = err instanceof Error ? err.message : String(err);
  if (e.code === 'ERR_PERMISSION' || e.code === 'ERR_RATE_LIMIT') return e;
  if (/SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|CERT_UNTRUSTED/.test(message)) {
    return new ProxmoxError(
      conn.caCert
        ? "The server's certificate isn't signed by the one you gave. Paste /etc/pve/pve-root-ca.pem from this server under Certificate to trust."
        : "Colony doesn't trust the server's certificate. Edit the integration and paste /etc/pve/pve-root-ca.pem from the server under Certificate to trust.",
    );
  }
  if (/ALTNAME/.test(message)) {
    return new ProxmoxError(
      "The server's certificate is for another name. Use the server's IP address or its name as Proxmox shows it.",
    );
  }
  if (/CERT_HAS_EXPIRED|CERT_NOT_YET_VALID/.test(message)) {
    return new ProxmoxError("The server's certificate has expired, or isn't valid yet.");
  }
  const text = message.split(conn.secret).join('…').slice(0, 200);
  return new ProxmoxError(
    `Proxmox did not answer: ${text}${new URL(conn.base).port ? '' : ' (its own port is 8006)'}`,
  );
}

async function call(
  sdk: Sdk,
  conn: Conn,
  path: string,
  method: 'GET' | 'POST' = 'GET',
): Promise<unknown> {
  let res;
  try {
    res = await sdk.http.fetch(`${conn.base}/api2/json${path}`, {
      method,
      headers: { authorization: conn.token, accept: 'application/json' },
      timeoutMs: 8_000,
      ...(conn.caCert ? { caCert: conn.caCert } : {}),
    });
  } catch (err) {
    throw explain(err, conn);
  }
  let body: Obj | null;
  try {
    body = obj(JSON.parse(res.body));
  } catch {
    body = null;
  }
  if (res.status === 401) {
    throw new ProxmoxError('Proxmox refused the API token. Check its ID and secret.', 401);
  }
  if (res.status === 403) {
    throw new ProxmoxError(
      `The API token may not ${method === 'GET' ? 'read' : 'do'} this in Proxmox.`,
      403,
    );
  }
  if (!res.ok) {
    const why = str(body?.message)?.split(conn.secret).join('…').slice(0, 200);
    throw new ProxmoxError(
      why ? `Proxmox says: ${why}` : `Proxmox answered HTTP ${res.status}.`,
      res.status,
    );
  }
  if (!body || !('data' in body))
    throw new ProxmoxError('There is no Proxmox API at this address.');
  return body.data;
}

// ── The whole cluster ──────────────────────────────────────────────────────────────────────

const LOCKS: Record<string, string> = {
  backup: 'backing up',
  clone: 'being cloned',
  create: 'being created',
  destroyed: 'being removed',
  disk: 'moving a disk',
  migrate: 'migrating',
  mounted: 'mounted',
  rollback: 'rolling back',
  snapshot: 'taking a snapshot',
  'snapshot-delete': 'removing a snapshot',
  suspending: 'hibernating',
};

/** QEMU's run states; a container is only ever running or stopped. */
function stateOf(status: string | null, lock: string | null): [State, string] {
  switch (status) {
    case 'running':
      return ['running', 'running'];
    case 'stopped':
    case 'shutdown':
      return ['stopped', lock === 'suspended' ? 'hibernated' : 'stopped'];
    case 'paused':
    case 'suspended':
    case 'prelaunch':
      return ['paused', 'paused'];
    case 'io-error':
      return ['error', 'halted by a disk error'];
    case 'internal-error':
    case 'guest-panicked':
      return ['error', 'crashed'];
    default:
      return ['unknown', status && status !== 'unknown' ? status : 'not reporting'];
  }
}

function guestOf(r: Obj): Guest | null {
  const id = str(r.id);
  const number = num(r.vmid);
  if (!id || !GUEST_ID.test(id) || number === null || num(r.template)) return null;
  const lock = str(r.lock);
  const [state, label] = stateOf(str(r.status), lock);
  const live = state === 'running' || state === 'paused' || state === 'error';
  return {
    id,
    number,
    name: str(r.name) ?? `${r.type === 'lxc' ? 'Container' : 'VM'} ${number}`,
    kind: r.type === 'lxc' ? 'container' : 'vm',
    host: str(r.node) ?? '',
    state,
    label,
    // A hibernated one is started like any other.
    busy: lock && lock !== 'suspended' ? (LOCKS[lock] ?? lock) : null,
    cpuPct: live ? pct(num(r.cpu)) : null,
    cpus: num(r.maxcpu) || null,
    memBytes: live ? num(r.mem) : null,
    maxMemBytes: num(r.maxmem) || null,
    uptimeSec: live ? num(r.uptime) || null : null,
    tags: (str(r.tags) ?? '').split(/[;,\s]+/).filter(Boolean),
  };
}

/** "qemu/100" or "lxc/101". */
export const GUEST_ID = /^(qemu|lxc)\/\d{1,9}$/;

export async function readCluster(sdk: Sdk, conn: Conn): Promise<Cluster> {
  const all = arr(await call(sdk, conn, '/cluster/resources'));
  const stores = new Map<string, Cluster['stores'][number]>();
  for (const r of all) {
    const name = str(r.storage);
    const max = num(r.maxdisk);
    const used = num(r.disk);
    // Proxmox lists shared storage once per server.
    if (r.type !== 'storage' || !name || !max || used === null) continue;
    if (!/\b(images|rootdir)\b/.test(str(r.content) ?? '')) continue;
    const host = num(r.shared) ? null : str(r.node);
    stores.set(`${host ?? ''}/${name}`, { name, host, usedPct: (used / max) * 100 });
  }
  const byName = (a: { name: string }, b: { name: string }) =>
    a.name.localeCompare(b.name, undefined, { numeric: true });
  return {
    hosts: all
      .filter((r) => r.type === 'node' && str(r.node))
      .map((r) => {
        // Without the right to see it, Proxmox leaves the load out.
        const online = str(r.status) !== 'offline';
        return {
          name: str(r.node)!,
          online,
          cpuPct: online ? pct(num(r.cpu)) : null,
          cores: num(r.maxcpu) || null,
          memBytes: online ? num(r.mem) : null,
          maxMemBytes: num(r.maxmem) || null,
          uptimeSec: online ? num(r.uptime) || null : null,
        };
      })
      .sort(byName),
    guests: all
      .filter((r) => r.type === 'qemu' || r.type === 'lxc')
      .map(guestOf)
      .filter((g) => g !== null)
      .sort(byName),
    stores: [...stores.values()].sort(byName),
  };
}

export async function readVersion(sdk: Sdk, conn: Conn): Promise<string | null> {
  return str(obj(await call(sdk, conn, '/version')).version);
}

// ── One guest ──────────────────────────────────────────────────────────────────────────────

const pathOf = (g: Guest) => `/nodes/${encodeURIComponent(g.host)}/${g.id}`;

const OS: Record<string, string> = {
  l24: 'Linux',
  l26: 'Linux',
  solaris: 'Solaris',
  win11: 'Windows 11, Server 2022 or 2025',
  win10: 'Windows 10, Server 2016 or 2019',
  win8: 'Windows 8 or Server 2012',
  win7: 'Windows 7 or Server 2008 R2',
  w2k8: 'Windows Vista or Server 2008',
};

export async function readConfig(sdk: Sdk, conn: Conn, g: Guest) {
  const c = obj(await call(sdk, conn, `${pathOf(g)}/config`));
  const os = str(c.ostype);
  return {
    startsWithHost: num(c.onboot) === 1,
    // A container's is its distribution: "debian".
    os:
      os === null || os === 'other' || os === 'unmanaged'
        ? null
        : (OS[os] ?? os.charAt(0).toUpperCase() + os.slice(1)),
  };
}

/** Addresses the guest has. A virtual machine tells only with the QEMU guest agent in it. */
export async function readAddresses(sdk: Sdk, conn: Conn, g: Guest): Promise<string[]> {
  if (g.state !== 'running') return [];
  const answer = await call(
    sdk,
    conn,
    g.kind === 'vm' ? `${pathOf(g)}/agent/network-get-interfaces` : `${pathOf(g)}/interfaces`,
  );
  const out = new Set<string>();
  for (const i of arr(g.kind === 'vm' ? obj(answer).result : answer)) {
    // Bridges and the like inside the guest (Docker's) say nothing about where to reach it.
    if (/^(lo|docker|br-|veth|virbr|cni|flannel|cali)/i.test(str(i.name) ?? '')) continue;
    const listed = arr(i['ip-addresses']).map((a) => str(a['ip-address']));
    // Proxmox 8 before "ip-addresses": "192.168.1.5/24".
    for (const a of listed.length ? listed : [str(i.inet), str(i.inet6)]) {
      const ip = a?.split('/')[0];
      if (ip && !/^(127\.|::1$|fe80:|169\.254\.)/i.test(ip)) out.add(ip);
    }
  }
  return [...out].sort((a, b) => Number(a.includes(':')) - Number(b.includes(':'))).slice(0, 10);
}

export async function readSnapshots(sdk: Sdk, conn: Conn, g: Guest) {
  // "current" is the guest as it is now, not a snapshot.
  const list = arr(await call(sdk, conn, `${pathOf(g)}/snapshot`)).filter(
    (s) => str(s.name) !== 'current',
  );
  const latest = Math.max(0, ...list.map((s) => num(s.snaptime) ?? 0));
  return { count: list.length, latest: latest ? new Date(latest * 1000).toISOString() : null };
}

/** Proxmox's own history: a point a minute for an hour, or every half hour for a day. */
export async function readHistory(
  sdk: Sdk,
  conn: Conn,
  g: Guest,
  range: 'hour' | 'day' | 'week',
): Promise<History> {
  const points = arr(
    await call(sdk, conn, `${pathOf(g)}/rrddata?timeframe=${range}&cf=AVERAGE`),
  ).filter((p) => num(p.time) !== null);
  points.sort((a, b) => num(a.time)! - num(b.time)!);
  return {
    x: points.map((p) => num(p.time)!),
    cpu: points.map((p) => pct(num(p.cpu))),
    mem: points.map((p) => num(p.mem)),
  };
}

/** The guest's page in Proxmox. */
export const linkOf = (conn: Conn, g: Guest) => `${conn.base}/#v1:0:=${encodeURIComponent(g.id)}`;

const POWER = { start: 'start', shutdown: 'shutdown', restart: 'reboot' } as const;
export type Power = keyof typeof POWER;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Start, shut down or restart. Proxmox answers with a task, and only that says whether it
 * worked, so follow it for a while: true when it finished, false when it is still at it.
 */
export async function power(sdk: Sdk, conn: Conn, g: Guest, what: Power, pollMs = 1_000) {
  const task = str(await call(sdk, conn, `${pathOf(g)}/status/${POWER[what]}`, 'POST'));
  if (!task) return false;
  for (let i = 0; i < 8; i++) {
    await sleep(pollMs);
    let t: Obj;
    try {
      t = obj(
        await call(
          sdk,
          conn,
          `/nodes/${encodeURIComponent(g.host)}/tasks/${encodeURIComponent(task)}/status`,
        ),
      );
    } catch {
      return false; // It was asked; only following it failed.
    }
    if (str(t.status) !== 'stopped') continue;
    const result = str(t.exitstatus) ?? 'OK';
    if (result === 'OK' || result.startsWith('WARNINGS')) return true;
    throw new ProxmoxError(`Proxmox says: ${result.slice(0, 300)}`);
  }
  return false;
}
