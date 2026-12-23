/**
 * What the widgets know about virtual machines, whichever platform runs them. `proxmox.ts` and
 * `esxi.ts` fill them in.
 */

export type State = 'running' | 'stopped' | 'paused' | 'error' | 'unknown';

export interface Host {
  name: string;
  online: boolean;
  /** Null when the platform doesn't tell, or the token may not see it. */
  cpuPct: number | null;
  cores: number | null;
  memBytes: number | null;
  maxMemBytes: number | null;
  uptimeSec: number | null;
}

export interface Guest {
  /** The platform's own name for it ("qemu/100", "vm/12"): what details and actions take. */
  id: string;
  number: number;
  name: string;
  kind: 'vm' | 'container';
  host: string;
  state: State;
  /** The state in words: "running", "hibernated", "stopped by a disk error". */
  label: string;
  /** What is being done to it ("backing up"); it can't be started or stopped meanwhile. */
  busy: string | null;
  cpuPct: number | null;
  cpus: number | null;
  memBytes: number | null;
  maxMemBytes: number | null;
  uptimeSec: number | null;
  tags: string[];
  /** When the platform says so without being asked for each one. */
  startsWithHost?: boolean | null;
}

export interface Store {
  name: string;
  /** Null when hosts share it, or there is nothing to tell apart. */
  host: string | null;
  usedPct: number;
}

/** One server or cluster, as read just now. */
export interface Cluster {
  hosts: Host[];
  guests: Guest[];
  /** Only storage that holds the disks of guests. */
  stores: Store[];
}

/** A guest on a board: which integration it came from is part of its address. */
export interface GuestView extends Guest {
  /** The integration's id. */
  via: number;
}

export interface HostView extends Host {
  via: number;
}

export interface Problem {
  key: string;
  title: string;
  detail?: string;
  severity: 'warning' | 'critical';
}

export interface History {
  /** Unix seconds. */
  x: number[];
  cpu: (number | null)[];
  mem: (number | null)[];
}

export type Power = 'start' | 'shutdown' | 'restart';

export interface GuestDetail {
  guest: GuestView;
  /** "Proxmox" or "ESXi". */
  platform: string;
  os: string | null;
  startsWithHost: boolean | null;
  addresses: string[];
  snapshots: { count: number; latest: string | null } | null;
  history: History;
  /** How far back the platform remembers: "1h", "24h", "7d". */
  ranges: string[];
  /** Its page in the platform's own interface. */
  link: string;
}

/** The fill level from which storage under virtual machines is worth a line. */
const STORE_WARN = 90;
const STORE_CRIT = 97;

/** What is wrong in a cluster. `startsWithHost` answers for stopped guests, null: not known. */
export function problemsOf(
  c: Cluster,
  startsWithHost: (g: Guest) => boolean | null = () => null,
): Problem[] {
  const offline = new Set(c.hosts.filter((h) => !h.online).map((h) => h.name));
  const out: Problem[] = c.hosts
    .filter((h) => !h.online)
    .map((h) => {
      const on = c.guests.filter((g) => g.host === h.name).length;
      return {
        key: `host:${h.name}`,
        title: `${h.name} is offline`,
        ...(on ? { detail: `${on} virtual ${on === 1 ? 'machine' : 'machines'} on it` } : {}),
        severity: 'critical' as const,
      };
    });
  for (const g of c.guests) {
    if (offline.has(g.host)) continue;
    if (g.state === 'error') {
      out.push({
        key: `guest:${g.id}`,
        title: `${g.name} is ${g.label}`,
        detail: `On ${g.host}`,
        severity: 'critical',
      });
    } else if (g.label === 'stopped' && !g.busy && (g.startsWithHost ?? startsWithHost(g))) {
      out.push({
        key: `guest:${g.id}`,
        title: `${g.name} is stopped`,
        detail: `It is set to start with ${g.host}`,
        severity: 'warning',
      });
    }
  }
  for (const s of c.stores) {
    if (s.usedPct < STORE_WARN) continue;
    out.push({
      key: `store:${s.host ?? ''}:${s.name}`,
      title: `Storage ${s.name}${s.host ? ` on ${s.host}` : ''} is ${Math.floor(s.usedPct)}% full`,
      detail: 'Virtual machines stop when their storage runs out',
      severity: s.usedPct >= STORE_CRIT ? 'critical' : 'warning',
    });
  }
  return out.sort((a, b) => Number(a.severity === 'warning') - Number(b.severity === 'warning'));
}
