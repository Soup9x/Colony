import type { Sdk } from '@colony/sdk';
import { WINDOWS, type Limit, type LimitId, type Logged } from './reports.ts';
import { newSession, type Session } from './sessions.ts';

export type Limits = Partial<Record<LimitId, Limit & { at: number }>>;

const KEEP = { sessions: '7 days', requests: '90 days' };
export const KEEP_DAYS = 90;

/** Change sessions, or make them. Callers take turns (backend.ts), so nothing is lost between. */
export async function changeSessions(
  sdk: Sdk,
  keys: string[],
  now: number,
  change: (of: (key: string) => Session) => void,
): Promise<Session[]> {
  const { rows } = await sdk.db.query<{ key: string; data: Session }>(
    'SELECT key, data FROM sessions WHERE key = ANY($1)',
    [keys],
  );
  const found = new Map(rows.map((r) => [r.key, r.data]));
  change((key) => {
    let s = found.get(key);
    if (!s) found.set(key, (s = newSession(key, now)));
    return s;
  });
  for (const s of found.values())
    await sdk.db.query(
      `INSERT INTO sessions (key, at, data) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET at = excluded.at, data = excluded.data`,
      [s.key, new Date(s.activeAt).toISOString(), JSON.stringify(s)],
    );
  return [...found.values()];
}

export async function recentSessions(sdk: Sdk, since: number): Promise<Session[]> {
  const { rows } = await sdk.db.query<{ data: Session }>(
    'SELECT data FROM sessions WHERE at >= $1 ORDER BY at DESC LIMIT 200',
    [new Date(since).toISOString()],
  );
  return rows.map((r) => r.data);
}

export async function addRequests(sdk: Sdk, events: Logged[], sessions: Session[]) {
  const projects = new Map(sessions.map((s) => [s.key, s.project]));
  const rows = events.flatMap((e) =>
    e.what.is === 'reply'
      ? [
          {
            ...e.what.request,
            at: new Date(e.sentAt).toISOString(),
            session: e.key,
            project: e.project || projects.get(e.key) || '',
          },
        ]
      : [],
  );
  if (!rows.length) return;
  await sdk.db.query(
    `INSERT INTO requests (id, at, session, project, model, input, output, cache_read, cache_write, cost)
     SELECT id, at, session, project, model, input, output, "cacheRead", "cacheWrite", cost
     FROM jsonb_to_recordset($1::jsonb) AS r (id text, at timestamptz, session text, project text,
       model text, input bigint, output bigint, "cacheRead" bigint, "cacheWrite" bigint, cost bigint)
     ON CONFLICT (id) DO NOTHING`,
    [JSON.stringify(rows)],
  );
}

export interface Sum {
  /** Read by Claude for the first time, and written by it. */
  fresh: number;
  /** Read again from the cache, at a tenth of the price or less. */
  cached: number;
  /** Millionths of a US dollar. */
  cost: number;
}
const SUM = `sum(input + output + cache_write)::float8 AS fresh, sum(cache_read)::float8 AS cached,
  sum(cost)::float8 AS cost`;

/** Per day, project and model, from the start of the day `days - 1` days ago. */
export async function usageOf(sdk: Sdk, days: number, zone: string, today: string) {
  const from = `at >= ($1::date - $2::int)::timestamp AT TIME ZONE $3`;
  const args = [today, days - 1, zone];
  const q = async <T>(name: string, by: string) =>
    (
      await sdk.db.query<T & Sum>(
        `SELECT ${name}, ${SUM} FROM requests WHERE ${from} GROUP BY ${by} ORDER BY fresh DESC LIMIT 400`,
        args,
      )
    ).rows;
  const day = `to_char(at AT TIME ZONE $3, 'YYYY-MM-DD')`;
  const [perDay, projects, models] = await Promise.all([
    q<{ day: string }>(`${day} AS day`, '1'),
    // Claude Code writes a repository's name in lower case, a folder's name as it is.
    q<{ name: string }>('min(project) AS name', 'lower(project)'),
    q<{ name: string }>('model AS name', 'model'),
  ]);
  return { perDay, projects, models };
}

export async function costOfSessions(sdk: Sdk, keys: string[]) {
  const { rows } = await sdk.db.query<{ session: string } & Sum>(
    `SELECT session, ${SUM} FROM requests WHERE session = ANY($1) GROUP BY session`,
    [keys],
  );
  return new Map(rows.map((r) => [r.session, r]));
}

/**
 * Sessions that have been idle report old numbers. Within one window use only grows, so the
 * highest is the latest; a window that ends later is a new one.
 */
export function mergeLimits(have: Limits, next: Partial<Record<LimitId, Limit>>, now: number) {
  const out: Limits = { ...have };
  for (const id of WINDOWS) {
    const n = next[id];
    if (!n || n.resetsAt <= now) continue;
    const h = have[id];
    // The same window's end can differ by a few seconds.
    const newer = !h || n.resetsAt > h.resetsAt + 60_000;
    const same = h && Math.abs(n.resetsAt - h.resetsAt) <= 60_000;
    if (newer || (same && n.used >= h.used)) out[id] = { ...n, at: now };
  }
  return out;
}

export async function tidy(sdk: Sdk) {
  await sdk.db.query(`DELETE FROM sessions WHERE at < now() - interval '${KEEP.sessions}'`);
  await sdk.db.query(`DELETE FROM requests WHERE at < now() - interval '${KEEP.requests}'`);
}
