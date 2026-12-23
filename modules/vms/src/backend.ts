import {
  defineModule,
  type ActionContext,
  type Json,
  type Sdk,
  type Status,
  type WidgetContext,
  type WidgetIntegration,
} from '@colony/sdk';
import {
  connOf,
  GUEST_ID,
  linkOf,
  power,
  ProxmoxError,
  readAddresses,
  readCluster,
  readConfig,
  readHistory,
  readSnapshots,
  readVersion,
  type Conn,
  type Power,
} from './proxmox.ts';
import {
  problemsOf,
  type Cluster,
  type Guest,
  type GuestDetail,
  type GuestView,
  type History,
  type HostView,
  type Problem,
} from './vms.ts';

/**
 * Virtual machines: read from the platform's own API when a board (or "Needs attention") asks,
 * and shared for a few seconds between widgets. Nothing is stored but names (kv
 * `names:<address>`), for the search boxes in the widget settings.
 */

/** What every widget says about where its content is from. */
interface Shown {
  /** "Rack: Proxmox refused the API token." */
  warnings: string[];
  /** Names of the integrations, by id; more than one means they're worth showing. */
  sources: Record<string, string>;
}

export interface OverviewData extends Shown {
  hosts: HostView[];
  guests: GuestView[];
  problems: Problem[];
}

export interface ListData extends Shown {
  hosts: HostView[];
  guests: GuestView[];
  /** Guests left out because they are stopped. */
  hidden: number;
}

export interface GuestData extends Shown {
  /** Null while none is chosen, or when it's gone. */
  guest: GuestView | null;
  wanted: string | null;
  history: History | null;
}

interface Source {
  id: number;
  name: string;
  conn: Conn;
  cluster: Cluster;
}

const SHARE_MS = 10_000;
const recent = new Map<string, { at: number; answer: Promise<Cluster> }>();

/** Whether a guest starts with its host: asked for stopped ones, as each takes a request. */
const BOOT_MS = 10 * 60_000;
const BOOT_AT_ONCE = 5;
const boot = new Map<string, { at: number; on: boolean | null }>();

/** For tests. */
export function forget() {
  recent.clear();
  boot.clear();
}

