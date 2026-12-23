import type { Json, Sdk } from '@colony/sdk';
import { daysFrom, parseRule } from './repeat.ts';
import { addDays, instantOf, isDay, isTime, isZone, occurrenceKey, wallOf } from './time.ts';

/** Items in the database, what they look like on a page, and who may see and change them. */

export type Kind = 'task' | 'event' | 'note';
export const COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'indigo', 'purple', 'pink'];

export interface Item {
  id: string;
  owner: string;
  owner_name: string;
  kind: Kind;
  title: string;
  body: string;
  day: string | null;
  at: string | null;
  tz: string;
  minutes: number;
  days: number;
  rrule: string | null;
  skips: string[];
  moved: string[];
  parent: string | null;
  remind: number[];
  color: string | null;
  pinned: boolean;
  shared: boolean;
  done_at: string | Date | null;
  google_id: string | null;
  google_updated: string | null;
  rev: number;
  pushed_rev: number;
  deleted_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
}

/** One thing on a calendar, on the clock of Colony's time zone. */
export interface Entry {
  id: string;
  /** Which occurrence of it. */
  key: string;
  source: 'colony' | 'google';
  kind: Kind;
  title: string;
  day: string;
  time: string | null;
  /** The last day it's on. */
  endDay: string;
  endTime: string | null;
  /** The instants, for "in 20 minutes" and what's over. */
  start: number;
  end: number;
  done: boolean;
  repeats: boolean;
  color: string | null;
  /** Google's own color of that calendar. */
  tint?: string;
  shared: boolean;
  mine: boolean;
  by?: string;
  where?: string;
  calendar?: string;
  href?: string;
}

/** A to-do as the lists show it: a repeating one is its current occurrence. */
export interface Task {
  id: string;
  key: string;
  title: string;
  body: string;
  day: string | null;
  time: string | null;
  /** When it's due: with only a day, at the end of it. */
  due: number | null;
  done: boolean;
  doneAt: string | null;
  rrule: string | null;
  remind: boolean;
  color: string | null;
  pinned: boolean;
  shared: boolean;
  mine: boolean;
  by?: string;
}

export interface Note {
  id: string;
  title: string;
  body: string;
  color: string | null;
  pinned: boolean;
  shared: boolean;
  mine: boolean;
  by?: string;
  updatedAt: string;
}

export interface Prefs {
  /** When to remind of something that has a day but no time. */
  morning: string;
}
export const DEFAULT_PREFS: Prefs = { morning: '09:00' };

/** Said to the person who asked. */
export class PlannerError extends Error {}

export const LIMITS = { itemsPerPerson: 5000, title: 300, body: 8000, rangeDays: 100 };

export const COLUMNS = `id, owner, owner_name, kind, title, body, day, at, tz, minutes, days, rrule, skips,
  moved, parent, remind, color, pinned, shared, done_at, google_id, google_updated, rev, pushed_rev, deleted_at,
  created_at, updated_at`;

export const iso = (v: string | Date) => new Date(v).toISOString();
export const zoneOf = (sdk: Sdk) => sdk.format.prefs?.timezone ?? 'UTC';

export async function prefsOf(sdk: Sdk, owner: string): Promise<Prefs> {
  return { ...DEFAULT_PREFS, ...(await sdk.kv.get<Partial<Prefs>>(`prefs:${owner}`)) };
}

// ---- occurrences ---------------------------------------------------------------------------

export interface Occurrence {
  key: string;
  day: string;
  start: number;
  end: number;
}

function occurrenceOn(item: Item, day: string): Occurrence {
  const key = occurrenceKey(day, item.at);
  if (item.at) {
    const start = instantOf(day, item.at, item.tz);
    return { key, day, start, end: start + item.minutes * 60_000 };
  }
  return {
    key,
    day,
    start: instantOf(day, '00:00', item.tz),
    end: instantOf(addDays(day, item.days), '00:00', item.tz),
  };
}

/** From a day on, in order, without the ones left out or moved. */
export function* occurrencesFrom(item: Item, from: string): Generator<Occurrence> {
  if (!item.day) return;
  const out = new Set([...item.skips, ...item.moved]);
  for (const day of daysFrom(
    { day: item.day, time: item.at, tz: item.tz, rrule: item.rrule },
    from,
  ))
    if (!out.has(occurrenceKey(day, item.at))) yield occurrenceOn(item, day);
}

/** How many days one occurrence can reach over. */
const span = (item: Item) => (item.at ? Math.ceil(item.minutes / 1440) + 1 : item.days);

