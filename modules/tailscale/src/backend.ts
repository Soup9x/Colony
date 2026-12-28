import {
  defineModule,
  type AttentionItem,
  type Sdk,
  type Status,
  type WidgetContext,
} from '@colony/sdk';
import {
  connOf,
  forget,
  readMachines,
  TailscaleError,
  type Conn,
  type Machine,
} from './tailscale.ts';

/**
 * Tailscale: the machines of one network. Boards ask when they refresh. Colony's own check of the
 * integration, every five minutes, also reports machines as statuses, so alert rules work with no
 * board open.
 */

/** `soon`: it still works, but someone should look. `bad`: it doesn't work. */
export type Level = 'ok' | 'soon' | 'bad';

interface Finding {
  machine: string;
  /** What kind of problem, so that hiding one doesn't hide the next. */
  kind: 'offline' | 'key' | 'approval' | 'routes' | 'lock' | 'copied';
  level: 'soon' | 'bad';
  /** Makes sense on its own: "nas is offline on Tailscale". */
  title: string;
  detail: string;
  /** The same in a few words, next to the machine's name. */
  short: string;
  since: string | null;
}

export interface OverviewData {
  online: number;
  total: number;
  watched: { online: number; total: number };
  /** One per machine, servers first. */
  dots: { name: string; online: boolean; watched: boolean; level: Level }[];
  networks: { up: number; total: number };
  exitNodes: { up: number; total: number };
  updates: number;
  nextKey: { name: string; days: number; expiresAt: string } | null;
  problems: Pick<Finding, 'level' | 'title' | 'detail'>[];
}

export interface MachineRow {
  name: string;
  os: string;
  /** Null when the widget leaves addresses out. */
  address: string | null;
  online: boolean;
  lastSeen: string | null;
  external: boolean;
  watched: boolean;
  exitNode: boolean;
  networks: number;
  updateAvailable: boolean;
  version: string | null;
  level: Level;
  /** Worst first. */
  problems: { short: string; title: string }[];
}

export interface MachinesData {
  machines: MachineRow[];
  show: 'all' | 'online' | 'watched';
}

export interface RoutesData {
  /** `machines`: the ones it goes through; one online is enough. */
  networks: { network: string; machines: { name: string; online: boolean }[] }[];
  exitNodes: { name: string; online: boolean }[];
  waiting: { name: string; what: string }[];
  /** Networks left out of a very long list. */
  more: number;
}

const DAY = 86_400_000;
/** Days before a key ends at which someone should sign in again. */
const WARN_DAYS = 14;
/** A machine nobody used for this long isn't missed: its key may expire in peace. */
const FORGOTTEN_MS = 30 * DAY;
const MAX_NETWORKS = 60;
const ADMIN = 'https://console.tailscale.com/admin/machines';

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const some = (list: string[]) =>
  list.length > 3 ? `${list.slice(0, 2).join(', ')} and ${list.length - 2} more` : list.join(', ');
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

const keyDays = (m: Machine, now: number) =>
  m.keyExpires ? Math.floor((Date.parse(m.keyExpires) - now) / DAY) : null;
const forgotten = (m: Machine, now: number) =>
  !m.watched && !m.online && (!m.lastSeen || now - Date.parse(m.lastSeen) > FORGOTTEN_MS);

