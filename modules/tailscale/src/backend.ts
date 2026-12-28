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
  mayReadChanges,
  readAuthKeys,
  readChanges,
  readMachines,
  TailscaleError,
  type AuthKey,
  type Change,
  type Conn,
  type Link,
  type Machine,
  type Part,
} from './tailscale.ts';

/**
 * Tailscale: the machines of one network. Boards ask when they refresh. Colony's own check of the
 * integration, every five minutes, also reports machines as statuses, so alert rules work with no
 * board open.
 */

/** `soon`: it still works, but someone should look. `bad`: it doesn't work. */
export type Level = 'ok' | 'soon' | 'bad';

interface Finding {
  /** The machine's name, or the auth key's id. */
  of: string;
  /** What kind of problem, so that hiding one doesn't hide the next. */
  kind: 'authKey' | 'offline' | 'key' | 'approval' | 'routes' | 'lock' | 'copied';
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
  problems: (Pick<Finding, 'level' | 'title' | 'detail'> & { href: string })[];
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
  /** Null when the widget leaves connections out, and while it's offline. */
  link: Link | null;
  tags: string[];
  added: string | null;
  /** Null when the widget leaves owners out. */
  owner: string | null;
}

export interface MachinesData {
  machines: MachineRow[];
  show: 'all' | 'online' | 'watched';
}

export interface KeyRow extends Omit<AuthKey, 'id'> {
  level: Level;
  /** Whole days left; negative once expired. */
  days: number | null;
  /** Share of its life that is left, 0 to 1. */
  left: number;
}

export interface KeysData {
  keys: KeyRow[];
  note: string | null;
}

export interface ChangesData {
  /** `who` is empty when the widget leaves people out. */
  changes: Change[];
  note: string | null;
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
const ADMIN = 'https://console.tailscale.com/admin';
const hrefOf = (f: Finding) => `${ADMIN}/${f.kind === 'authKey' ? 'settings/keys' : 'machines'}`;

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
    ) => out.push({ of: m.name, kind, level, short, title, detail, since });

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

/** An expired one that nobody replaced for this long isn't needed any more. */
const EXPIRED_MS = 14 * DAY;

function keyRowOf({ id: _id, ...key }: AuthKey, now: number): KeyRow {
  if (!key.expires) return { ...key, level: 'ok', days: null, left: 1 };
  const ms = Date.parse(key.expires) - now;
  // 90 days is the longest Tailscale allows.
  const life = key.created ? Date.parse(key.expires) - Date.parse(key.created) : 90 * DAY;
  // One made for a week shouldn't warn from the first day.
  const late = ms < Math.min(WARN_DAYS * DAY, life / 3);
  return {
    ...key,
    days: Math.floor(ms / DAY),
    left: Math.min(1, Math.max(0, ms / life)),
    // One for a single machine was either used or forgotten: only the others are missed.
    level: key.reusable && late && ms > -EXPIRED_MS ? 'soon' : 'ok',
  };
}

export function authKeyFindings(keys: AuthKey[], now = Date.now()): Finding[] {
  return keys.flatMap((k): Finding[] => {
    const { level, days } = keyRowOf(k, now);
    if (level === 'ok' || days === null) return [];
    const over = days < 0;
    const when = over ? 'has expired' : `expires ${days ? `in ${plural(days, 'day')}` : 'today'}`;
    return [
      {
        of: k.id,
        kind: 'authKey',
        level,
        short: 'expires',
        title: `The Tailscale auth key ${k.name} ${when}`,
        detail: `${over ? 'No machine can join with it any more' : 'After that no machine can join with it'}. Make a new one where it’s used`,
        since: over ? k.expires : null,
      },
    ];
  });
}

const RANK: Record<Level, number> = { bad: 0, soon: 1, ok: 2 };
/** Findings come worst first. */
const levelOf = (name: string, findings: Finding[]): Level =>
  findings.find((f) => f.of === name)?.level ?? 'ok';

// ── Statuses ───────────────────────────────────────────────────────────────────────────────

/** A subject shows up in alerts as it is, so it holds the name; it can't have spaces. */
const subjectOf = (name: string, what = 'machine') =>
  `tailscale-${what}:${name.replace(/\s+/g, '-').slice(0, 150)}`;
const keySubject = (id: string) => subjectOf(id, 'auth-key');

/** Subjects reported, and when last. One not seen for a while was removed: nobody watches it. */
const seen = new Map<string, number>();
const GONE_MS = 20 * 60_000;