function entryOf(item: Item, o: Occurrence, user: string, zone: string, done: boolean): Entry {
  // Something for a whole day is on that day wherever you are; a time moves with the zone.
  const from = item.at ? wallOf(o.start, zone) : { day: o.day, time: null };
  // Ending at midnight isn't being on the next day too.
  const to = item.at
    ? wallOf(o.end > o.start ? o.end - 1 : o.end, zone)
    : { day: addDays(o.day, item.days - 1), time: null };
  return {
    id: item.id,
    key: o.key,
    source: 'colony',
    kind: item.kind,
    title: item.title,
    day: from.day,
    time: from.time,
    endDay: to.day,
    endTime: item.at && item.minutes ? wallOf(o.end, zone).time : null,
    start: o.start,
    end: o.end,
    done,
    repeats: !!item.rrule && !!parseRule(item.rrule),
    color: item.color,
    shared: item.shared,
    mine: item.owner === user,
    ...(item.owner === user ? {} : { by: item.owner_name }),
  };
}

const byStart = (a: Entry, b: Entry) =>
  a.day.localeCompare(b.day) ||
  Number(!!a.time) - Number(!!b.time) ||
  a.start - b.start ||
  a.title.localeCompare(b.title);
export const sortEntries = (list: Entry[]) => list.sort(byStart);

// ---- reading -------------------------------------------------------------------------------

const VISIBLE = `(owner = $1 OR shared) AND deleted_at IS NULL`;

async function doneKeys(sdk: Sdk, ids: string[], from: string): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const r = await sdk.db.query<{ item_id: string; occurrence: string }>(
    'SELECT item_id, occurrence FROM done WHERE item_id = ANY($1::uuid[]) AND occurrence >= $2 LIMIT 10000',
    [ids, from],
  );
  return new Set(r.rows.map((x) => `${x.item_id}|${x.occurrence}`));
}

/** Everything of Colony's own on these days (both included). */
export async function entries(sdk: Sdk, user: string, from: string, to: string): Promise<Entry[]> {
  const zone = zoneOf(sdk);
  // A day's slack on each side: an item's own zone can be a day away from Colony's.
  const { rows } = await sdk.db.query<Item>(
    `SELECT ${COLUMNS} FROM items WHERE ${VISIBLE} AND kind <> 'note' AND day IS NOT NULL
       AND day <= $3 AND (rrule IS NOT NULL OR
         to_char(day::date + (CASE WHEN at IS NULL THEN days ELSE minutes / 1440 + 2 END), 'YYYY-MM-DD') >= $2)
     ORDER BY day LIMIT 5000`,
    [user, addDays(from, -1), addDays(to, 1)],
  );
  const repeating = rows.filter((i) => i.rrule);
  const ticked = await doneKeys(
    sdk,
    repeating.map((i) => i.id),
    addDays(from, -40),
  );
  const out: Entry[] = [];
  for (const item of rows) {
    for (const o of occurrencesFrom(item, addDays(from, -span(item) - 1))) {
      if (o.day > addDays(to, 1)) break;
      const done = item.rrule ? ticked.has(`${item.id}|${o.key}`) : !!item.done_at;
      const e = entryOf(item, o, user, zone, done);
      if (e.day <= to && e.endDay >= from) out.push(e);
      if (out.length >= 5000) return sortEntries(out);
    }
  }
  return sortEntries(out);
}

/**
 * The occurrence a repeating to-do stands at: today's or the latest one that's still open, and
 * once that's ticked off, the next. Days that were missed don't pile up.
 */
function current(item: Item, today: string, ticked: Set<string>): Occurrence | null {
  const out = new Set([...item.skips, ...item.moved]);
  let last: string | null = null;
  const rule = { day: item.day!, time: item.at, tz: item.tz, rrule: item.rrule };
  // Far enough back for one that comes once a year.
  for (const day of daysFrom(rule, addDays(today, -800))) {
    const key = occurrenceKey(day, item.at);
    if (out.has(key)) continue;
    const open = !ticked.has(`${item.id}|${key}`);
    if (day <= today) last = open ? day : null;
    else if (last) break;
    else if (open) return occurrenceOn(item, day);
  }
  return last ? occurrenceOn(item, last) : null;
}

