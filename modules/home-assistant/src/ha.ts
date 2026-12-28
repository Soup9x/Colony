import type { Json, Sdk } from '@colony/sdk';

/**
 * Home Assistant's REST API (https://developers.home-assistant.io/docs/api/rest). It has no call
 * for rooms, so those come from a template, which only an administrator's token may render.
 */

export interface Conn {
  base: string;
  token: string;
  caCert?: string;
}

export interface Entity {
  id: string;
  /** `light` of `light.kitchen`. */
  domain: string;
  name: string;
  state: string;
  /** Home Assistant's kind of sensor: `temperature`, `door`. */
  kind: string | null;
  unit: string | null;
  /** The room it is in; null when it has none or rooms aren't known. */
  room: string | null;
  changedAt: string | null;
  attributes: Record<string, unknown>;
}

export interface Home {
  entities: Entity[];
  /** Rooms are unknown with a token that isn't an administrator's. */
  roomsKnown: boolean;
}

export class HaError extends Error {}

type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
export const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
export const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function connOf(config: Record<string, Json>, secrets: Record<string, string>): Conn {
  const token = (secrets.token ?? '').trim();
  if (!token) throw new HaError('Set an access token.');
  let url: URL;
  try {
    url = new URL(str(config.url) ?? '');
  } catch {
    throw new HaError('Set the address of Home Assistant.');
  }
  const caCert = str(config.caCert);
  // Only the host counts: people paste the page they have open (/lovelace/0).
  return { base: url.origin, token, ...(caCert ? { caCert } : {}) };
}
const keyOf = (c: Conn) => `${c.base} ${c.token}`;

// ── Requests ───────────────────────────────────────────────────────────────────────────────

/**
 * Home Assistant counts every refused token as a failed sign-in: it notifies its owner, and can
 * block the address. So a refused token isn't tried again for a while.
 */
const REFUSED_MS = 10 * 60_000;
const ROOMS_REFUSED_MS = 24 * 3600_000;
const refused = new Map<string, number>();
const roomsRefused = new Map<string, number>();
const within = (m: Map<string, number>, key: string, ms: number) =>
  Date.now() - (m.get(key) ?? -Infinity) < ms;

const REFUSED =
  'Home Assistant refused the access token. Create a new one there and paste it in this integration.';

