import type { Sdk } from '@colony/sdk';
import {
  COLUMNS,
  iso,
  nextFire,
  occurrencesFrom,
  PlannerError,
  prefsOf,
  zoneOf,
  type Fire,
  type Item,
} from './store.ts';
import { addDays, wallOf } from './time.ts';

/**
 * Sending reminders: each once, and on time. An item knows its next one (`next_at`). When it's
 * due, one statement writes the reminder down and moves the item on to the one after, so a
 * crash at any point neither loses nor doubles it. Only then is it sent, and marked as sent
 * when Colony has taken it; one that wasn't marked goes out at the next look, also after a
 * restart. The only double left possible is a crash between those last two steps.
 */

export interface Due {
  alert: string;
  id: string;
  key: string;
  kind: 'task' | 'event';
  title: string;
  color: string | null;
  /** When the reminder went out. */
  firedAt: string;
  day: string;
  time: string | null;
  start: number;
}

const MAX_TRIES = 20;

/** What the phone shows below the title. */
export function reminderBody(sdk: Sdk, item: Item, key: string, now: number): string {
  const o = [...firstOf(item, key)][0];
  if (!o) return '';
  const zone = zoneOf(sdk);
  const today = wallOf(now, zone).day;
  const day = item.at ? wallOf(o.start, zone).day : o.day;
  const when =
    day === today
      ? 'today'
      : day === addDays(today, 1)
        ? 'tomorrow'
        : day === addDays(today, -1)
          ? 'yesterday'
          : // Noon, so that no time zone moves it to another day.
            `on ${sdk.format.date(o.start + (item.at ? 0 : 12 * 3_600_000))}`;
  const time = item.at ? ` at ${sdk.format.time(o.start)}` : '';
  const over = o.start < now - 5 * 60_000 && (item.at || day < today);
  const verb = item.kind === 'event' ? (over ? 'Started' : 'Starts') : over ? 'Was due' : 'Due';
  const line = `${verb} ${when}${time}`;
  return item.body ? `${line}\n\n${item.body.slice(0, 500)}` : line;
}

function* firstOf(item: Item, key: string) {
  for (const o of occurrencesFrom(item, key.slice(0, 10))) {
    if (o.key === key) yield o;
    return;
  }
}

/** Send what's due. Runs every few seconds; overlapping runs are skipped by Colony. */
export async function tick(sdk: Sdk, now = Date.now()): Promise<number> {
  const at = new Date(now).toISOString();
  const { rows } = await sdk.db.query<Item & { next_at: string | Date; next_for: string }>(
    `SELECT ${COLUMNS}, next_at, next_for FROM items
     WHERE next_at <= $1 AND deleted_at IS NULL ORDER BY next_at LIMIT 100`,
    [at],
  );
  for (const item of rows) {
    const { morning } = await prefsOf(sdk, item.owner);
    const ticked = item.rrule ? await tickedOf(sdk, item.id) : new Set<string>();
    // After a long stop only the latest one goes out, not one for every day missed.
    let due: Fire = { at: new Date(item.next_at).getTime(), key: item.next_for };
    let next = nextFire(item, due.at, morning, ticked);
    while (next && next.at <= now) {
      due = next;
      next = nextFire(item, due.at, morning, ticked);
    }
    await sdk.db.query(
      `WITH moved AS (
         UPDATE items SET next_at = $3, next_for = $4 WHERE id = $1 AND next_at = $2 RETURNING id, owner
       )
       INSERT INTO alerts (item_id, owner, occurrence, fire_at)
       SELECT id, owner, $5, $6 FROM moved ON CONFLICT DO NOTHING`,
      [
        item.id,
        iso(item.next_at),
        next ? new Date(next.at).toISOString() : null,
        next?.key ?? null,
        due.key,
        new Date(due.at).toISOString(),
      ],
    );
  }
  return send(sdk, now);
}

async function tickedOf(sdk: Sdk, id: string): Promise<Set<string>> {
  const r = await sdk.db.query<{ occurrence: string }>(
    'SELECT occurrence FROM done WHERE item_id = $1 ORDER BY occurrence DESC LIMIT 5000',
    [id],
  );
  return new Set(r.rows.map((x) => `${id}|${x.occurrence}`));
}

