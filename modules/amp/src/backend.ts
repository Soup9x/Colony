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
  AmpError,
  closeSessions,
  connOf,
  ForbiddenError,
  forgetSessions,
  keyOf,
  power,
  readPanel,
  readPlayers,
  readUptime,
  type Panel,
  type Power,
  type Server,
} from './amp.ts';

/**
 * Game servers run by AMP: read when a board (or "Needs attention") asks, and shared for a few
 * seconds between widgets. Nothing is stored but names (kv `names:<address>`), for the search box
 * in the widget settings.
 */

/** A server on a board: only what a visitor of a public board may see. */
export type ServerView = Pick<
  Server,
  'id' | 'name' | 'game' | 'host' | 'state' | 'label' | 'players' | 'maxPlayers' | 'art'
> & {
  /** The integration's id. */
  via: number;
  /** Who is playing; null when it isn't shown or known. */
  names: string[] | null;
};

interface Shown {
  /** "Basement: AMP did not answer." */
  warnings: string[];
}
export interface ServersData extends Shown {
  servers: ServerView[];
  /** Stopped servers that were left out. */
  hidden: number;
}
export interface ServerData extends Shown {
  /** Null while none is chosen, or when it's gone. */
  server: ServerView | null;
  wanted: string | null;
}
export interface ServerDetail {
  server: ServerView;
  cpuPct: number | null;
  memBytes: number | null;
  maxMemBytes: number | null;
  uptimeSec: number | null;
  /** What to type in the game, as far as AMP knows. */
  addresses: string[];
  /** Why the names aren't known. */
  note: string | null;
  link: string;
}

type Conn = ReturnType<typeof connOf>;
interface Source {
  i: WidgetIntegration;
  conn: Conn;
  panel: Panel;
}

const SHARE_MS = 10_000;
interface Shared<T> {
  at: number;
  answer: Promise<T>;
}
const panels = new Map<string, Shared<Panel>>();
const players = new Map<string, Shared<string[]>>();

/** For tests. */
export function forget() {
  panels.clear();
  players.clear();
  forgetSessions();
}

function shared<T>(
  map: Map<string, Shared<T>>,
  key: string,
  read: () => Promise<T>,
  fresh = false,
) {
  const now = Date.now();
  for (const [k, v] of map) if (now - v.at >= SHARE_MS) map.delete(k);
  const hit = map.get(key);
  if (hit && !fresh) return hit.answer;
  const entry = { at: now, answer: read() };
  map.set(key, entry);
  entry.answer.catch(() => {
    if (map.get(key) === entry) map.delete(key);
  });
  return entry.answer;
}

function panelOf(sdk: Sdk, c: Conn, fresh = false) {
  return shared(
    panels,
    keyOf(c),
    async () => {
      const panel = await readPanel(sdk, c);
      const names = panel.servers.map((s) => ({ name: s.name, game: s.game, id: s.id }));
      // An integration that was removed drops out.
      await sdk.kv.set(`names:${c.base}`, names, { ttlSec: 86_400 }).catch(() => undefined);
      return panel;
    },
    fresh,
  );
}
const playersOf = (sdk: Sdk, c: Conn, s: Server) =>
  shared(players, `${keyOf(c)} ${s.id}`, () => readPlayers(sdk, c, s));

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Every panel the widget shows. One that fails is named; all failing is an error. */
async function sourcesOf(ctx: WidgetContext): Promise<{ sources: Source[]; warnings: string[] }> {
  const all = ctx.integration ? [ctx.integration] : (ctx.integrations ?? []);
  if (!all.length) throw new AmpError('Add your AMP panel under Admin → Integrations first.');
  const sources: Source[] = [];
  const warnings: string[] = [];
  await Promise.all(
    all.map(async (i) => {
      try {
        const conn = connOf(i.config, i.secrets);
        sources.push({ i, conn, panel: await panelOf(ctx.sdk, conn) });
      } catch (err) {
        warnings.push(all.length > 1 ? `${i.name}: ${reason(err)}` : reason(err));
      }
    }),
  );
  warnings.sort();
  if (!sources.length) throw new AmpError(warnings.join(' '));
  // They answer in any order; a board shouldn't shuffle.
  sources.sort((a, b) => a.i.name.localeCompare(b.i.name) || a.i.id - b.i.id);
  return { sources, warnings };
}

const viewOf = (via: number, s: Server, names: string[] | null): ServerView => ({
  id: s.id,
  name: s.name,
  game: s.game,
  host: s.host,
  state: s.state,
  label: s.label,
  players: s.players,
  maxPlayers: s.maxPlayers,
  art: s.art,
  via,
  names,
});

/** The first sign-ins at many servers can take a while: a board shows the names a refresh later. */
const NAMES_MS = 4_000;
function inTime<T>(answer: Promise<T>): Promise<T | null> {
  let timer: NodeJS.Timeout;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), NAMES_MS)));
  return Promise.race([answer.catch(() => null), late]).finally(() => clearTimeout(timer));
}

