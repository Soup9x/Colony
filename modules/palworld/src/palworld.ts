import type { Json, Sdk } from '@colony/sdk';

/**
 * Palworld's REST API (https://docs.palworldgame.com/category/rest-api): Basic auth as "admin"
 * with the server's AdminPassword. It also tells people's IP addresses and account IDs, which are
 * dropped here, and never reach a board.
 */

export class PalworldError extends Error {}
/** Nothing answers: the server is off, or its API can't be reached. */
export class OfflineError extends PalworldError {}

export interface Conn {
  /** "http://192.168.1.40:8212" */
  base: string;
  password: string;
}

export interface Health {
  name: string;
  version: string | null;
  fps: number;
  /** How long the server works on one frame. */
  frameMs: number | null;
  players: number;
  maxPlayers: number | null;
  /** The day in the game. */
  day: number | null;
  bases: number | null;
  uptimeSec: number | null;
}

export interface Player {
  name: string;
  level: number | null;
  pingMs: number | null;
  buildings: number | null;
  /** On the game's own map; null when it isn't known or shown. */
  place: { x: number; y: number } | null;
}

/** One line of the world's settings. */
export interface Setting {
  label: string;
  value: string;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function connOf(config: Record<string, Json>, secrets: Record<string, string>): Conn {
  const raw = str(config.url) ?? '';
  if (!/^https?:\/\//i.test(raw) || !URL.canParse(raw)) {
    throw new PalworldError('The address isn’t an http(s) address.');
  }
  if (!secrets.password) throw new PalworldError('Set the server’s admin password.');
  // Someone may paste the address with /v1/api behind it.
  return { base: new URL(raw).origin, password: secrets.password };
}

const NOT_PALWORLD =
  'Something other than Palworld’s REST API answered. Check the address and its port, normally 8212.';

async function call(
  sdk: Sdk,
  c: Conn,
  path: string,
  post?: { body?: Json; timeoutMs?: number },
): Promise<string> {
  let res;
  try {
    res = await sdk.http.fetch(`${c.base}/v1/api/${path}`, {
      method: post ? 'POST' : 'GET',
      headers: {
        accept: 'application/json',
        authorization: `Basic ${Buffer.from(`admin:${c.password}`).toString('base64')}`,
        ...(post?.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(post?.body !== undefined ? { body: JSON.stringify(post.body) } : {}),
      timeoutMs: post?.timeoutMs ?? 8_000,
    });
  } catch (err) {
    const e = err as Error & { code?: string };
    if (e.code !== 'ERR_HTTP' && e.code !== 'ERR_TIMEOUT') throw err;
    if (/CERT|SELF_SIGNED|UNABLE_TO|EPROTO|SSL/.test(e.message)) {
      throw new PalworldError(`No secure connection: ${e.message}`);
    }
    throw new OfflineError(
      e.code === 'ERR_TIMEOUT'
        ? 'Palworld did not answer in time. The server may be off, or a firewall is in the way.'
        : 'Palworld does not answer. The server may be off, or its REST API isn’t turned on.',
    );
  }
  if (res.status === 401 || res.status === 403) {
    throw new PalworldError('Palworld refused the admin password.');
  }
  if (res.status === 404) throw new PalworldError(NOT_PALWORLD);
  if (!res.ok) throw new PalworldError(`Palworld answered with HTTP ${res.status}.`);
  return res.body;
}

async function read(sdk: Sdk, c: Conn, path: string): Promise<Obj> {
  const text = await call(sdk, c, path);
  let body: Obj | null = null;
  try {
    body = obj(JSON.parse(text));
  } catch {
    // Not JSON: a web page, say.
  }
  if (!body) throw new PalworldError(NOT_PALWORLD);
  return body;
}

export async function readHealth(sdk: Sdk, c: Conn): Promise<Health> {
  const [m, info] = await Promise.all([read(sdk, c, 'metrics'), read(sdk, c, 'info')]);
  const fps = num(m.serverfps);
  if (fps === null) throw new PalworldError(NOT_PALWORLD);
  return {
    name: str(info.servername) ?? 'Palworld',
    version: str(info.version),
    fps,
    frameMs: num(m.serverframetime),
    players: num(m.currentplayernum) ?? 0,
    maxPlayers: num(m.maxplayernum),
    day: num(m.days),
    bases: num(m.basecampnum),
    uptimeSec: num(m.uptime),
  };
}

/** The server's coordinates are turned a quarter from the map's (palworld.wiki.gg/wiki/Maps). */
export function placeOf(x: unknown, y: unknown): Player['place'] {
  const [px, py] = [num(x), num(y)];
  // Someone who is still joining is at exactly 0, 0.
  if (px === null || py === null || (px === 0 && py === 0)) return null;
  // `+ 0` turns -0 into 0.
  return { x: Math.round((py - 158_000) / 459) + 0, y: Math.round((px + 123_888) / 459) + 0 };
}

export async function readPlayers(sdk: Sdk, c: Conn): Promise<Player[]> {
  const { players } = await read(sdk, c, 'players');
  if (!Array.isArray(players)) throw new PalworldError(NOT_PALWORLD);
  return players.flatMap((raw): Player[] => {
    const p = obj(raw);
    if (!p) return [];
    const ping = num(p.ping);
    return [
      {
        name: str(p.name) ?? 'Someone joining',
        level: num(p.level),
        pingMs: ping === null ? null : Math.round(ping),
        buildings: num(p.building_count),
        place: placeOf(p.location_x, p.location_y),
      },
    ];
  });
}

const times = (v: unknown) => {
  const n = num(v);
  return n === null ? null : `×${Math.round(n * 100) / 100}`;
};
const count = (v: unknown) => {
  const n = num(v);
  return n === null ? null : String(n);
};
const yes = (v: unknown) => (typeof v === 'boolean' ? (v ? 'On' : 'Off') : null);
const PENALTY: Record<string, string> = {
  none: 'Nothing is dropped',
  item: 'Items, not equipment',
  itemandequipment: 'Items and equipment',
  all: 'Items, equipment and Pals',
};

/** The settings players ask about; the server has some 70. */
const SETTINGS: [key: string, label: string, show: (v: unknown) => string | null][] = [
  ['ExpRate', 'Experience', times],
  ['PalCaptureRate', 'Catching Pals', times],
  ['PalSpawnNumRate', 'Number of Pals', times],
  ['CollectionDropRate', 'Gathered items', times],
  ['EnemyDropItemRate', 'Dropped items', times],
  ['WorkSpeedRate', 'Work speed', times],
  ['PalDamageRateAttack', 'Damage by Pals', times],
  ['PlayerDamageRateAttack', 'Damage by players', times],
  ['DayTimeSpeedRate', 'Speed of the day', times],
  ['NightTimeSpeedRate', 'Speed of the night', times],
  [
    'PalEggDefaultHatchingTime',
    'Hatching a huge egg',
    (v) => (num(v) === null ? null : `${Math.round(num(v)! * 10) / 10} h`),
  ],
  [
    'DeathPenalty',
    'Lost on death',
    (v) => (str(v) ? (PENALTY[str(v)!.toLowerCase()] ?? str(v)) : null),
  ],
  ['bIsPvP', 'PvP', yes],
  ['bEnableInvaderEnemy', 'Raids', yes],
  ['GuildPlayerMaxNum', 'Players in a guild', count],
  ['BaseCampMaxNum', 'Bases in the world, at most', count],
  ['BaseCampWorkerMaxNum', 'Pals at a base, at most', count],
];

export async function readSettings(sdk: Sdk, c: Conn): Promise<Setting[]> {
  const s = await read(sdk, c, 'settings');
  return SETTINGS.flatMap(([key, label, show]) => {
    const value = show(s[key]);
    return value === null ? [] : [{ label, value }];
  });
}

export const announce = (sdk: Sdk, c: Conn, message: string) =>
  call(sdk, c, 'announce', { body: { message } });
/** A big world takes a while. */
export const save = (sdk: Sdk, c: Conn) => call(sdk, c, 'save', { timeoutMs: 45_000 });