export async function tasks(sdk: Sdk, user: string, now = Date.now()): Promise<Task[]> {
  const zone = zoneOf(sdk);
  const { rows } = await sdk.db.query<Item>(
    `SELECT ${COLUMNS} FROM items WHERE ${VISIBLE} AND kind = 'task'
       AND (done_at IS NULL OR done_at > now() - interval '14 days')
     ORDER BY created_at LIMIT 5000`,
    [user],
  );
  const ticked = await doneKeys(
    sdk,
    rows.filter((i) => i.rrule).map((i) => i.id),
    '',
  );
  const out: Task[] = [];
  for (const item of rows) {
    let o: Occurrence | null = null;
    let done = !!item.done_at;
    if (item.day && item.rrule) {
      o = current(item, wallOf(now, item.tz).day, ticked);
      // Every one of them is done: nothing left to do, so it's done itself.
      if (!o) {
        const all = [...ticked].filter((k) => k.startsWith(`${item.id}|`)).sort();
        const key = all.at(-1)?.split('|')[1];
        if (!key) continue;
        o = occurrenceOn(item, key.slice(0, 10));
        done = true;
      }
    } else if (item.day) o = occurrenceOn(item, item.day);
    const e = o && entryOf(item, o, user, zone, done);
    out.push({
      id: item.id,
      key: o?.key ?? '',
      title: item.title,
      body: item.body.slice(0, 300),
      day: e?.day ?? null,
      time: e?.time ?? null,
      due: o ? (item.at ? o.start : o.end) : null,
      done,
      doneAt: item.done_at ? iso(item.done_at) : null,
      rrule: item.rrule,
      remind: item.remind.length > 0,
      color: item.color,
      pinned: item.pinned,
      shared: item.shared,
      mine: item.owner === user,
      ...(item.owner === user ? {} : { by: item.owner_name }),
    });
  }
  return out;
}

export async function notes(sdk: Sdk, user: string): Promise<Note[]> {
  const { rows } = await sdk.db.query<Item>(
    `SELECT ${COLUMNS} FROM items WHERE ${VISIBLE} AND kind = 'note'
     ORDER BY pinned DESC, updated_at DESC LIMIT 500`,
    [user],
  );
  return rows.map((n) => ({
    id: n.id,
    title: n.title,
    body: n.body.slice(0, 1500),
    color: n.color,
    pinned: n.pinned,
    shared: n.shared,
    mine: n.owner === user,
    ...(n.owner === user ? {} : { by: n.owner_name }),
    updatedAt: iso(n.updated_at),
  }));
}

/** One item this person may see. */
export async function find(sdk: Sdk, user: string, id: string): Promise<Item> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new PlannerError('That no longer exists.');
  const { rows } = await sdk.db.query<Item>(
    `SELECT ${COLUMNS} FROM items WHERE ${VISIBLE} AND id = $2`,
    [user, id],
  );
  if (!rows[0]) throw new PlannerError('That no longer exists.');
  return rows[0];
}

async function own(sdk: Sdk, user: string, id: string): Promise<Item> {
  const item = await find(sdk, user, id);
  if (item.owner !== user)
    throw new PlannerError(`Only ${item.owner_name || 'its owner'} can change this.`);
  return item;
}

export async function search(sdk: Sdk, user: string, query: string): Promise<Item[]> {
  const like = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const { rows } = await sdk.db.query<Item>(
    `SELECT ${COLUMNS} FROM items WHERE ${VISIBLE} AND (title ILIKE $2 OR body ILIKE $2)
     ORDER BY done_at IS NOT NULL, updated_at DESC LIMIT 8`,
    [user, like],
  );
  return rows;
}

// ---- reminders -----------------------------------------------------------------------------

export interface Fire {
  at: number;
  key: string;
}

/** The first reminder after an instant. */
export function nextFire(
  item: Item,
  after: number,
  morning: string,
  ticked: ReadonlySet<string> = new Set(),
): Fire | null {
  if (!item.remind.length || !item.day || item.done_at || item.deleted_at) return null;
  const lead = Math.max(...item.remind) * 60_000;
  let best: Fire | null = null;
  let looked = 0;
  // A day early: "9:00 on the day" and zones both shift things by less than that.
  for (const o of occurrencesFrom(item, addDays(wallOf(after, item.tz).day, -1))) {
    const base = item.at ? o.start : instantOf(o.day, morning, item.tz);
    if (best && base - lead >= best.at) break;
    if (!ticked.has(`${item.id}|${o.key}`)) {
      for (const m of item.remind) {
        const at = base - m * 60_000;
        if (at > after && (!best || at < best.at)) best = { at, key: o.key };
      }
    }
    if (++looked > 3000) break;
  }
  return best;
}