function clusterOf(sdk: Sdk, conn: Conn, fresh = false): Promise<Cluster> {
  const now = Date.now();
  for (const [k, v] of recent) if (now - v.at >= SHARE_MS) recent.delete(k);
  const key = JSON.stringify(conn);
  const hit = recent.get(key);
  if (hit && !fresh) return hit.answer;
  const entry = { at: now, answer: readCluster(sdk, conn) };
  recent.set(key, entry);
  entry.answer.then(
    (c) =>
      sdk.kv
        .set(
          `names:${conn.base}`,
          {
            hosts: c.hosts.map((h) => h.name),
            guests: c.guests.map((g) => ({ name: g.name, number: g.number, host: g.host })),
          },
          // An integration that was removed drops out.
          { ttlSec: 86_400 },
        )
        .catch(() => undefined),
    () => {
      if (recent.get(key) === entry) recent.delete(key);
    },
  );
  return entry.answer;
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Every Proxmox the widget shows. One that fails is named; all failing is an error. */
async function sourcesOf(ctx: WidgetContext): Promise<{ sources: Source[]; shown: Shown }> {
  const all = ctx.integration ? [ctx.integration] : (ctx.integrations ?? []);
  if (!all.length) {
    throw new ProxmoxError('Add your Proxmox server under Admin → Integrations first.');
  }
  const sources: Source[] = [];
  const failed: string[] = [];
  await Promise.all(
    all.map(async (i) => {
      try {
        const conn = connOf(i.config, i.secrets);
        const cluster = await clusterOf(ctx.sdk, conn);
        sources.push({ id: i.id, name: i.name, conn, cluster });
      } catch (err) {
        failed.push(all.length > 1 ? `${i.name}: ${reason(err)}` : reason(err));
      }
    }),
  );
  if (!sources.length) throw new ProxmoxError(failed.sort().join(' '));
  // They answer in any order; a board shouldn't shuffle.
  sources.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
  return {
    sources,
    shown: {
      warnings: failed.sort(),
      sources: Object.fromEntries(sources.map((s) => [String(s.id), s.name])),
    },
  };
}

const bootKey = (conn: Conn, g: Guest) => `${conn.base} ${g.id}`;

/** Look up a few stopped guests; the rest follow at the next refreshes. */
async function learnBoot(sdk: Sdk, conn: Conn, cluster: Cluster) {
  const now = Date.now();
  const offline = new Set(cluster.hosts.filter((h) => !h.online).map((h) => h.name));
  const ask = cluster.guests
    .filter((g) => g.state === 'stopped' && !g.busy && !offline.has(g.host))
    .filter((g) => now - (boot.get(bootKey(conn, g))?.at ?? 0) >= BOOT_MS)
    .slice(0, BOOT_AT_ONCE);
  await Promise.all(
    ask.map(async (g) => {
      const key = bootKey(conn, g);
      try {
        boot.set(key, { at: now, on: (await readConfig(sdk, conn, g)).startsWithHost });
      } catch {
        boot.set(key, { at: now, on: boot.get(key)?.on ?? null });
      }
    }),
  );
}

async function problems(sdk: Sdk, conn: Conn, cluster: Cluster): Promise<Problem[]> {
  await learnBoot(sdk, conn, cluster);
  return problemsOf(cluster, (g) => boot.get(bootKey(conn, g))?.on ?? null);
}

const text = (options: Record<string, Json>, name: string) => {
  const v = options[name];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
};
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const byKind = (options: Record<string, Json>) => (g: Guest) =>
  options.show === 'vm' || options.show === 'container' ? g.kind === options.show : true;

const viewsOf = (sources: Source[]) => ({
  hosts: sources.flatMap((s) => s.cluster.hosts.map((h): HostView => ({ ...h, via: s.id }))),
  guests: sources.flatMap((s) => s.cluster.guests.map((g): GuestView => ({ ...g, via: s.id }))),
});

/**
 * The guest an option names: "web (104)" as the search box fills it in, a name, or a number.
 * The number wins, so renaming one doesn't lose it; the name decides when two servers use the
 * same number.
 */
function chosen(sources: Source[], wanted: string): { source: Source; guest: Guest } | null {
  const m = /^(?:(.*?)\s*\()?(\d{1,9})\)?$/.exec(wanted);
  const number = m ? Number(m[2]) : null;
  const name = m ? (m[1] ?? null) : wanted;
  const all = sources.flatMap((source) =>
    source.cluster.guests.map((guest) => ({ source, guest })),
  );
  const numbered = all.filter((x) => x.guest.number === number);
  return (
    numbered.find((x) => name !== null && same(x.guest.name, name)) ??
    numbered[0] ??
    all.find((x) => same(x.guest.name, wanted)) ??
    null
  );
}

const RANGES = { '1h': 'hour', '24h': 'day', '7d': 'week' } as const;

/** What a click on one shows. Each part may be missing: a token can have fewer rights. */
async function detailOf(
  sdk: Sdk,
  sources: Source[],
  params: Record<string, string>,
): Promise<GuestDetail | null> {
  const s = sources.find((x) => String(x.id) === params.via);
  const g = s?.cluster.guests.find((x) => x.id === params.vm);
  if (!s || !g) return null;
  const range = Object.hasOwn(RANGES, params.range ?? '')
    ? RANGES[params.range as keyof typeof RANGES]
    : 'day';
  const [config, addresses, snapshots, history] = await Promise.all([
    readConfig(sdk, s.conn, g).catch(() => null),
    readAddresses(sdk, s.conn, g).catch(() => []),
    readSnapshots(sdk, s.conn, g).catch(() => null),
    readHistory(sdk, s.conn, g, range).catch((): History => ({ x: [], cpu: [], mem: [] })),
  ]);
  return {
    guest: { ...g, via: s.id },
    os: config?.os ?? null,
    startsWithHost: config?.startsWithHost ?? null,
    addresses,
    snapshots,
    history,
    link: linkOf(s.conn, g),
  };
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

async function test(
  config: Record<string, Json>,
  secrets: Record<string, string>,
  sdk: Sdk,
): Promise<Status> {
  try {
    const conn = connOf(config, secrets);
    const version = await readVersion(sdk, conn);
    const c = await clusterOf(sdk, conn, true);
    const what = `Proxmox VE${version ? ` ${version}` : ''}`;
    if (!c.guests.length && c.hosts.every((h) => h.cpuPct === null)) {
      return {
        state: 'degraded',
        reason: `${what} accepts the token, but shows it nothing. Give the token (or its user, without privilege separation) the role PVEAuditor on /.`,
      };
    }
    const offline = c.hosts.filter((h) => !h.online).map((h) => h.name);
    const vms = c.guests.filter((g) => g.kind === 'vm').length;
    const reason = `${what}: ${plural(c.hosts.length, 'server')}, ${plural(vms, 'virtual machine')}, ${plural(c.guests.length - vms, 'container')}.`;
    return offline.length
      ? { state: 'degraded', reason: `${reason} Offline: ${offline.join(', ')}.` }
      : { state: 'up', reason };
  } catch (err) {
    return { state: 'down', reason: reason(err) };
  }
}

const DONE = { start: 'started', shutdown: 'shut down', restart: 'restarted' } as const;
const ASKED = {
  start: 'is starting',
  shutdown: 'is shutting down',
  restart: 'is restarting',
} as const;

/** The widget asks for confirmation, by name; the name comes along and has to match. */
function action(what: Power) {
  return async (_target: string | null, params: Record<string, Json>, ctx: ActionContext) => {
    const fail = (message: string) => ({ ok: false, message });
    const i = ctx.integration;
    if (!i || !i.type.startsWith('vms.')) return fail('Choose a Proxmox integration.');
    const id = String(params.vm);
    if (!GUEST_ID.test(id)) return fail('Say which one as qemu/100 or lxc/101.');
    try {
      const conn = connOf(i.config, i.secrets);
      const g = (await clusterOf(ctx.sdk, conn, true)).guests.find((x) => x.id === id);
      if (!g) return fail(`${i.name} has no ${id}.`);
      if (g.name !== params.name) return fail(`${id} is ${g.name} now. Nothing was done.`);
      if (g.busy) return fail(`${g.name} is ${g.busy}. Try again when that is done.`);
      if (what === 'start' ? g.state !== 'stopped' : g.state !== 'running') {
        return fail(`${g.name} is ${g.label}.`);
      }
      try {
        const done = await power(ctx.sdk, conn, g, what, ctx.sdk.mock ? 1 : undefined);
        return { ok: true, message: `${g.name} ${done ? DONE[what] : ASKED[what]}.` };
      } catch (err) {
        if (err instanceof ProxmoxError && err.status === 403) {
          return fail(
            "The API token may only look. To let Colony do this, give it VM.PowerMgmt in Proxmox; the module's README has the command.",
          );
        }
        throw err;
      } finally {
        // The next refresh shows what became of it.
        recent.delete(JSON.stringify(conn));
      }
    } catch (err) {
      return fail(reason(err));
    }
  };
}

async function attentionOf(sdk: Sdk, i: WidgetIntegration) {
  const conn = connOf(i.config, i.secrets);
  const found = await problems(sdk, conn, await clusterOf(sdk, conn));
  return found.map((p) => ({ ...p, key: `${i.id}:${p.key}` }));
}

interface Names {
  hosts?: string[];
  guests?: { name: string; number: number; host: string }[];
}
const namesOf = async (sdk: Sdk) =>
  (await sdk.kv.list('names:')).map(({ value }) => value as unknown as Names);

export default defineModule({
  async attention({ sdk, integrations }) {
    // One that is down is listed by Colony itself.
    const up = integrations.filter((i) => i.status?.state !== 'down');
    return (await Promise.all(up.map((i) => attentionOf(sdk, i)))).flat();
  },

  integrations: {
    proxmox: { test: (config, secrets, { sdk }) => test(config, secrets, sdk) },
  },

  lookups: {
    async hosts(query, { sdk }) {
      const q = query.trim().toLowerCase();
      return [...new Set((await namesOf(sdk)).flatMap((n) => n.hosts ?? []))]
        .filter((h) => h.toLowerCase().includes(q))
        .slice(0, 20)
        .map((host) => ({ label: host, value: { host } }));
    },
    async guests(query, { sdk }) {
      const q = query.trim().toLowerCase();
      return (await namesOf(sdk))
        .flatMap((n) => n.guests ?? [])
        .filter((g) => `${g.name} (${g.number})`.toLowerCase().includes(q))
        .slice(0, 20)
        .map((g) => ({
          label: g.name,
          detail: `${g.number} on ${g.host}`,
          value: { vm: `${g.name} (${g.number})` },
        }));
    },
  },

  actions: { start: action('start'), shutdown: action('shutdown'), restart: action('restart') },

  widgets: {
    async overview(options, ctx): Promise<OverviewData | GuestDetail | null> {
      const { sources, shown } = await sourcesOf(ctx);
      if (ctx.params.vm) return detailOf(ctx.sdk, sources, ctx.params);
      const { hosts, guests } = viewsOf(sources);
      const found = await Promise.all(sources.map((s) => problems(ctx.sdk, s.conn, s.cluster)));
      return {
        ...shown,
        hosts,
        guests: guests.filter(byKind(options)),
        problems: found.flatMap((list, i) =>
          list.map((p) => ({ ...p, key: `${sources[i]!.id}:${p.key}` })),
        ),
      };
    },

    async list(options, ctx): Promise<ListData | GuestDetail | null> {
      const { sources, shown } = await sourcesOf(ctx);
      if (ctx.params.vm) return detailOf(ctx.sdk, sources, ctx.params);
      const all = viewsOf(sources);
      const host = text(options, 'host');
      const hosts = host ? all.hosts.filter((h) => same(h.name, host)) : all.hosts;
      if (host && !hosts.length) {
        throw new ProxmoxError(
          `There is no server ${host}. There is ${all.hosts.map((h) => h.name).join(', ')}.`,
        );
      }
      const guests = all.guests.filter(byKind(options)).filter((g) => !host || same(g.host, host));
      const kept = options.stopped === false ? guests.filter((g) => g.state !== 'stopped') : guests;
      if (options.sort === 'cpu') kept.sort((a, b) => busyness(b) - busyness(a));
      if (options.sort === 'memory') kept.sort((a, b) => (b.memBytes ?? 0) - (a.memBytes ?? 0));
      return { ...shown, hosts, guests: kept, hidden: guests.length - kept.length };
    },

    async guest(options, ctx): Promise<GuestData | GuestDetail | null> {
      const { sources, shown } = await sourcesOf(ctx);
      if (ctx.params.vm) return detailOf(ctx.sdk, sources, ctx.params);
      const wanted = text(options, 'vm');
      const hit = wanted ? chosen(sources, wanted) : null;
      return {
        ...shown,
        wanted,
        guest: hit && { ...hit.guest, via: hit.source.id },
        history: hit
          ? await readHistory(ctx.sdk, hit.source.conn, hit.guest, 'hour').catch(() => null)
          : null,
      };
    },
  },

  mock: {
    widgets: {
      overview: (options): OverviewData => {
        const s = mockSource();
        const v = viewsOf([s]);
        return {
          ...MOCK_SHOWN,
          hosts: v.hosts,
          guests: v.guests.filter(byKind(options ?? {})),
          problems: problemsOf(s.cluster, (g) => g.name === 'backup'),
        };
      },
      list: (options): ListData => {
        const v = viewsOf([mockSource()]);
        return { ...MOCK_SHOWN, ...v, guests: v.guests.filter(byKind(options ?? {})), hidden: 0 };
      },
      guest: (): GuestData => ({
        ...MOCK_SHOWN,
        wanted: 'media (101)',
        guest: viewsOf([mockSource()]).guests.find((g) => g.name === 'media')!,
        history: mockHistory(),
      }),
    },
  },
});

/** Processor use in cores, so that a small busy one doesn't come before a big one. */
const busyness = (g: Guest) => (g.cpuPct ?? 0) * (g.cpus ?? 1);

const MOCK_SHOWN: Shown = { warnings: [], sources: { '1': 'Home' } };

/** Sample data for mock mode (module development and screenshots). */
function mockSource(): Source {
  const GiB = 2 ** 30;
  const host = (name: string, cpu: number, mem: number) => ({
    name,
    online: true,
    cpuPct: cpu,
    cores: 16,
    memBytes: mem * GiB,
    maxMemBytes: 64 * GiB,
    uptimeSec: 41 * 86400,
  });
  const guest = (
    number: number,
    name: string,
    kind: Guest['kind'],
    on: string,
    cpu: number | null,
    mem: number,
    of: number,
  ): Guest => ({
    id: `${kind === 'vm' ? 'qemu' : 'lxc'}/${number}`,
    number,
    name,
    kind,
    host: on,
    state: cpu === null ? 'stopped' : 'running',
    label: cpu === null ? 'stopped' : 'running',
    busy: null,
    cpuPct: cpu,
    cpus: 4,
    memBytes: cpu === null ? null : mem * GiB,
    maxMemBytes: of * GiB,
    uptimeSec: cpu === null ? null : 19 * 86400,
    tags: [],
  });
  return {
    id: 1,
    name: 'Home',
    conn: { base: 'https://pve.example', token: '', secret: '' },
    cluster: {
      hosts: [host('pve1', 23, 41), host('pve2', 8, 22)],
      guests: [
        guest(100, 'docker', 'vm', 'pve1', 34, 11, 16),
        guest(101, 'media', 'vm', 'pve1', 61, 6.2, 8),
        guest(102, 'windows', 'vm', 'pve1', 6, 7.1, 16),
        guest(103, 'backup', 'vm', 'pve2', null, 0, 4),
        guest(200, 'dns', 'container', 'pve2', 1, 0.1, 0.5),
        guest(201, 'proxy', 'container', 'pve2', 2, 0.2, 1),
      ],
      stores: [],
    },
  };
}

function mockHistory(): History {
  const now = Math.floor(Date.now() / 60_000) * 60;
  const x = Array.from({ length: 60 }, (_, i) => now - (59 - i) * 60);
  return {
    x,
    cpu: x.map((_, i) => 40 + 22 * Math.sin(i / 6) + 6 * Math.sin(i * 1.7)),
    mem: x.map((_, i) => (6 + 0.2 * Math.sin(i / 11)) * 2 ** 30),
  };
}