async function report(sdk: Sdk, machines: Machine[], keys: AuthKey[]) {
  const before = seen.size;
  const findings = findingsOf(machines);
  const things = [
    ...machines.map((m) => ({
      subject: subjectOf(m.name),
      watched: m.watched,
      own: findings.filter((f) => f.of === m.name),
    })),
    ...keys.map((k) => ({
      subject: keySubject(k.id),
      watched: false,
      own: authKeyFindings([k]),
    })),
  ];
  for (const { subject, watched, own } of things) {
    // A laptop that is asleep is neither up nor down, so it's only here while something is wrong,
    // and once more to say that it's over.
    const matters = watched || own.length > 0;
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

function connFor(ctx: WidgetContext): Conn {
  const i = ctx.integration;
  if (!i) throw new TailscaleError('Choose a Tailscale integration for this widget.');
  return connOf(i.config, i.secrets);
}
const boundTo = async (ctx: WidgetContext) => readMachines(ctx.sdk, connFor(ctx));

/** With the auth keys when they can be read: the machines matter without them too. */
const readBoth = (sdk: Sdk, conn: Conn) =>
  Promise.all([
    readMachines(sdk, conn),
    readAuthKeys(sdk, conn).then(
      (p) => p.items,
      (): AuthKey[] => [],
    ),
  ]);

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

function overviewOf(all: Machine[], keys: AuthKey[], now = Date.now()): OverviewData {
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
    problems: [...findings, ...authKeyFindings(keys, now)].map((f) => ({
      level: f.level,
      title: f.title,
      detail: f.detail,
      href: hrefOf(f),
    })),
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
          .filter((f) => f.of === m.name)
          .map(({ short, title }) => ({ short, title })),
        link: options.connection === false ? null : m.link,
        tags: options.connection === false ? [] : m.tags,
        added: options.connection === false ? null : m.added,
        // An address people sign in with: only when asked for.
        owner: options.owners === true ? m.owner : null,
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

function keysOf({ items, missing }: Part<AuthKey>, now = Date.now()): KeysData {
  const end = (k: { expires: string | null }) => (k.expires ? Date.parse(k.expires) : 9e15);
  return {
    keys: items
      .filter((k) => end(k) > now - EXPIRED_MS)
      .map((k) => keyRowOf(k, now))
      .sort((a, b) => end(a) - end(b) || byName(a, b)),
    note: missing,
  };
}

function changesFor(
  { items, missing }: Part<Change>,
  options: Record<string, unknown>,
): ChangesData {
  return {
    changes: items
      .filter((c) => options.kinds !== 'machines' || c.kind === 'machine')
      .slice(0, 50)
      .map((c) =>
        options.people !== false
          ? c
          : { ...c, who: '', ...(c.kind === 'person' ? { what: 'Someone’s access changed' } : {}) },
      ),
    note: missing,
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
      up.map(async (i) => {
        const [machines, keys] = await readBoth(sdk, connOf(i.config, i.secrets));
        return [
          ...findingsOf(machines).map((f) => ({ ...f, subject: subjectOf(f.of) })),
          ...authKeyFindings(keys).map((f) => ({ ...f, subject: keySubject(f.of) })),
        ];
      }),
    );
    return all.flat().map((f): AttentionItem => ({
      key: `${f.subject}:${f.kind}`,
      subject: f.subject,
      title: f.title,
      severity: f.level === 'bad' ? 'critical' : 'warning',
      href: hrefOf(f),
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
        // While these don't answer, or without permission, the machines still count.
        const later = 'couldn’t be read just now.';
        const [keys, noChanges] = await Promise.all([
          readAuthKeys(sdk, conn).catch((): Part<AuthKey> => ({
            items: [],
            missing: `The auth keys ${later}`,
          })),
          mayReadChanges(sdk, conn).catch(() => `The change history ${later}`),
        ]);
        await report(sdk, machines, keys.items);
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
            keys.missing,
            noChanges,
          ]
            .filter(Boolean)
            .join(' '),
        };
      },
    },
  },

  widgets: {
    overview: async (_options, ctx) => overviewOf(...(await readBoth(ctx.sdk, connFor(ctx)))),
    keys: async (_options, ctx) => keysOf(await readAuthKeys(ctx.sdk, connFor(ctx))),
    changes: async (options, ctx) => changesFor(await readChanges(ctx.sdk, connFor(ctx)), options),
    machines: async (options, ctx) => machinesOf(await boundTo(ctx), options),
    routes: async (_options, ctx) => routesOf(await boundTo(ctx)),
  },

  mock: {
    widgets: {
      overview: () => overviewOf(sample(), sampleKeys()),
      keys: () => keysOf({ items: sampleKeys(), missing: null }),
      changes: (options) => changesFor({ items: sampleChanges(), missing: null }, options ?? {}),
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
    owner: 'sam@example.com',
    tags: [],
    added: at(-200),
    link:
      over.lastSeen === undefined ? { relay: 'Chicago', latencyMs: 12 + n, direct: 'ok' } : null,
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

function sampleKeys(): AuthKey[] {
  const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
  const key = (name: string, ago: number, days: number, over: Partial<AuthKey> = {}): AuthKey => ({
    id: name,
    name,
    created: at(-ago),
    expires: at(days),
    reusable: true,
    ephemeral: false,
    tags: ['server'],
    ...over,
  });
  return [
    key('ansible', 82, 8.2),
    key('github-runners', 30, 60.4, { ephemeral: true, tags: ['ci'] }),
    key('new-laptop', 2, 5.1, { reusable: false, tags: [] }),
  ];
}

function sampleChanges(): Change[] {
  const change = (
    hours: number,
    who: string,
    what: string,
    kind: Change['kind'],
    tone: Change['tone'] = 'edit',
  ): Change => ({
    at: new Date(Date.now() - hours * 3_600_000).toISOString(),
    who,
    what,
    kind,
    tone,
    failed: false,
  });
  return [
    change(0.4, 'Sam', 'lab was added', 'machine', 'add'),
    change(3, 'Sam', 'The approved routes of gateway were changed', 'machine'),
    change(27, 'Alex', 'Access rules were changed', 'rules'),
    change(50, 'Sam', 'Auth key was added', 'key', 'add'),
    change(96, 'Sam', 'old-nas was removed', 'machine', 'remove'),
  ];
}