/** Work out an item's next reminder after it changed. One due this very minute still counts. */
export async function plan(sdk: Sdk, id: string, now = Date.now()): Promise<void> {
  const { rows } = await sdk.db.query<Item>(`SELECT ${COLUMNS} FROM items WHERE id = $1`, [id]);
  const item = rows[0];
  if (!item) return;
  const ticked = item.rrule ? await doneKeys(sdk, [id], '') : new Set<string>();
  const next = nextFire(item, now - 60_000, (await prefsOf(sdk, item.owner)).morning, ticked);
  await sdk.db.query('UPDATE items SET next_at = $2, next_for = $3 WHERE id = $1', [
    id,
    next ? new Date(next.at).toISOString() : null,
    next?.key ?? null,
  ]);
}

// ---- writing -------------------------------------------------------------------------------

export interface Draft {
  kind: Kind;
  title: string;
  body: string;
  day: string | null;
  time: string | null;
  minutes: number;
  days: number;
  rrule: string | null;
  remind: number[];
  color: string | null;
  pinned: boolean;
  shared: boolean;
}

/** What a form or another program sent, checked. */
export function draftOf(p: Record<string, Json>): Draft {
  const text = (v: Json | undefined, max: number) =>
    typeof v === 'string' ? v.trim().slice(0, max) : '';
  const kind: Kind = p.kind === 'event' || p.kind === 'note' ? p.kind : 'task';
  let title = text(p.title, LIMITS.title);
  const body = text(p.body, LIMITS.body);
  // A note needs no title of its own.
  if (!title && !(kind === 'note' && body)) throw new PlannerError('Give it a name.');
  title = title.replace(/\s+/g, ' ');
  const day = kind === 'note' || !p.day ? null : p.day;
  if (day !== null && !isDay(day)) throw new PlannerError("That day doesn't exist.");
  if (kind === 'event' && !day) throw new PlannerError('An event needs a day.');
  const time = day && p.time ? p.time : null;
  if (time !== null && !isTime(time)) throw new PlannerError("That time doesn't exist.");
  const whole = (v: Json | undefined, min: number, max: number, or: number) =>
    typeof v === 'number' && Number.isInteger(v) ? Math.min(max, Math.max(min, v)) : or;
  const rrule = day && typeof p.rrule === 'string' && p.rrule ? p.rrule : null;
  if (rrule && !parseRule(rrule)) throw new PlannerError("Colony can't repeat it that way.");
  const remind = day && Array.isArray(p.remind) ? p.remind : [];
  return {
    kind,
    title,
    body,
    day,
    time,
    minutes: time && kind === 'event' ? whole(p.minutes, 0, 20 * 1440, 60) : 0,
    days: !time && kind === 'event' ? whole(p.days, 1, 366, 1) : 1,
    rrule,
    remind: [
      ...new Set(
        remind.filter(
          (m): m is number => typeof m === 'number' && Number.isInteger(m) && m >= 0 && m <= 40_320,
        ),
      ),
    ]
      .sort((a, b) => a - b)
      .slice(0, 5),
    color: typeof p.color === 'string' && COLORS.includes(p.color) ? p.color : null,
    pinned: p.pinned === true,
    shared: p.shared === true,
  };
}

export interface Person {
  id: string;
  name: string;
}

export async function create(
  sdk: Sdk,
  user: Person,
  d: Draft,
  extra: { tz?: string; parent?: string } = {},
): Promise<string> {
  const tz = extra.tz && isZone(extra.tz) ? extra.tz : zoneOf(sdk);
  const { rows } = await sdk.db.query<{ id: string }>(
    `INSERT INTO items (owner, owner_name, kind, title, body, day, at, tz, minutes, days, rrule,
       remind, color, pinned, shared, parent)
     SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::int[], $13, $14, $15, $16::uuid
     WHERE (SELECT count(*) FROM items WHERE owner = $1) < $17
     RETURNING id`,
    [
      user.id,
      user.name,
      d.kind,
      d.title,
      d.body,
      d.day,
      d.time,
      tz,
      d.minutes,
      d.days,
      d.rrule,
      d.remind,
      d.color,
      d.pinned,
      d.shared,
      extra.parent ?? null,
      LIMITS.itemsPerPerson,
    ],
  );
  if (!rows[0])
    throw new PlannerError(`Colony keeps at most ${LIMITS.itemsPerPerson} items for each person.`);
  await plan(sdk, rows[0].id);
  return rows[0].id;
}

