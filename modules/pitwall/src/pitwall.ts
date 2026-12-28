import type { Json, Sdk } from '@colony/sdk';

/**
 * Reading Pitwall. Its kiosk display (`/kiosk/data?token=…`) already gives out all the widgets
 * need as JSON, read-only and with the spoiler mode of the account the link belongs to applied, so
 * whatever Pitwall holds back never gets here.
 */

export interface Conn {
  /** Without a trailing slash. */
  url: string;
  token: string;
}

export class PitwallError extends Error {}

export type SessionState = 'done' | 'live' | 'next' | 'later' | 'cancelled';

export interface Session {
  /** As Pitwall shortens it: "FP1", "Qualifying", "Race". */
  label: string;
  state: SessionState;
  /** Null while the time isn't known. */
  start: string | null;
  weather: Weather | null;
}

export interface Weather {
  /** An emoji; may be empty. */
  icon: string;
  celsius: number | null;
  /** Chance of rain in percent. */
  rain: number | null;
}

export interface Row {
  pos: number;
  code: string;
  name: string;
  team: string | null;
  /** "#rrggbb"; null for a team Pitwall has no color for. */
  color: string | null;
  points: number;
  gap: number;
  /** Places won (positive) or lost since the round before. */
  change: number;
  followed: boolean;
}

export interface Kiosk {
  /** The event whose results spoiler mode holds back. */
  held: string | null;
  next: { event: string; session: string; start: string; forecast: Weather | null } | null;
  event: { name: string; season: number; round: number; place: string; sprint: boolean } | null;
  sessions: Session[];
  tires: { hard: string; medium: string; soft: string } | null;
  penalties: { driver: string; text: string }[];
  /** The round the standings are from. */
  round: number | null;
  drivers: Row[];
  teams: Row[];
}

