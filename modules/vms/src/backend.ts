import {
  defineModule,
  type ActionContext,
  type Json,
  type Sdk,
  type Status,
  type WidgetContext,
  type WidgetIntegration,
} from '@colony/sdk';
import { VmsError, type Platform, type Range } from './connect.ts';
import { closeSessions, esxi, forgetSessions } from './esxi.ts';
import { proxmox } from './proxmox.ts';
import {
  problemsOf,
  type Cluster,
  type Guest,
  type GuestDetail,
  type GuestView,
  type History,
  type HostView,
  type Power,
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
  platform: Platform;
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
  forgetSessions();
}

/** What an integration connects to. */
function platformOf(
  sdk: Sdk,
  type: string,
  config: Record<string, Json>,
  secrets: Record<string, string>,
): Platform {
  return type.replace(/^.*\./, '') === 'esxi'
    ? esxi(sdk, config, secrets)
    : proxmox(sdk, config, secrets);
}
const platformFor = (sdk: Sdk, i: WidgetIntegration) =>
  platformOf(sdk, i.type, i.config, i.secrets);

function clusterOf(sdk: Sdk, p: Platform, fresh = false): Promise<Cluster> {
  const now = Date.now();
  for (const [k, v] of recent) if (now - v.at >= SHARE_MS) recent.delete(k);
  const key = p.key;
  const hit = recent.get(key);
  if (hit && !fresh) return hit.answer;
  const entry = { at: now, answer: p.read() };
  recent.set(key, entry);
  entry.answer.then(
    (c) =>
      sdk.kv
        .set(
          `names:${p.base}`,
          {
            hosts: c.hosts.map((h) => h.name),
            guests: c.guests.map((g) => ({
              name: g.name,
              number: g.number,
              host: g.host,
              id: g.id,
            })),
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

/** Every server the widget shows. One that fails is named; all failing is an error. */
async function sourcesOf(ctx: WidgetContext): Promise<{ sources: Source[]; shown: Shown }> {
  const all = ctx.integration ? [ctx.integration] : (ctx.integrations ?? []);
  if (!all.length) {
    throw new VmsError('Add your Proxmox or ESXi server under Admin → Integrations first.');
  }
  const sources: Source[] = [];
  const failed: string[] = [];
  await Promise.all(
    all.map(async (i) => {
      try {
        const platform = platformFor(ctx.sdk, i);
        const cluster = await clusterOf(ctx.sdk, platform);
        sources.push({ id: i.id, name: i.name, platform, cluster });
      } catch (err) {
        failed.push(all.length > 1 ? `${i.name}: ${reason(err)}` : reason(err));
      }
    }),
  );
  if (!sources.length) throw new VmsError(failed.sort().join(' '));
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

const bootKey = (p: Platform, g: Guest) => `${p.base} ${g.id}`;

/** Look up a few stopped guests; the rest follow at the next refreshes. */
async function learnBoot(p: Platform, cluster: Cluster) {
  if (!p.startsWithHost) return;
  const now = Date.now();
  const offline = new Set(cluster.hosts.filter((h) => !h.online).map((h) => h.name));
  const ask = cluster.guests
    .filter((g) => g.state === 'stopped' && !g.busy && !offline.has(g.host))
    .filter((g) => now - (boot.get(bootKey(p, g))?.at ?? 0) >= BOOT_MS)
    .slice(0, BOOT_AT_ONCE);
  await Promise.all(
    ask.map(async (g) => {
      const key = bootKey(p, g);
      try {
        boot.set(key, { at: now, on: await p.startsWithHost!(g) });
      } catch {
        boot.set(key, { at: now, on: boot.get(key)?.on ?? null });
      }
    }),
  );
}

async function problems(p: Platform, cluster: Cluster): Promise<Problem[]> {
  await learnBoot(p, cluster);
  return problemsOf(cluster, (g) => boot.get(bootKey(p, g))?.on ?? null);
}

const text = (options: Record<string, Json>, name: string) => {
  const v = options[name];
  return typeof v === 'string' && v.trim() ? v.trim() : null;
};
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const byKind = (options: Record<string, Json>) => (g: Guest) =>
  options.show === 'vm' || options.show === 'container' ? g.kind === options.show : true;

const viewsOf = (sources: Pick<Source, 'id' | 'cluster'>[]) => ({
  hosts: sources.flatMap((s) => s.cluster.hosts.map((h): HostView => ({ ...h, via: s.id }))),
  guests: sources.flatMap((s) => s.cluster.guests.map((g): GuestView => ({ ...g, via: s.id }))),
});

/**
 * The guest an option names: "web (104)" as the search box fills it in, a name, or a number.
 * Then the name decides, as ESXi gives one that is registered again another number; and the
 * number finds one that was renamed.
 */
function chosen(sources: Source[], wanted: string): { source: Source; guest: Guest } | null {
  const m = /^(?:(.*?)\s*\()?(\d{1,9})\)?$/.exec(wanted);
  const number = m ? Number(m[2]) : null;
  const name = m ? (m[1] ?? null) : wanted;
  const all = sources.flatMap((source) =>
    source.cluster.guests.map((guest) => ({ source, guest })),
  );
  const numbered = all.filter((x) => x.guest.number === number);
  const named = (list: typeof all) =>
    list.find((x) => same(x.guest.name, wanted) || (name !== null && same(x.guest.name, name)));
  return named(numbered) ?? named(all) ?? numbered[0] ?? null;
}

const RANGES: Range[] = ['1h', '24h', '7d'];

/** What a click on one shows. Each part may be missing: a token can have fewer rights. */
async function detailOf(
  sources: Source[],
  params: Record<string, string>,
): Promise<GuestDetail | null> {
  const s = sources.find((x) => String(x.id) === params.via);
  const g = s?.cluster.guests.find((x) => x.id === params.vm);
  if (!s || !g) return null;
  const range = RANGES.find((r) => r === params.range) ?? '24h';
  const [detail, history] = await Promise.all([
    s.platform.detail(g),
    s.platform.history(g, range).catch((): History => ({ x: [], cpu: [], mem: [] })),
  ]);
  return { ...detail, guest: { ...g, via: s.id }, platform: s.platform.name, history };
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

async function test(
  type: string,
  config: Record<string, Json>,
  secrets: Record<string, string>,
  sdk: Sdk,
): Promise<Status> {
  try {
    const p = platformOf(sdk, type, config, secrets);
    const what = await p.version();
    const c = await clusterOf(sdk, p, true);
    if (!c.guests.length && c.hosts.every((h) => h.cpuPct === null)) {
      return {
        state: 'degraded',
        reason: `${what} lets Colony in, but shows it nothing. ${
          p.name === 'Proxmox'
            ? 'Give the token (or its user, without privilege separation) the role PVEAuditor on /.'
            : 'Give the account the role Read-only on the host.'
        }`,
      };
    }
    const offline = c.hosts.filter((h) => !h.online).map((h) => h.name);
    const vms = c.guests.filter((g) => g.kind === 'vm').length;
    const parts = [plural(c.hosts.length, 'server'), plural(vms, 'virtual machine')];
    if (p.name === 'Proxmox') parts.push(plural(c.guests.length - vms, 'container'));
    const reason = `${what}: ${parts.join(', ')}.`;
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
    if (!i || !i.type.startsWith('vms.')) return fail('Choose a Proxmox or ESXi integration.');
    const id = String(params.vm);
    try {
      const p = platformFor(ctx.sdk, i);
      const g = (await clusterOf(ctx.sdk, p, true)).guests.find((x) => x.id === id);
      if (!g) return fail(`${i.name} has no ${id}.`);
      if (g.name !== params.name) return fail(`${id} is ${g.name} now. Nothing was done.`);
      if (g.busy) return fail(`${g.name} is ${g.busy}. Try again when that is done.`);
      if (what === 'start' ? g.state !== 'stopped' : g.state !== 'running') {
        return fail(`${g.name} is ${g.label}.`);
      }
      try {
        const done = await p.power(g, what);
        return { ok: true, message: `${g.name} ${done ? DONE[what] : ASKED[what]}.` };
      } catch (err) {
        if (err instanceof VmsError && err.status === 403) {
          return fail(p.powerHelp);
        }
        throw err;
      } finally {
        // The next refresh shows what became of it.
        recent.delete(p.key);
      }
    } catch (err) {
      return fail(reason(err));
    }
  };
}

async function attentionOf(sdk: Sdk, i: WidgetIntegration) {
  const p = platformFor(sdk, i);
  const found = await problems(p, await clusterOf(sdk, p));
  return found.map((p) => ({ ...p, key: `${i.id}:${p.key}` }));
}

interface Names {
  hosts?: string[];
  guests?: { name: string; number: number; host: string; id?: string }[];
}
const namesOf = async (sdk: Sdk) =>
  (await sdk.kv.list('names:')).map(({ value }) => value as unknown as Names);

export default defineModule({
  onDisable: closeSessions,

  async attention({ sdk, integrations }) {
    // One that is down is listed by Colony itself.
    const up = integrations.filter((i) => i.status?.state !== 'down');
    return (await Promise.all(up.map((i) => attentionOf(sdk, i)))).flat();
  },

  integrations: {
    proxmox: { test: (config, secrets, { sdk }) => test('proxmox', config, secrets, sdk) },
    esxi: { test: (config, secrets, { sdk }) => test('esxi', config, secrets, sdk) },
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
    /** For automations, which start and stop by the platform's own ID. */
    async power(query, { sdk }) {
      const q = query.trim().toLowerCase();
      return (await namesOf(sdk))
        .flatMap((n) => n.guests ?? [])
        .filter((g) => `${g.name} (${g.number})`.toLowerCase().includes(q))
        .flatMap((g) =>
          g.id
            ? [
                {
                  label: g.name,
                  detail: `${g.number} on ${g.host}`,
                  value: { name: g.name, vm: g.id },
                },
              ]
            : [],
        )
        .slice(0, 20);
    },
  },

  actions: { start: action('start'), shutdown: action('shutdown'), restart: action('restart') },

  widgets: {
    async overview(options, ctx): Promise<OverviewData | GuestDetail | null> {
      const { sources, shown } = await sourcesOf(ctx);
      if (ctx.params.vm) return detailOf(sources, ctx.params);
      const { hosts, guests } = viewsOf(sources);
      const found = await Promise.all(sources.map((s) => problems(s.platform, s.cluster)));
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
      if (ctx.params.vm) return detailOf(sources, ctx.params);
      const all = viewsOf(sources);
      const host = text(options, 'host');
      const hosts = host ? all.hosts.filter((h) => same(h.name, host)) : all.hosts;
      if (host && !hosts.length) {
        throw new VmsError(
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
      if (ctx.params.vm) return detailOf(sources, ctx.params);
      const wanted = text(options, 'vm');
      const hit = wanted ? chosen(sources, wanted) : null;
      return {
        ...shown,
        wanted,
        guest: hit && { ...hit.guest, via: hit.source.id },
        history: hit ? await hit.source.platform.history(hit.guest, '1h').catch(() => null) : null,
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
function mockSource(): Pick<Source, 'id' | 'cluster'> {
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