/** Change an item. With `only`, one occurrence of a repeating one becomes an item of its own. */
export async function update(
  sdk: Sdk,
  user: Person,
  id: string,
  d: Draft,
  only?: string,
): Promise<string> {
  const item = await own(sdk, user.id, id);
  if (only && item.rrule) {
    await skip(sdk, item, only);
    return create(sdk, user, { ...d, rrule: null }, { tz: item.tz });
  }
  // A new time or rhythm makes the old exceptions meaningless.
  const moved = item.day !== d.day || item.at !== d.time || item.rrule !== d.rrule;
  await sdk.db.query(
    `UPDATE items SET owner_name = $2, kind = $3, title = $4, body = $5, day = $6, at = $7,
       minutes = $8, days = $9, rrule = $10, remind = $11::int[], color = $12, pinned = $13,
       shared = $14, skips = CASE WHEN $15 THEN '{}' ELSE skips END,
       moved = CASE WHEN $15 THEN '{}' ELSE moved END,
       rev = rev + 1, updated_at = now()
     WHERE id = $1`,
    [
      id,
      user.name,
      d.kind,
      d.title,
      d.body,
      d.day,
      d.time,
      d.minutes,
      d.days,
      d.rrule,
      d.remind,
      d.color,
      d.pinned,
      d.shared,
      moved,
    ],
  );
  // Reminders of a time that no longer applies.
  if (moved) await sdk.db.query('DELETE FROM alerts WHERE item_id = $1', [id]);
  await plan(sdk, id);
  return id;
}

function realOccurrence(item: Item, key: string): Occurrence {
  const day = key.slice(0, 10);
  if (isDay(day))
    for (const o of occurrencesFrom(item, day)) {
      if (o.key === key) return o;
      break;
    }
  throw new PlannerError("It isn't on that day any more.");
}

async function skip(sdk: Sdk, item: Item, key: string): Promise<void> {
  realOccurrence(item, key);
  await sdk.db.query(
    `UPDATE items SET skips = array_append(skips, $2), rev = rev + 1, updated_at = now() WHERE id = $1`,
    [item.id, key],
  );
  await sdk.db.query('DELETE FROM alerts WHERE item_id = $1 AND occurrence = $2', [item.id, key]);
  await plan(sdk, item.id);
}

/** Delete it, or with `only` leave out one occurrence. */
export async function remove(sdk: Sdk, user: string, id: string, only?: string): Promise<void> {
  const item = await own(sdk, user, id);
  if (only && item.rrule) return skip(sdk, item, only);
  // What Google has goes there first; the sync then drops the row.
  if (item.google_id) {
    await sdk.db.query(
      `UPDATE items SET deleted_at = now(), next_at = NULL, rev = rev + 1, updated_at = now()
       WHERE id = $1 OR parent = $1`,
      [id],
    );
    await sdk.db.query('DELETE FROM alerts WHERE item_id = $1', [id]);
  } else await sdk.db.query('DELETE FROM items WHERE id = $1', [id]);
}

/** Tick a to-do off, or not. Whoever sees a shared one may. */
export async function setDone(
  sdk: Sdk,
  user: string,
  id: string,
  key: string,
  done: boolean,
): Promise<void> {
  const item = await find(sdk, user, id);
  if (item.kind !== 'task') throw new PlannerError('Only to-dos can be ticked off.');
  if (item.rrule) {
    realOccurrence(item, key);
    await sdk.db.query(
      done
        ? 'INSERT INTO done (item_id, occurrence) VALUES ($1, $2) ON CONFLICT DO NOTHING'
        : 'DELETE FROM done WHERE item_id = $1 AND occurrence = $2',
      [id, key],
    );
  } else {
    await sdk.db.query(
      `UPDATE items SET done_at = CASE WHEN $2 THEN coalesce(done_at, now()) END, rev = rev + 1,
         updated_at = now() WHERE id = $1`,
      [id, done],
    );
  }
  if (done)
    await sdk.db.query(
      `WITH gone AS (DELETE FROM alerts WHERE item_id = $1 AND sent_at IS NULL AND ($2 OR occurrence = $3))
       UPDATE alerts SET seen_at = now() WHERE item_id = $1 AND seen_at IS NULL
         AND sent_at IS NOT NULL AND ($2 OR occurrence = $3)`,
      [id, !item.rrule, key],
    );
  await plan(sdk, id);
}