export function findingsOf(machines: Machine[], now = Date.now()): Finding[] {
  const out: Finding[] = [];
  for (const m of machines) {
    const add = (
      kind: Finding['kind'],
      level: Finding['level'],
      short: string,
      title: string,
      detail = '',
      since: string | null = null,
    ) => out.push({ machine: m.name, kind, level, short, title, detail, since });

    if (m.watched && !m.online) {
      const alone = m.routes.filter(
        (r) => !machines.some((o) => o !== m && o.online && o.routes.includes(r)),
      );
      add(
        'offline',
        'bad',
        'offline',
        `${m.name} is offline on Tailscale`,
        alone.length ? `Out of reach through it: ${some(alone)}` : '',
        m.lastSeen,
      );
    }
    const days = keyDays(m, now);
    if (days !== null && days < WARN_DAYS && !forgotten(m, now)) {
      if (Date.parse(m.keyExpires!) <= now)
        add(
          'key',
          m.watched ? 'bad' : 'soon',
          'key expired',
          `The Tailscale key of ${m.name} has expired`,
          'Sign in to Tailscale on it again',
          m.keyExpires,
        );
      else
        add(
          'key',
          'soon',
          `key ends ${days ? `in ${plural(days, 'day')}` : 'today'}`,
          `The Tailscale key of ${m.name} expires ${days ? `in ${plural(days, 'day')}` : 'today'}`,
          'Sign in to Tailscale on it again, or turn off key expiry for it',
        );
    }
    if (!m.authorized)
      add(
        'approval',
        'soon',
        'needs approval',
        `${m.name} wants to join your Tailscale network`,
        'Approve it first',
      );
    const offers = [
      m.waitingRoutes.length ? some(m.waitingRoutes) : null,
      m.waitingExitNode ? 'an exit node' : null,
    ].filter(Boolean);
    if (offers.length)
      add(
        'routes',
        'soon',
        'route needs approval',
        `${m.name} offers ${offers.join(' and ')}`,
        'Not in use until you approve it in Tailscale',
      );
    if (m.lockError)
      add(
        'lock',
        'soon',
        'not signed',
        `${m.name} isn’t signed for tailnet lock`,
        m.lockError.slice(0, 200),
      );
    if (m.copied)
      add(
        'copied',
        'soon',
        'used twice',
        `Several machines use the Tailscale identity of ${m.name}`,
        'Usually a copied disk or virtual machine: sign in again on the copy',
      );
  }
  return out.sort((a, b) => RANK[a.level] - RANK[b.level]);
}

const RANK: Record<Level, number> = { bad: 0, soon: 1, ok: 2 };
/** Findings come worst first. */
const levelOf = (name: string, findings: Finding[]): Level =>
  findings.find((f) => f.machine === name)?.level ?? 'ok';

// ── Statuses ───────────────────────────────────────────────────────────────────────────────

/** A subject shows up in alerts as it is, so it holds the name; it can't have spaces. */
const subjectOf = (name: string) => `tailscale-machine:${name.replace(/\s+/g, '-').slice(0, 150)}`;

/** Subjects reported, and when last. One not seen for a while was removed: nobody watches it. */
const seen = new Map<string, number>();
const GONE_MS = 20 * 60_000;

async function report(sdk: Sdk, machines: Machine[]) {
  const findings = findingsOf(machines);
  const before = seen.size;
  for (const m of machines) {
    const subject = subjectOf(m.name);
    const own = findings.filter((f) => f.machine === m.name);
    // A laptop that is asleep is neither up nor down, so it's only here while something is wrong,
    // and once more to say that it's over.
    const matters = m.watched || own.length > 0;
    if (!matters && !seen.has(subject)) continue;
    const worst = own[0];
    await sdk.status.set({
      subject,
      state: !worst ? 'up' : worst.level === 'bad' ? 'down' : 'degraded',
      ...(worst
        ? {
            reason: own
              .map((f) => `${f.title}${f.detail ? `. ${f.detail}` : ''}.`)
              .join(' ')
              .slice(0, 500),
          }
        : {}),
    });
    if (matters) seen.set(subject, Date.now());
  }
  if (seen.size !== before) await sdk.kv.set('subjects', [...seen.keys()]);
}

async function sweep(sdk: Sdk) {
  const gone = [...seen].filter(([, at]) => Date.now() - at > GONE_MS).map(([s]) => s);
  if (!gone.length) return;
  for (const subject of gone) {
    await sdk.status.set({ subject, state: 'unknown' });
    seen.delete(subject);
  }
  await sdk.kv.set('subjects', [...seen.keys()]);
}

// ── Widgets ────────────────────────────────────────────────────────────────────────────────

async function boundTo(ctx: WidgetContext): Promise<Machine[]> {
  const i = ctx.integration;
  if (!i) throw new TailscaleError('Choose a Tailscale integration for this widget.');
  return readMachines(ctx.sdk, connOf(i.config, i.secrets));
}