/** Colony allows a module 5 requests a second, so few run at once and a refused one waits. */
const AT_ONCE = 3;
let running = 0;
const waiting: (() => void)[] = [];
async function paced<T>(run: () => Promise<T>): Promise<T> {
  if (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        return await run();
      } catch (err) {
        if ((err as { code?: string }).code !== 'ERR_RATE_LIMIT' || attempt === 2) throw err;
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
  } finally {
    // Hand the place to the next one, or give it up.
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

/** What went wrong with the connection, in words someone can act on. */
function explain(err: unknown, conn: Conn): Error {
  const e = err as Error & { code?: string };
  if (e.code === 'ERR_PERMISSION') return e;
  const message = err instanceof Error ? err.message : String(err);
  if (/SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|CERT_UNTRUSTED/.test(message)) {
    return new HaError(
      conn.caCert
        ? "Home Assistant's certificate isn't the one you gave, or isn't signed by it."
        : "Colony doesn't trust Home Assistant's certificate. Paste it under Certificate to trust.",
    );
  }
  if (/ALTNAME/.test(message)) {
    return new HaError(
      "Home Assistant's certificate is for another name. Use the address the certificate was made for.",
    );
  }
  if (/ENOTFOUND|EAI_AGAIN/.test(message) && conn.base.includes('.local')) {
    return new HaError(
      `Colony can't look up ${new URL(conn.base).hostname}. Use Home Assistant's IP address instead.`,
    );
  }
  const text = message.split(conn.token).join('…');
  return new HaError(`Home Assistant did not answer: ${text.slice(0, 200)}`);
}

async function request(sdk: Sdk, conn: Conn, path: string, body?: Json) {
  if (within(refused, keyOf(conn), REFUSED_MS)) throw new HaError(REFUSED);
  try {
    return await paced(() =>
      sdk.http.fetch(`${conn.base}${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          authorization: `Bearer ${conn.token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        timeoutMs: 10_000,
        ...(conn.caCert ? { caCert: conn.caCert } : {}),
      }),
    );
  } catch (err) {
    throw explain(err, conn);
  }
}

async function call(sdk: Sdk, conn: Conn, path: string, body?: Json): Promise<unknown> {
  const res = await request(sdk, conn, path, body);
  if (res.status === 401) {
    refused.set(keyOf(conn), Date.now());
    throw new HaError(REFUSED);
  }
  if (res.status === 403) {
    throw new HaError(
      "Home Assistant blocks Colony's address after failed sign-ins. Remove it from ip_bans.yaml there and restart Home Assistant.",
    );
  }
  if (res.status === 400 && path.startsWith('/api/states')) {
    // What it answers to a reverse proxy it doesn't know.
    throw new HaError(
      'Home Assistant refused the request (HTTP 400). Behind a reverse proxy, add that to trusted_proxies in Home Assistant.',
    );
  }
  if (!res.ok) throw new HaError(`Home Assistant answered HTTP ${res.status}.`);
  try {
    return JSON.parse(res.body) as unknown;
  } catch {
    throw new HaError(
      "There is no Home Assistant at this address (it isn't its API that answers).",
    );
  }
}

// ── Rooms and entities ─────────────────────────────────────────────────────────────────────

/** The rooms with what's in them (devices included), and what the owner hid. */
const ROOMS_TEMPLATE = `{% set ns = namespace(rooms=[]) %}{% for a in areas() %}{% set ns.rooms = ns.rooms + [[area_name(a), area_entities(a)]] %}{% endfor %}{{ {'rooms': ns.rooms, 'hidden': states | map(attribute='entity_id') | select('is_hidden_entity') | list} | tojson }}`;

interface Rooms {
  of: Map<string, string>;
  hidden: Set<string>;
}
const ROOMS_MS = 5 * 60_000;
const rooms = new Map<string, { at: number; answer: Promise<Rooms | null> }>();

async function readRooms(sdk: Sdk, conn: Conn): Promise<Rooms | null> {
  if (within(roomsRefused, keyOf(conn), ROOMS_REFUSED_MS)) return null;
  const res = await request(sdk, conn, '/api/template', { template: ROOMS_TEMPLATE });
  if (res.status === 401) {
    roomsRefused.set(keyOf(conn), Date.now());
    return null;
  }
  if (!res.ok) throw new HaError(`Home Assistant answered HTTP ${res.status}.`);
  const answer = obj(JSON.parse(res.body));
  const of = new Map<string, string>();
  for (const [room, entities] of (answer.rooms ?? []) as [string, string[]][]) {
    for (const id of entities) of.set(id, room);
  }
  return { of, hidden: new Set((answer.hidden ?? []) as string[]) };
}

function shared<T>(
  cache: Map<string, { at: number; answer: Promise<T> }>,
  key: string,
  ms: number,
  read: () => Promise<T>,
): Promise<T> {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && now - hit.at < ms) return hit.answer;
  const entry = { at: now, answer: read() };
  cache.set(key, entry);
  entry.answer.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });
  return entry.answer;
}

function entityOf(raw: unknown, known: Rooms | null): Entity | null {
  const o = obj(raw);
  const id = str(o.entity_id);
  if (!id || known?.hidden.has(id)) return null;
  const attributes = obj(o.attributes);
  return {
    id,
    domain: id.split('.')[0]!,
    name: str(attributes.friendly_name) ?? id,
    state: str(o.state) ?? 'unknown',
    kind: str(attributes.device_class),
    unit: str(attributes.unit_of_measurement),
    room: known?.of.get(id) ?? null,
    changedAt: str(o.last_changed),
    attributes,
  };
}

/** Widgets of one Home Assistant refresh together: one request answers them all. */
const STATES_MS = 8_000;
/** Right after a click, the next look has to be a new one. */
const FRESH_MS = 700;
const homes = new Map<string, { at: number; answer: Promise<Home> }>();