/** The token out of a kiosk link, with or without the rest of it. */
export function tokenOf(raw: string): string | null {
  const text = raw.trim();
  const token = /[?&]token=([^&#\s]+)/.exec(text)?.[1] ?? text;
  return /^[\w-]{16,200}$/.test(token) ? token : null;
}

export function connOf(config: Record<string, Json>, secrets: Record<string, string>): Conn {
  const raw = typeof config.url === 'string' ? config.url.trim() : '';
  if (!/^https?:\/\//i.test(raw) || !URL.canParse(raw))
    throw new PitwallError('The address isn’t an http(s) address.');
  const token = tokenOf(secrets.kioskLink ?? '');
  if (!token)
    throw new PitwallError(
      'That isn’t a kiosk link. In Pitwall: Account › Kiosk display › Show my kiosk link.',
    );
  const u = new URL(raw);
  // Someone may paste the kiosk link as the address, too.
  const path = u.pathname.replace(/\/+$/, '').replace(/\/kiosk$/, '');
  return { url: `${u.origin}${path}`, token };
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null;
const list = (v: unknown): Obj[] =>
  Array.isArray(v) ? v.map(obj).filter((o): o is Obj => o !== null) : [];
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const time = (v: unknown) => {
  const s = str(v);
  return s && !Number.isNaN(Date.parse(s)) ? s : null;
};
/** Pitwall words it: "☀️ 22 °C / 72 °F · 5% rain", in one unit or both. Colony shows its own unit. */
export function weatherOf(v: unknown): Weather | null {
  const text = str(v);
  if (!text) return null;
  const read = (re: RegExp) => {
    const n = re.exec(text)?.[1];
    return n === undefined ? null : Number(n.replace('−', '-'));
  };
  const fahrenheit = read(/([-−]?\d+(?:\.\d+)?)\s*°F/);
  const celsius =
    read(/([-−]?\d+(?:\.\d+)?)\s*°C/) ?? (fahrenheit === null ? null : ((fahrenheit - 32) * 5) / 9);
  const rain = read(/(\d+)% rain/);
  const icon = /^\P{L}*?(?=\s*[-−]?\d|$)/u.exec(text)?.[0].trim() ?? '';
  return celsius === null && rain === null ? null : { icon, celsius, rain };
}
const STATES: readonly string[] = ['done', 'live', 'next', 'later', 'cancelled'];

function rowsOf(v: unknown): Row[] {
  return list(v).flatMap((r): Row[] => {
    const pos = num(r.pos);
    const name = str(r.name);
    if (pos === null || !name) return [];
    const color = str(r.color);
    return [
      {
        pos,
        name,
        code: str(r.code) ?? name.slice(0, 3).toUpperCase(),
        team: str(r.team),
        color: color && /^#[0-9a-f]{6}$/i.test(color) ? color : null,
        points: num(r.points) ?? 0,
        gap: num(r.gap) ?? 0,
        change: num(r.change) ?? 0,
        followed: r.followed === true,
      },
    ];
  });
}

export function parseKiosk(raw: unknown): Kiosk {
  const d = obj(raw);
  if (!d || !Array.isArray(d.timeline) || !Array.isArray(d.drivers))
    throw new PitwallError(
      'Something other than Pitwall answered. Check the address and its port; if a sign-in page is in front of it, use its address on your network.',
    );
  const next = obj(d.next);
  const start = time(next?.start);
  const event = obj(d.event);
  const tires = obj(d.tyres);
  const [hard, medium, soft] = [str(tires?.hard), str(tires?.medium), str(tires?.soft)];
  const weather = new Map(list(d.weather).map((w) => [str(w.label), weatherOf(w.text)]));
  return {
    held: str(d.held),
    next:
      next && start
        ? {
            event: str(next.event) ?? '',
            session: str(next.session) ?? 'Next session',
            start,
            forecast: weatherOf(next.forecast),
          }
        : null,
    event: event && {
      name: str(event.name) ?? 'Grand Prix',
      season: num(event.season) ?? 0,
      round: num(event.round) ?? 0,
      place: str(event.place) ?? '',
      sprint: event.sprint === true,
    },
    sessions: list(d.timeline).flatMap((s): Session[] => {
      const label = str(s.label);
      if (!label) return [];
      return [
        {
          label,
          state: STATES.includes(s.state as string) ? (s.state as SessionState) : 'later',
          start: time(s.start),
          weather: weather.get(label) ?? null,
        },
      ];
    }),
    tires: hard && medium && soft ? { hard, medium, soft } : null,
    penalties: list(d.penalties).flatMap((p) => {
      const driver = str(p.driver);
      return driver ? [{ driver, text: str(p.text) ?? '' }] : [];
    }),
    round: num(d.round),
    drivers: rowsOf(d.drivers),
    teams: rowsOf(d.constructors),
  };
}

export async function fetchKiosk(sdk: Sdk, conn: Conn): Promise<Kiosk> {
  const res = await sdk.http.fetch(
    `${conn.url}/kiosk/data?token=${encodeURIComponent(conn.token)}`,
    { headers: { accept: 'application/json' }, timeoutMs: 10_000 },
  );
  // A wrong token is a plain 404 there, like a page that doesn't exist.
  if (res.status === 404)
    throw new PitwallError(
      'Pitwall doesn’t know this kiosk link. Copy it again: Account › Kiosk display › Show my kiosk link.',
    );
  if (res.status >= 500) throw new PitwallError(`Pitwall has a problem (HTTP ${res.status}).`);
  let body: unknown = null;
  try {
    if (res.ok) body = res.json();
  } catch {
    // Not JSON: parseKiosk says what that means.
  }
  return parseKiosk(body);
}

/** Both widgets, on any number of boards, show the same answer. */
const KEEP_MS = 15_000;
const kept = new Map<string, { at: number; answer: Promise<Kiosk> }>();

export function readKiosk(sdk: Sdk, conn: Conn): Promise<Kiosk> {
  const key = `${conn.url} ${conn.token}`;
  const now = Date.now();
  for (const [k, v] of kept) if (now - v.at >= KEEP_MS) kept.delete(k);
  const have = kept.get(key);
  if (have) return have.answer;
  const entry = { at: now, answer: fetchKiosk(sdk, conn) };
  kept.set(key, entry);
  entry.answer.catch(() => {
    if (kept.get(key) === entry) kept.delete(key);
  });
  return entry.answer;
}

export const forget = () => kept.clear();
