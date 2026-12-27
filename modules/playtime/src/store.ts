import type { Json, Sdk } from '@colony/sdk';
import { spread } from './days.ts';

/** From counters that only go up to minutes per day. */

export type Source = 'steam' | 'xbox';

/** What the `steam-playtime` and `xbox-playtime` services give per account. */
export interface Reading {
  /** Null when it couldn't be read; then `problem` says why. */
  id: string | null;
  name: string;
  games: {
    id: string;
    name: string;
    art: string | null;
    minutes: number;
    lastPlayed: number | null;
  }[];
  problem: string | null;
}

export interface Account {
  id: string;
  source: Source;
  name: string;
  since: number;
  readAt: number;
}

interface GameRow {
  game: string;
  name: string;
  art: string | null;
  minutes: number;
  counted_at: string | number;
}

/** A counter can run a little ahead of the clock. */
const SLACK_MS = 3_600_000;

export async function accounts(sdk: Sdk): Promise<Account[]> {
  const { rows } = await sdk.db.query<{
    id: string;
    source: Source;
    name: string;
    since: string | number;
    read_at: string | number;
  }>('SELECT id, source, name, since, read_at FROM accounts ORDER BY source, name');
  return rows.map(({ read_at, since, ...a }) => ({
    ...a,
    since: Number(since),
    readAt: Number(read_at),
  }));
}

/** Add what was played since the last look. The first look at an account only notes its counters. */
export async function record(
  sdk: Sdk,
  source: Source,
  reading: Reading & { id: string },
  now: number,
  zone: string,
) {
  const id = `${source}:${reading.id}`;
  const account = (await accounts(sdk)).find((a) => a.id === id);
  const { rows } = await sdk.db.query<GameRow>(
    'SELECT game, name, art, minutes, counted_at FROM games WHERE account = $1',
    [id],
  );
  const had = new Map(rows.map((r) => [r.game, r]));
  const changed: Json[] = [];
  const played: Json[] = [];
  for (const g of reading.games) {
    const minutes = Math.round(g.minutes);
    const old = had.get(g.id);
    if (
      old &&
      old.minutes === minutes &&
      old.name === g.name &&
      (g.art === null || old.art === g.art)
    )
      continue;
    const moved = !old || old.minutes !== minutes;
    changed.push({
      game: g.id,
      name: g.name,
      art: g.art,
      minutes,
      counted_at: moved ? now : Number(old.counted_at),
    });
    if (!account) continue;
    const added = minutes - (old?.minutes ?? 0);
    // Nobody plays longer than the time that passed: such a jump is a correction, or a game that
    // was hidden until now.
    const possible = old
      ? added * 60_000 <= now - Number(old.counted_at) + SLACK_MS
      : added * 60_000 <= now - account.since && (g.lastPlayed ?? now) > account.since;
    if (added <= 0 || !possible) continue;
    for (const [day, part] of spread(added, g.lastPlayed, account.readAt, now, zone))
      played.push({ game: g.id, day, minutes: part });
  }
  // One statement, so that counters and days can't come apart.
  await sdk.db.query(
    `WITH g AS (
       INSERT INTO games (account, game, name, art, minutes, counted_at)
       SELECT $1::text, x.game, x.name, x.art, x.minutes, x.counted_at
       FROM jsonb_to_recordset($5::jsonb) AS x(game text, name text, art text, minutes integer,
         counted_at bigint)
       ON CONFLICT (account, game) DO UPDATE SET name = excluded.name,
         art = coalesce(excluded.art, games.art), minutes = excluded.minutes,
         counted_at = excluded.counted_at
     ), p AS (
       INSERT INTO played (account, game, day, minutes)
       SELECT $1::text, x.game, x.day, x.minutes
       FROM jsonb_to_recordset($6::jsonb) AS x(game text, day text, minutes integer)
       ON CONFLICT (account, game, day) DO UPDATE SET minutes = played.minutes + excluded.minutes
     )
     INSERT INTO accounts (id, source, name, since, read_at) VALUES ($1::text, $2, $3, $4, $4)
     ON CONFLICT (id) DO UPDATE SET name = excluded.name, read_at = excluded.read_at`,
    [id, source, reading.name, now, JSON.stringify(changed), JSON.stringify(played)],
  );
}

export interface PlayedRow {
  day: string;
  source: Source;
  name: string;
  art: string | null;
  minutes: number;
}

export async function playedSince(sdk: Sdk, day: string, sources: Source[]) {
  const { rows } = await sdk.db.query<PlayedRow>(
    `SELECT p.day, a.source, g.name, g.art, sum(p.minutes)::integer AS minutes
     FROM played p JOIN games g USING (account, game) JOIN accounts a ON a.id = p.account
     WHERE p.day >= $1 AND a.source = ANY($2::text[])
     GROUP BY p.day, a.source, g.name, g.art ORDER BY p.day LIMIT 10000`,
    [day, sources],
  );
  return rows;
}

/** All the hours Steam and Xbox ever counted, most played first. */
export async function allTime(sdk: Sdk, sources: Source[]) {
  const { rows } = await sdk.db.query<Omit<PlayedRow, 'day'>>(
    `SELECT a.source, g.name, g.art, g.minutes
     FROM games g JOIN accounts a ON a.id = g.account
     WHERE a.source = ANY($1::text[]) ORDER BY g.minutes DESC LIMIT 5000`,
    [sources],
  );
  return rows;
}