export function homeOf(sdk: Sdk, conn: Conn, fresh = false): Promise<Home> {
  const key = keyOf(conn);
  return shared(homes, key, fresh ? FRESH_MS : STATES_MS, async () => {
    // First, as this is what finds a refused token: the template would count as a second one.
    const states = await call(sdk, conn, '/api/states');
    if (!Array.isArray(states)) throw new HaError('There is no Home Assistant at this address.');
    const known = await shared(rooms, key, ROOMS_MS, () => readRooms(sdk, conn)).catch((err) => {
      sdk.log.warn('Could not read the rooms from Home Assistant', { error: String(err) });
      return null;
    });
    return {
      entities: states.map((s) => entityOf(s, known)).filter((e) => e !== null),
      roomsKnown: known !== null,
    };
  });
}

/** Everything read lately, for the search boxes in a widget's settings. */
export async function recentHomes(): Promise<Home[]> {
  const all = await Promise.allSettled([...homes.values()].map((h) => h.answer));
  return all.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
}

/** Its version, and the unit its thermostats report in. */
export async function configOf(sdk: Sdk, conn: Conn) {
  const config = obj(await call(sdk, conn, '/api/config'));
  return { version: str(config.version), unit: str(obj(config.unit_system).temperature) };
}

export async function turn(
  sdk: Sdk,
  conn: Conn,
  entities: string[],
  on: boolean,
  brightness?: number,
) {
  for (const domain of ['light', 'switch']) {
    const ids = entities.filter((e) => e.startsWith(`${domain}.`));
    if (!ids.length) continue;
    await call(sdk, conn, `/api/services/${domain}/turn_${on ? 'on' : 'off'}`, {
      entity_id: ids,
      ...(on && domain === 'light' && brightness ? { brightness_pct: brightness } : {}),
    });
  }
  homes.delete(keyOf(conn));
}

export async function turnOnScene(sdk: Sdk, conn: Conn, scene: string) {
  await call(sdk, conn, '/api/services/scene/turn_on', { entity_id: scene });
  homes.delete(keyOf(conn));
}

// ── History ────────────────────────────────────────────────────────────────────────────────

/** A point of a graph: unix seconds, and null while there was no reading. */
export type Point = [at: number, value: number | null];

const HISTORY_MS = 5 * 60_000;
const histories = new Map<string, { at: number; answer: Promise<Map<string, Point[]>> }>();

/** What each entity's number was over the last hours, at `steps` even moments. */
export function historyOf(
  sdk: Sdk,
  conn: Conn,
  ids: string[],
  hours: number,
  steps: number,
): Promise<Map<string, Point[]>> {
  for (const [k, v] of histories) if (Date.now() - v.at >= HISTORY_MS) histories.delete(k);
  if (!ids.length) return Promise.resolve(new Map());
  const key = [keyOf(conn), hours, steps, ...ids].join(' ');
  return shared(histories, key, HISTORY_MS, async () => {
    const end = Date.now();
    const start = end - hours * 3600_000;
    const q = new URLSearchParams({
      filter_entity_id: ids.join(','),
      end_time: new Date(end).toISOString(),
    });
    const path = `/api/history/period/${new Date(start).toISOString()}?${q}&minimal_response&no_attributes`;
    const out = new Map<string, Point[]>();
    for (const list of (await call(sdk, conn, path)) as unknown[]) {
      if (!Array.isArray(list) || !list.length) continue;
      const id = str(obj(list[0]).entity_id);
      if (!id) continue;
      const changes = list.map((c) => {
        const { last_changed, state } = obj(c);
        return { at: Date.parse(String(last_changed)), value: numberOf(String(state)) };
      });
      out.set(id, sample(changes, start, end, steps));
    }
    return out;
  });
}

/** A state holds until the next one, so each moment has the last value before it. */
export function sample(
  changes: { at: number; value: number | null }[],
  start: number,
  end: number,
  steps: number,
): Point[] {
  const out: Point[] = [];
  let i = 0;
  let value: number | null = null;
  for (let n = 0; n <= steps; n++) {
    const t = start + ((end - start) * n) / steps;
    while (i < changes.length && changes[i]!.at <= t) value = changes[i++]!.value;
    out.push([Math.round(t / 1000), value]);
  }
  return out;
}

/** A state as a number; null for "unavailable", "unknown" and words. */
export function numberOf(state: string): number | null {
  const n = state.trim() === '' ? NaN : Number(state);
  return Number.isFinite(n) ? n : null;
}

/** For tests: nothing remembered. */
export function forget() {
  for (const m of [refused, roomsRefused, rooms, homes, histories]) m.clear();
}