async function send(sdk: Sdk, now: number): Promise<number> {
  const { rows } = await sdk.db.query<
    Item & { alert: string; occurrence: string; to_owner: string }
  >(
    `SELECT a.id::text AS alert, a.occurrence, i.* FROM alerts a JOIN items i ON i.id = a.item_id
     WHERE a.sent_at IS NULL AND a.fire_at <= $1 AND a.tries < ${MAX_TRIES} AND i.deleted_at IS NULL
     ORDER BY a.fire_at, a.id LIMIT 50`,
    [new Date(now).toISOString()],
  );
  let sent = 0;
  for (const a of rows) {
    let channels: number;
    try {
      const r = await sdk.notify({
        title: a.title.slice(0, 200),
        body: reminderBody(sdk, a, a.occurrence, now),
        severity: 'info',
        userId: a.owner,
        link: '/m/planner/calendar',
        dedupKey: `reminder:${a.alert}`,
      });
      channels = r?.channels ?? 0;
    } catch (err) {
      // Too many at once: the rest goes out in a moment. That isn't a failed try.
      if ((err as { code?: string }).code === 'ERR_RATE_LIMIT') return sent;
      sdk.log.warn('A reminder could not be sent; Colony tries again.', {
        error: (err as Error).message,
      });
      await sdk.db.query('UPDATE alerts SET tries = tries + 1 WHERE id = $1', [a.alert]);
      continue;
    }
    await sdk.db.query('UPDATE alerts SET sent_at = $2, channels = $3 WHERE id = $1', [
      a.alert,
      new Date(now).toISOString(),
      channels,
    ]);
    sent++;
  }
  return sent;
}

/** Reminders this person hasn't dealt with: shown until done, snoozed or dismissed. */
export async function dueFor(sdk: Sdk, user: string, now = Date.now()): Promise<Due[]> {
  const { rows } = await sdk.db.query<
    Item & { alert: string; occurrence: string; sent_at: string }
  >(
    `SELECT DISTINCT ON (a.item_id, a.occurrence) a.id::text AS alert, a.occurrence, a.sent_at, i.*
     FROM alerts a JOIN items i ON i.id = a.item_id
     WHERE a.owner = $1 AND a.sent_at IS NOT NULL AND a.seen_at IS NULL AND i.deleted_at IS NULL
       AND a.fire_at > now() - interval '7 days'
     ORDER BY a.item_id, a.occurrence, a.id DESC LIMIT 100`,
    [user],
  );
  const zone = zoneOf(sdk);
  const out: Due[] = [];
  for (const a of rows) {
    const o = [...firstOf(a, a.occurrence)][0];
    if (!o) continue;
    // An event that's over needs nothing any more.
    if (a.kind === 'event' && Math.max(o.end, o.start + 15 * 60_000) < now) continue;
    const wall = a.at ? wallOf(o.start, zone) : { day: o.day, time: null };
    out.push({
      alert: a.alert,
      id: a.id,
      key: a.occurrence,
      kind: a.kind === 'event' ? 'event' : 'task',
      title: a.title,
      color: a.color,
      firedAt: iso(a.sent_at),
      ...wall,
      start: o.start,
    });
  }
  return out.sort((x, y) => x.firedAt.localeCompare(y.firedAt));
}

/** Put a reminder away; with `minutes`, it comes back then. */
export async function dismiss(
  sdk: Sdk,
  user: string,
  alert: string,
  minutes: number | null,
  now = Date.now(),
): Promise<void> {
  if (!/^\d{1,18}$/.test(alert)) throw new PlannerError('That reminder is gone.');
  const { rows } = await sdk.db.query<{ item_id: string; occurrence: string }>(
    `UPDATE alerts SET seen_at = now() FROM alerts mine
     WHERE mine.id = $1 AND mine.owner = $2 AND alerts.item_id = mine.item_id
       AND alerts.occurrence = mine.occurrence AND alerts.seen_at IS NULL AND alerts.sent_at IS NOT NULL
     RETURNING alerts.item_id, alerts.occurrence`,
    [alert, user],
  );
  const a = rows[0];
  if (!a) throw new PlannerError('That reminder is gone.');
  if (minutes !== null)
    await sdk.db.query(
      `INSERT INTO alerts (item_id, owner, occurrence, fire_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT DO NOTHING`,
      [a.item_id, user, a.occurrence, new Date(now + minutes * 60_000).toISOString()],
    );
}

export const prune = (sdk: Sdk) =>
  sdk.db.query(`DELETE FROM alerts WHERE sent_at < now() - interval '30 days'`);
