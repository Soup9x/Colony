import {
  defineModule,
  type ActionContext,
  type ActionResult,
  type Json,
  type Sdk,
  type Status,
  type WidgetContext,
} from '@colony/sdk';
import {
  announce,
  connOf,
  OfflineError,
  PalworldError,
  readHealth,
  readPlayers,
  readSettings,
  save,
  type Conn,
  type Health,
  type Player,
  type Setting,
} from './palworld.ts';

/**
 * A Palworld server, read when a board asks and shared for a few seconds between widgets. The frame
 * rate and the number of players go into metrics, at most once a minute: from boards, and from
 * Colony's own check of the integration every 5 minutes, so there is history without a board.
 */

export interface ServerData {
  /** The integration, for the buttons. */
  via: number;
  /** Null while it doesn't answer; `why` then says so. */
  health: Health | null;
  why: string | null;
}
export interface PlayersData {
  players: Player[] | null;
  why: string | null;
}
export interface History {
  /** Unix seconds. */
  x: number[];
  fps: (number | null)[];
  players: (number | null)[];
}
export interface DetailData {
  history: History;
  settings: Setting[];
}

const SHARE_MS = 10_000;
interface Shared<T> {
  at: number;
  answer: Promise<T>;
}
const healths = new Map<string, Shared<Health>>();
const players = new Map<string, Shared<Player[]>>();
/** When each server's numbers were last written, by address. */
const written = new Map<string, number>();
const WRITE_MS = 55_000;

/** For tests. */
export function forget() {
  healths.clear();
  players.clear();
  written.clear();
}

function shared<T>(map: Map<string, Shared<T>>, c: Conn, read: () => Promise<T>) {
  const key = JSON.stringify([c.base, c.password]);
  const now = Date.now();
  for (const [k, v] of map) if (now - v.at >= SHARE_MS) map.delete(k);
  const hit = map.get(key);
  if (hit) return hit.answer;
  const entry = { at: now, answer: read() };
  map.set(key, entry);
  entry.answer.catch(() => {
    if (map.get(key) === entry) map.delete(key);
  });
  return entry.answer;
}

const tagsOf = (c: Conn) => ({ server: new URL(c.base).host });

async function record(sdk: Sdk, c: Conn, h: Health) {
  const now = Date.now();
  if (now - (written.get(c.base) ?? 0) < WRITE_MS) return;
  written.set(c.base, now);
  const tags = tagsOf(c);
  await sdk.metrics
    .write([
      { key: 'palworld.fps', value: h.fps, tags },
      { key: 'palworld.players', value: h.players, tags },
    ])
    .catch((err: Error) => sdk.log.warn('Could not store the readings', { error: err.message }));
}

const healthOf = (sdk: Sdk, c: Conn) =>
  shared(healths, c, async () => {
    const h = await readHealth(sdk, c);
    await record(sdk, c, h);
    return h;
  });

const DAY_MS = 86_400_000;

async function historyOf(sdk: Sdk, c: Conn): Promise<History> {
  const from = new Date(Date.now() - DAY_MS).toISOString();
  const ask = (key: string, agg: 'avg' | 'max') =>
    sdk.metrics.query({ key, from, resolution: '5m', agg, tags: tagsOf(c) }).catch(() => []);
  const [fps, on] = await Promise.all([ask('palworld.fps', 'avg'), ask('palworld.players', 'max')]);
  const at = (t: string) => Math.round(Date.parse(t) / 1000);
  const f = new Map(fps.map((p) => [at(p.time), Math.round(p.value)]));
  const n = new Map(on.map((p) => [at(p.time), p.value]));
  const known = [...new Set([...f.keys(), ...n.keys()])].sort((a, b) => a - b);
  // A gap where the server was off: without a point there, the line would run on through it.
  const x = known.flatMap((t, i) => (i && t - known[i - 1]! > 900 ? [t - 1, t] : [t]));
  return { x, fps: x.map((t) => f.get(t) ?? null), players: x.map((t) => n.get(t) ?? null) };
}