function networksOf(machines: Machine[]): RoutesData['networks'] {
  const by = new Map<string, { name: string; online: boolean }[]>();
  for (const { name, online, routes } of machines)
    for (const r of routes) by.set(r, [...(by.get(r) ?? []), { name, online }]);
  return [...by]
    .map(([network, via]) => ({
      network,
      machines: via.sort((a, b) => Number(b.online) - Number(a.online) || byName(a, b)),
    }))
    .sort((a, b) => a.network.localeCompare(b.network, 'en', { numeric: true }));
}

const exitNodesOf = (machines: Machine[]) =>
  machines
    .filter((m) => m.exitNode)
    .map(({ name, online }) => ({ name, online }))
    .sort((a, b) => Number(b.online) - Number(a.online) || byName(a, b));

function overviewOf(all: Machine[], now = Date.now()): OverviewData {
  const own = all.filter((m) => !m.external);
  const findings = findingsOf(all, now);
  const up = (l: { online: boolean }[]) => ({
    up: l.filter((x) => x.online).length,
    total: l.length,
  });
  const watched = up(own.filter((m) => m.watched));
  const next = own
    .filter((m) => m.keyExpires && Date.parse(m.keyExpires) > now && !forgotten(m, now))
    .sort((a, b) => a.keyExpires!.localeCompare(b.keyExpires!))[0];
  return {
    online: own.filter((m) => m.online).length,
    total: own.length,
    watched: { online: watched.up, total: watched.total },
    dots: own
      .map(({ name, online, watched }) => ({
        name,
        online,
        watched,
        level: levelOf(name, findings),
      }))
      .sort(
        (a, b) =>
          Number(b.watched) - Number(a.watched) ||
          Number(b.online) - Number(a.online) ||
          byName(a, b),
      ),
    networks: up(networksOf(all).map((n) => ({ online: n.machines.some((m) => m.online) }))),
    exitNodes: up(exitNodesOf(all)),
    updates: own.filter((m) => m.updateAvailable).length,
    nextKey: next
      ? { name: next.name, days: keyDays(next, now)!, expiresAt: next.keyExpires! }
      : null,
    problems: findings.map(({ level, title, detail }) => ({ level, title, detail })),
  };
}

function machinesOf(all: Machine[], options: Record<string, unknown>): MachinesData {
  const show = options.show === 'online' || options.show === 'watched' ? options.show : 'all';
  const findings = findingsOf(all);
  const at = (m: MachineRow) => (m.lastSeen ? Date.parse(m.lastSeen) : 0);
  return {
    machines: all
      .filter((m) => (show === 'online' ? m.online : show === 'watched' ? m.watched : true))
      .map((m): MachineRow => ({
        name: m.name,
        os: m.os,
        // Left out of the data too: visitors of a public board get this as it is.
        address: options.addresses === false ? null : m.address,
        online: m.online,
        lastSeen: m.lastSeen,
        external: m.external,
        watched: m.watched,
        exitNode: m.exitNode,
        networks: m.routes.length,
        updateAvailable: m.updateAvailable,
        version: m.version,
        level: levelOf(m.name, findings),
        problems: findings
          .filter((f) => f.machine === m.name)
          .map(({ short, title }) => ({ short, title })),
      }))
      .sort(
        (a, b) =>
          RANK[a.level] - RANK[b.level] ||
          Number(b.online) - Number(a.online) ||
          at(b) - at(a) ||
          byName(a, b),
      ),
    show,
  };
}

function routesOf(all: Machine[]): RoutesData {
  const networks = networksOf(all);
  return {
    networks: networks.slice(0, MAX_NETWORKS),
    exitNodes: exitNodesOf(all),
    waiting: all.flatMap((m) => [
      ...(m.waitingRoutes.length ? [{ name: m.name, what: some(m.waitingRoutes) }] : []),
      ...(m.waitingExitNode ? [{ name: m.name, what: 'Exit node' }] : []),
    ]),
    more: Math.max(0, networks.length - MAX_NETWORKS),
  };
}