/** With who is playing, when that is wanted. A server that won't tell only goes without names. */
async function withNames(sdk: Sdk, src: Source, s: Server, wanted: boolean): Promise<ServerView> {
  const names = wanted && s.players ? await inTime(playersOf(sdk, src.conn, s)) : null;
  return viewOf(src.i.id, s, names?.length ? names : null);
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isOff = (s: Server) => s.state === 'stopped';

const ANY = /^(0\.0\.0\.0|127\.[\d.]+|localhost|\[?::1?\]?|\*)?$/i;

/** "0.0.0.0:25565" is every address of its machine: the panel's, when it runs there. */
export function addressesOf(s: Server, base: string, typed: unknown): string[] {
  const own = typeof typed === 'string' && typed.trim() ? typed.trim() : null;
  const out = s.endpoints.flatMap((e) => {
    const m = /^(.*):(\d{1,5})$/.exec(e);
    if (!m) return [];
    const [, host, port] = m as unknown as [string, string, string];
    const at = own ?? (ANY.test(host) ? (s.local ? new URL(base).hostname : null) : host);
    return at ? [`${at}:${port}`] : [];
  });
  return [...new Set(out)].slice(0, 3);
}

const NO_NAMES =
  'AMP doesn’t tell Colony who is playing: give Colony’s role in AMP the right to manage this server.';

async function detailOf(
  ctx: WidgetContext,
  sources: Source[],
  names: boolean,
): Promise<ServerDetail | null> {
  const src = sources.find((x) => String(x.i.id) === ctx.params.via);
  const s = src?.panel.servers.find((x) => x.id === ctx.params.server);
  if (!src || !s) return null;
  const { sdk } = ctx;
  const up = s.state === 'running' || s.state === 'sleeping';
  const [server, uptimeSec] = await Promise.all([
    withNames(sdk, src, s, names),
    up ? readUptime(sdk, src.conn, s).catch(() => null) : null,
  ]);
  return {
    server,
    cpuPct: s.cpuPct,
    memBytes: s.memBytes,
    maxMemBytes: s.maxMemBytes,
    uptimeSec,
    addresses: addressesOf(s, src.conn.base, src.i.config.playAddress),
    note: names && s.players && !server.names ? NO_NAMES : null,
    link: src.conn.base,
  };
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

async function test(
  config: Record<string, Json>,
  secrets: Record<string, string>,
  sdk: Sdk,
): Promise<Status> {
  try {
    const { servers, offline } = await panelOf(sdk, connOf(config, secrets), true);
    if (!servers.length) {
      return {
        state: 'degraded',
        reason:
          'AMP lets Colony in, but shows it no servers. Give its role in AMP the right to manage them.',
      };
    }
    const on = servers.filter((s) => !isOff(s) && s.state !== 'failed').length;
    const text = `${plural(servers.length, 'server')}, ${on} on.`;
    return offline.length
      ? { state: 'degraded', reason: `${text} AMP can’t reach ${offline.join(', ')}.` }
      : { state: 'up', reason: text };
  } catch (err) {
    return { state: 'down', reason: reason(err) };
  }
}

const ASKED = { start: 'is starting', stop: 'is stopping', restart: 'is restarting' } as const;
const HELP =
  'AMP doesn’t let Colony do this. Its role needs the right to start and stop this server, in the panel and in the server’s own settings; the module’s README says where.';

/** The widget asks for confirmation, by name; the name comes along and has to match. */
function action(asked: Power) {
  return async (_target: string | null, params: Record<string, Json>, ctx: ActionContext) => {
    let what = asked;
    const fail = (message: string) => ({ ok: false, message });
    const i = ctx.integration;
    if (!i || !i.type.startsWith('amp.')) return fail('Choose an AMP integration.');
    try {
      const conn = connOf(i.config, i.secrets);
      const s = (await panelOf(ctx.sdk, conn, true)).servers.find((x) => x.id === params.server);
      if (!s) return fail(`${i.name} no longer has this server.`);
      if (s.name !== params.name) return fail(`This server is ${s.name} now. Nothing was done.`);
      if (s.label === 'suspended') return fail(`${s.name} is suspended in AMP.`);
      const failed = s.state === 'failed';
      const off = isOff(s) || failed;
      // Starting is how a failed one comes back; that is what an automation asks for.
      if (failed && what === 'restart') what = 'start';
      if (what === 'start' ? !off && s.state !== 'sleeping' : off) {
        return fail(`${s.name} is ${s.label}.`);
      }
      try {
        const done = await power(ctx.sdk, conn, s, what);
        return done
          ? { ok: true, message: `${s.name} ${ASKED[what]}.` }
          : fail(`AMP is still loading ${s.name}. Press Start again in a minute.`);
      } catch (err) {
        return fail(err instanceof ForbiddenError ? HELP : reason(err));
      } finally {
        // The next refresh shows what became of it.
        panels.delete(keyOf(conn));
      }
    } catch (err) {
      return fail(reason(err));
    }
  };
}

async function attentionOf(sdk: Sdk, i: WidgetIntegration) {
  const conn = connOf(i.config, i.secrets);
  const { servers, offline } = await panelOf(sdk, conn);
  return [
    ...offline.map((name) => ({
      key: `${i.id}:host:${name}`,
      title: `AMP can’t reach ${name}`,
      detail: 'Its game servers can’t be seen or started',
      severity: 'critical' as const,
      href: conn.base,
    })),
    ...servers
      .filter((s) => s.state === 'failed' || s.state === 'waiting')
      .map((s) => ({
        key: `${i.id}:${s.id}`,
        title: s.state === 'failed' ? `${s.name} failed` : `${s.name} needs an answer in AMP`,
        detail: `${s.game} on ${s.host}`,
        severity: s.state === 'failed' ? ('critical' as const) : ('warning' as const),
        href: conn.base,
      })),
  ];
}

const namesOf = async (sdk: Sdk) =>
  (await sdk.kv.list('names:')).flatMap(
    ({ value }) => value as unknown as { name: string; game: string; id?: string }[],
  );

export default defineModule({
  onDisable: closeSessions,

  async attention({ sdk, integrations }) {
    // One that is down is listed by Colony itself.
    const up = integrations.filter((i) => i.status?.state !== 'down');
    return (await Promise.all(up.map((i) => attentionOf(sdk, i)))).flat();
  },

  integrations: {
    panel: { test: (config, secrets, { sdk }) => test(config, secrets, sdk) },
  },

  lookups: {
    async servers(query, { sdk }) {
      const q = query.trim().toLowerCase();
      return (await namesOf(sdk))
        .filter((s) => `${s.name} ${s.game}`.toLowerCase().includes(q))
        .slice(0, 20)
        .map((s) => ({ label: s.name, detail: s.game, value: { server: s.name } }));
    },
    /** For automations, which start and stop by AMP's own ID. */
    async power(query, { sdk }) {
      const q = query.trim().toLowerCase();
      return (await namesOf(sdk))
        .filter((s) => `${s.name} ${s.game}`.toLowerCase().includes(q))
        .flatMap((s) =>
          s.id ? [{ label: s.name, detail: s.game, value: { name: s.name, server: s.id } }] : [],
        )
        .slice(0, 20);
    },
  },

  actions: { start: action('start'), stop: action('stop'), restart: action('restart') },

  widgets: {
    async servers(options, ctx): Promise<ServersData | ServerDetail | null> {
      const { sources, warnings } = await sourcesOf(ctx);
      const names = options.names !== false;
      if (ctx.params.server) return detailOf(ctx, sources, names);
      const all = sources.flatMap((src) => src.panel.servers.map((s) => ({ src, s })));
      const kept = options.stopped === false ? all.filter(({ s }) => !isOff(s)) : all;
      kept.sort(
        (a, b) =>
          Number(isOff(a.s)) - Number(isOff(b.s)) ||
          (options.sort === 'players' ? (b.s.players ?? 0) - (a.s.players ?? 0) : 0) ||
          a.s.name.localeCompare(b.s.name),
      );
      return {
        warnings,
        servers: await Promise.all(kept.map(({ src, s }) => withNames(ctx.sdk, src, s, names))),
        hidden: all.length - kept.length,
      };
    },

    async server(options, ctx): Promise<ServerData | ServerDetail | null> {
      const { sources, warnings } = await sourcesOf(ctx);
      const names = options.names !== false;
      if (ctx.params.server) return detailOf(ctx, sources, names);
      const wanted =
        typeof options.server === 'string' && options.server.trim() ? options.server.trim() : null;
      for (const src of sources) {
        const s = wanted && src.panel.servers.find((x) => same(x.name, wanted));
        if (s) return { warnings, wanted, server: await withNames(ctx.sdk, src, s, names) };
      }
      return { warnings, wanted, server: null };
    },
  },

  mock: {
    widgets: {
      servers: (): ServersData => ({ warnings: [], servers: MOCK, hidden: 0 }),
      server: (): ServerData => ({ warnings: [], wanted: MOCK[0]!.name, server: MOCK[0]! }),
    },
  },
});

/** Sample data for mock mode (module development and screenshots). */
const MOCK: ServerView[] = (
  [
    [
      'Survival',
      'Minecraft Java Edition',
      'running',
      'running',
      3,
      20,
      ['Ash', 'Kit', 'Robin'],
      null,
    ],
    ['Midgard', 'Valheim', 'running', 'running', 2, 10, ['Sam', 'Alex'], 892970],
    ['Terraria', 'Terraria', 'running', 'running', 0, 8, null, 105600],
    ['Palworld', 'Palworld', 'busy', 'updating', null, 32, null, 1623730],
    ['Zomboid', 'Project Zomboid', 'stopped', 'stopped', null, 16, null, 108600],
  ] as const
).map(([name, game, state, label, on, max, names, app], n) => ({
  id: `mock-${n}`,
  via: 1,
  host: 'AMP',
  name,
  game,
  state,
  label,
  players: on,
  maxPlayers: max,
  names: names && [...names],
  art:
    app && `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${app}/header.jpg`,
}));