function bound(ctx: WidgetContext) {
  const i = ctx.integration;
  if (!i) throw new PalworldError('Add your Palworld server under Admin → Integrations first.');
  return { id: i.id, conn: connOf(i.config, i.secrets) };
}

/** A server that is off is something to show, not an error. */
async function orOff<T>(answer: Promise<T>): Promise<{ value: T | null; why: string | null }> {
  try {
    return { value: await answer, why: null };
  } catch (err) {
    if (err instanceof OfflineError) return { value: null, why: err.message };
    throw err;
  }
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function test(
  config: Record<string, Json>,
  secrets: Record<string, string>,
  sdk: Sdk,
): Promise<Status> {
  try {
    const h = await healthOf(sdk, connOf(config, secrets));
    const on = `${h.players}${h.maxPlayers ? ` of ${h.maxPlayers}` : ''}`;
    return { state: 'up', reason: `${h.name}: ${on} playing, ${Math.round(h.fps)} FPS.` };
  } catch (err) {
    return { state: 'down', reason: reason(err) };
  }
}

function action(run: (sdk: Sdk, c: Conn, params: Record<string, Json>) => Promise<ActionResult>) {
  return async (_target: string | null, params: Record<string, Json>, ctx: ActionContext) => {
    const i = ctx.integration;
    if (i?.type !== 'palworld.server') {
      return { ok: false, message: 'Choose a Palworld integration.' };
    }
    try {
      return await run(ctx.sdk, connOf(i.config, i.secrets), params);
    } catch (err) {
      return { ok: false, message: reason(err) };
    }
  };
}

export default defineModule({
  integrations: {
    server: { test: (config, secrets, { sdk }) => test(config, secrets, sdk) },
  },

  actions: {
    announce: action(async (sdk, c, params) => {
      // The game shows one line.
      const message = String(params.message).replace(/\s+/g, ' ').trim();
      if (!message) return { ok: false, message: 'Type a message first.' };
      await announce(sdk, c, message);
      return { ok: true, message: 'Everyone in the game sees it now.' };
    }),
    save: action(async (sdk, c) => {
      await save(sdk, c);
      return { ok: true, message: 'The world is saved.' };
    }),
  },

  widgets: {
    async server(_options, ctx): Promise<ServerData | DetailData> {
      const { id, conn } = bound(ctx);
      if (ctx.params.details) {
        const [history, settings] = await Promise.all([
          historyOf(ctx.sdk, conn),
          orOff(readSettings(ctx.sdk, conn)),
        ]);
        return { history, settings: settings.value ?? [] };
      }
      const { value, why } = await orOff(healthOf(ctx.sdk, conn));
      return { via: id, health: value, why };
    },

    async players(options, ctx): Promise<PlayersData> {
      const { conn } = bound(ctx);
      const { value, why } = await orOff(shared(players, conn, () => readPlayers(ctx.sdk, conn)));
      const list = value?.map((p) => (options.places === false ? { ...p, place: null } : p));
      list?.sort(
        (a, b) =>
          (options.sort === 'level' ? (b.level ?? 0) - (a.level ?? 0) : 0) ||
          a.name.localeCompare(b.name),
      );
      return { players: list ?? null, why };
    },
  },

  mock: {
    widgets: {
      server: (): ServerData => ({ via: 1, health: MOCK_HEALTH, why: null }),
      players: (): PlayersData => ({ players: MOCK_PLAYERS, why: null }),
    },
  },
});

/** Sample data for mock mode (module development and screenshots). */
const MOCK_HEALTH: Health = {
  name: 'Palpagos',
  version: 'v1.0.0',
  fps: 57,
  frameMs: 17.4,
  players: 3,
  maxPlayers: 32,
  day: 142,
  bases: 6,
  uptimeSec: 3 * 86_400 + 5 * 3600,
};
const MOCK_PLAYERS: Player[] = [
  { name: 'Ash', level: 48, pingMs: 24, buildings: 412, place: { x: 72, y: -412 } },
  { name: 'Kit', level: 31, pingMs: 88, buildings: 120, place: { x: -231, y: 96 } },
  { name: 'Robin', level: 9, pingMs: 41, buildings: 14, place: { x: 230, y: -480 } },
];