export default defineModule({
  async onEnable(sdk) {
    forget();
    seen.clear();
    for (const s of (await sdk.kv.get<string[]>('subjects')) ?? []) seen.set(s, Date.now());
    sdk.schedule.every('5m', () => sweep(sdk), { name: 'Forget what was removed' });
  },
  onDisable: forget,

  async attention({ sdk, integrations }) {
    // One that is down is listed by Colony itself.
    const up = integrations.filter((i) => i.status?.state !== 'down');
    const all = await Promise.all(
      up.map(async (i) => findingsOf(await readMachines(sdk, connOf(i.config, i.secrets)))),
    );
    return all.flat().map((f): AttentionItem => ({
      key: `${subjectOf(f.machine)}:${f.kind}`,
      subject: subjectOf(f.machine),
      title: f.title,
      severity: f.level === 'bad' ? 'critical' : 'warning',
      href: ADMIN,
      ...(f.detail ? { detail: f.detail } : {}),
      ...(f.since ? { since: f.since } : {}),
    }));
  },

  integrations: {
    tailnet: {
      async test(config, secrets, { sdk }): Promise<Status> {
        let conn: Conn;
        let machines: Machine[];
        try {
          conn = connOf(config, secrets);
          machines = await readMachines(sdk, conn);
        } catch (err) {
          return { state: 'down', reason: err instanceof Error ? err.message : String(err) };
        }
        await report(sdk, machines);
        const own = machines.filter((m) => !m.external);
        const names = own.map((m) => m.name.toLowerCase());
        const unknown = conn.watch === 'named' ? conn.names.filter((n) => !names.includes(n)) : [];
        const watched = own.filter((m) => m.watched).length;
        return {
          state: 'up',
          reason: [
            `Reads ${plural(own.length, 'machine')}, ${own.filter((m) => m.online).length} online.`,
            watched
              ? watched === 1
                ? 'Warns when one of them goes offline.'
                : `Warns when any of ${watched} goes offline.`
              : null,
            unknown.length ? `No machine is called ${some(unknown)}.` : null,
          ]
            .filter(Boolean)
            .join(' '),
        };
      },
    },
  },

  widgets: {
    overview: async (_options, ctx) => overviewOf(await boundTo(ctx)),
    machines: async (options, ctx) => machinesOf(await boundTo(ctx), options),
    routes: async (_options, ctx) => routesOf(await boundTo(ctx)),
  },

  mock: {
    widgets: {
      overview: () => overviewOf(sample()),
      machines: (options) => machinesOf(sample(), options ?? {}),
      routes: () => routesOf(sample()),
    },
  },
});

/** Sample data for mock mode (module development and screenshots). */
function sample(): Machine[] {
  const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
  let n = 10;
  const machine = (name: string, os: string, over: Partial<Machine> = {}): Machine => ({
    name,
    os,
    address: `100.101.102.${n++}`,
    online: over.lastSeen === undefined,
    lastSeen: null,
    keyExpires: at(120),
    authorized: true,
    external: false,
    updateAvailable: false,
    version: '1.92.3',
    routes: [],
    exitNode: false,
    waitingRoutes: [],
    waitingExitNode: false,
    lockError: null,
    copied: false,
    watched: false,
    ...over,
  });
  const server = { keyExpires: null, watched: true };
  return [
    machine('gateway', 'linux', {
      ...server,
      routes: ['192.168.1.0/24', '192.168.20.0/24'],
      exitNode: true,
    }),
    machine('nas', 'linux', { ...server, routes: ['192.168.1.0/24'], updateAvailable: true }),
    machine('docker', 'linux', { ...server, version: '1.90.1', updateAvailable: true }),
    machine('cabin-pi', 'linux', { ...server, routes: ['10.20.0.0/24'], lastSeen: at(-0.21) }),
    machine('vps', 'linux', { ...server, exitNode: true }),
    machine('desktop', 'windows', { keyExpires: at(9.4) }),
    machine('laptop', 'macOS', { lastSeen: at(-1.2) }),
    machine('phone', 'iOS'),
    machine('tablet', 'android', { lastSeen: at(-6) }),
    machine('living-room', 'tvOS'),
    machine('lab', 'linux', { ...server, waitingRoutes: ['172.16.5.0/24'] }),
    machine('friends-plex', 'linux', { external: true, keyExpires: null, version: null }),
  ];
}
