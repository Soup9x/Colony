import type { Json, Sdk } from '@colony/sdk';
import { Google, GoogleError } from './google.ts';
import { parseRule } from './repeat.ts';
import {
  COLUMNS,
  iso,
  LIMITS,
  plan,
  PlannerError,
  sortEntries,
  zoneOf,
  type Entry,
  type Item,
} from './store.ts';
import {
  addDays,
  dayNumber,
  instantOf,
  isDay,
  isZone,
  occurrenceKey,
  timeOf,
  wallOf,
  minutesOf,
} from './time.ts';

/**
 * Keeping Colony's own items and the "Colony" calendar at Google the same, and reading the
 * person's other calendars to show them.
 *
 * Colony's database is the original for its own items. Every change raises an item's `rev`;
 * what Google has is `pushed_rev`. Once a minute, and right after a change here, Colony first
 * takes in what changed at Google (with a sync token, so usually nothing) and then sends its
 * own changes. If both sides changed one item, the later change wins.
 *
 * Other calendars are never stored: what's on them is asked for when someone looks, and kept
 * in memory for a minute.
 */

export interface Account {
  owner: string;
  email: string;
  calendar_id: string;
  shown: string[];
  sync_token: string | null;
  popups: boolean;
  expired: boolean;
  problem: string | null;
  synced_at: string | Date | null;
  connected_at: string | Date;
}

export interface GCalendar {
  id: string;
  name: string;
  color: string;
  primary: boolean;
}

interface GTime {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}
interface GEvent {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  hangoutLink?: string;
  updated?: string;
  colorId?: string;
  start?: GTime;
  end?: GTime;
  recurrence?: string[];
  recurringEventId?: string;
  originalStartTime?: GTime;
  eventType?: string;
  attendees?: { self?: boolean; responseStatus?: string }[];
  reminders?: { useDefault?: boolean; overrides?: { minutes?: number }[] };
  extendedProperties?: { private?: Record<string, string> };
}

export const TIMING = {
  /** Between two changes sent: Colony lets a module make five requests a second. */
  gapMs: 250,
  /** After a change, so that a few in a row go out together. */
  settleMs: 1_500,
  viewMs: 60_000,
  calendarsMs: 10 * 60_000,
};
const PER_RUN = 40;
const DESCRIPTION = 'To-dos, reminders and events from Colony.';
/** Google's event colors closest to Colony's. */
const COLOR_IDS: Record<string, string> = {
  red: '11',
  orange: '6',
  yellow: '5',
  green: '10',
  blue: '7',
  indigo: '9',
  purple: '3',
  pink: '4',
};
const COLOR_OF: Record<string, string> = {
  ...Object.fromEntries(Object.entries(COLOR_IDS).map(([k, v]) => [v, k])),
  1: 'indigo',
  2: 'green',
};
const GRAPHITE = '8';
const TICK = '✓ ';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const enc = encodeURIComponent;

/** Google's descriptions can hold HTML; Colony shows and edits plain text. */
export function plain(html: string): string {
  if (!/<[a-z/][^>]*>|&(?:amp|lt|gt|quot|nbsp|#39);/i.test(html)) return html;
  return html
    .replace(/<br\s*\/?>|<\/(?:p|div|li)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .trim();
}

const stamp = (key: string) => key.replace(/[-:]/g, '');

/** An item as Google keeps it. `patch` also says what must go. */
export function eventOf(item: Item, popups: boolean, patch: boolean): Record<string, Json> {
  const day = item.day!;
  const none: Record<string, Json> = patch ? { date: null, dateTime: null } : {};
  const at = (d: string, time: string) => ({
    ...none,
    dateTime: `${d}T${time}:00`,
    timeZone: item.tz,
  });
  let start: Json;
  let end: Json;
  if (item.at) {
    // A to-do has no length; Google needs one to show it.
    const length = item.kind === 'event' ? item.minutes : 30;
    const total = minutesOf(item.at) + length;
    start = at(day, item.at);
    end = at(addDays(day, Math.floor(total / 1440)), timeOf(total % 1440));
  } else {
    start = { ...none, date: day };
    end = { ...none, date: addDays(day, item.days) };
  }
  const rule = item.rrule ? parseRule(item.rrule) : null;
  const recurrence = rule
    ? [
        `RRULE:${item.rrule!.replace(/^RRULE:/i, '')}`,
        ...item.skips.map((k) =>
          k.includes('T')
            ? `EXDATE;TZID=${item.tz}:${stamp(k)}00`
            : `EXDATE;VALUE=DATE:${stamp(k)}`,
        ),
      ]
    : null;
  const done = !!item.done_at;
  // Google counts from midnight for whole days, and only backwards: "9:00 that day" can't be said.
  const overrides = popups && !done && item.at ? item.remind : [];
  const color = done ? GRAPHITE : item.color ? COLOR_IDS[item.color]! : null;
  return {
    summary: `${done ? TICK : ''}${item.title}`,
    description: item.body,
    start,
    end,
    ...(recurrence
      ? { recurrence }
      : patch && !item.rrule && !item.parent
        ? { recurrence: null }
        : {}),
    ...(color ? { colorId: color } : patch ? { colorId: null } : {}),
    transparency: item.kind === 'event' ? 'opaque' : 'transparent',
    reminders: {
      useDefault: false,
      overrides: overrides.map((minutes) => ({ method: 'popup', minutes })),
    },
    extendedProperties: { private: { colony: item.kind } },
    ...(patch ? {} : { status: 'confirmed' }),
  };
}

export interface FromGoogle {
  title: string;
  body: string;
  kind: 'task' | 'event';
  day: string;
  at: string | null;
  tz: string;
  minutes: number;
  days: number;
  rrule: string | null;
  skips: string[];
  color: string | null | undefined;
  remind: number[];
}

/** A Google event as an item. */
export function itemOf(e: GEvent, zone: string): FromGoogle | null {
  if (!e.start || !e.end) return null;
  const tz = isZone(e.start.timeZone) ? e.start.timeZone : zone;
  let day: string;
  let at: string | null = null;
  let minutes = 0;
  let days = 1;
  if (e.start.dateTime) {
    const from = Date.parse(e.start.dateTime);
    const to = Date.parse(e.end.dateTime ?? '');
    if (!Number.isFinite(from)) return null;
    ({ day, time: at } = wallOf(from, tz));
    minutes = Number.isFinite(to) ? Math.max(0, Math.round((to - from) / 60_000)) : 0;
  } else {
    if (!isDay(e.start.date)) return null;
    day = e.start.date;
    if (isDay(e.end.date)) days = Math.max(1, dayNumber(e.end.date) - dayNumber(day));
  }
  const lines = e.recurrence ?? [];
  const rules = lines.filter((l) => /^RRULE:/i.test(l));
  // More than one rule, or added days: not something Colony repeats by itself.
  const rrule =
    lines.length === 0
      ? null
      : rules.length === 1 && !lines.some((l) => /^(RDATE|EXRULE)/i.test(l))
        ? rules[0]!.slice(6)
        : rules.join(' ') || lines.join(' ');
  const skips = lines
    .filter((l) => /^EXDATE/i.test(l))
    .flatMap((l) => {
      const zoned = /TZID=([^:;]+)/i.exec(l)?.[1];
      return l
        .slice(l.indexOf(':') + 1)
        .split(',')
        .map((v) => keyOf(v, zoned ?? tz, tz, at));
    })
    .filter((k): k is string => k !== null);
  const kind = e.extendedProperties?.private?.colony === 'task' ? 'task' : 'event';
  const summary = (e.summary ?? '').startsWith(TICK) ? e.summary!.slice(TICK.length) : e.summary;
  return {
    title: (summary ?? '').trim().slice(0, LIMITS.title) || '(No title)',
    body: plain(e.description ?? '').slice(0, LIMITS.body),
    kind,
    day,
    at,
    tz,
    minutes: kind === 'task' ? 0 : minutes,
    days,
    rrule,
    skips,
    // The gray of something done isn't the item's own color.
    color: e.colorId === GRAPHITE ? undefined : (COLOR_OF[e.colorId ?? ''] ?? null),
    remind: (e.reminders?.overrides ?? [])
      .map((o) => o.minutes)
      .filter((m): m is number => Number.isInteger(m))
      .slice(0, 5),
  };
}

/** `20261225T140000Z` → which occurrence that is on the item's own clock. */
function keyOf(v: string, from: string, tz: string, at: string | null): string | null {
  const m = /^(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d)\d\d(Z)?)?$/.exec(v.trim());
  if (!m) return null;
  const day = `${m[1]}-${m[2]}-${m[3]}`;
  if (!isDay(day)) return null;
  if (!m[4]) return occurrenceKey(day, at);
  const time = `${m[4]}:${m[5]}`;
  const wall = wallOf(m[6] ? Date.parse(`${day}T${time}:00Z`) : instantOf(day, time, from), tz);
  return occurrenceKey(wall.day, wall.time);
}

export class Sync {
  readonly google: Google;
  readonly #changed: () => void;
  readonly #running = new Map<string, Promise<void>>();
  readonly #soon = new Map<string, NodeJS.Timeout>();
  readonly #views = new Map<string, { at: number; entries: Entry[] }>();
  readonly #calendars = new Map<string, { at: number; list: GCalendar[] }>();

  /** `changed` is told when items changed at Google. */
  constructor(changed: () => void) {
    this.#changed = changed;
    this.google = new Google((sdk, user) => this.#expired(sdk, user));
  }

  stop() {
    for (const t of this.#soon.values()) clearTimeout(t);
    this.#soon.clear();
  }

  async account(sdk: Sdk, user: string): Promise<Account | null> {
    const r = await sdk.db.query<Account>('SELECT * FROM accounts WHERE owner = $1', [user]);
    return r.rows[0] ?? null;
  }

  async #expired(sdk: Sdk, user: string) {
    await sdk.db.query('UPDATE accounts SET expired = true WHERE owner = $1', [user]);
    this.#changed();
    await sdk.notify({
      title: 'Sign in to Google Calendar again',
      body: 'Google ended the sign-in Colony had. If that happens every week, your Google app is still set to "Testing". Open Calendar → Settings to renew it.',
      severity: 'info',
      userId: user,
      link: '/m/planner/calendar',
      dedupKey: 'google-expired',
    });
  }

  // ---- connecting ----------------------------------------------------------------------------

  async finish(sdk: Sdk, user: string, code: string, state: string): Promise<string> {
    await this.google.finish(sdk, user, code, state);
    this.#drop(user);
    const list = await this.#list(sdk, user);
    const primary = list.find((c) => c.primary);
    const email = primary?.id ?? 'Google';
    const had = await this.account(sdk, user);
    // The same person again: go on with the same calendar if Colony may still write to it.
    let calendar = had && had.email === email ? had.calendar_id : null;
    if (calendar) {
      try {
        await this.google.call(sdk, user, 'PATCH', `/calendars/${enc(calendar)}`, {
          body: { description: DESCRIPTION },
        });
      } catch (err) {
        if (!(err instanceof GoogleError) || ![403, 404, 410].includes(err.status)) throw err;
        calendar = null;
      }
    }
    const fresh = !calendar;
    if (!calendar) {
      const made = await this.google.call(sdk, user, 'POST', '/calendars', {
        body: { summary: 'Colony', description: DESCRIPTION, timeZone: zoneOf(sdk) },
      });
      if (typeof made.id !== 'string') throw new GoogleError("Google didn't make the calendar.");
      calendar = made.id;
    }
    if (fresh) {
      // Everything goes into the new calendar.
      await sdk.db.query('DELETE FROM items WHERE owner = $1 AND deleted_at IS NOT NULL', [user]);
      await sdk.db.query(
        'UPDATE items SET google_id = NULL, pushed_rev = 0 WHERE owner = $1 AND google_id IS NOT NULL',
        [user],
      );
    }
    const shown = had && !fresh ? had.shown : primary ? [primary.id] : [];
    await sdk.db.query(
      `INSERT INTO accounts (owner, email, calendar_id, shown) VALUES ($1, $2, $3, $4)
       ON CONFLICT (owner) DO UPDATE SET email = $2, calendar_id = $3, shown = $4,
         sync_token = CASE WHEN $5 THEN NULL ELSE accounts.sync_token END,
         expired = false, problem = NULL, connected_at = now()`,
      [user, email, calendar, shown, fresh],
    );
    this.#drop(user);
    this.soon(sdk, user);
    return email;
  }

  async disconnect(sdk: Sdk, user: string): Promise<void> {
    // The account stays known, so that connecting again goes on with the same calendar.
    await this.google.forget(sdk, user);
    await sdk.db.query('DELETE FROM items WHERE owner = $1 AND deleted_at IS NOT NULL', [user]);
    await sdk.db.query(
      'UPDATE accounts SET expired = true, problem = $2, synced_at = NULL WHERE owner = $1',
      [user, 'disconnected'],
    );
    this.#drop(user);
  }

  #drop(user: string) {
    this.#calendars.delete(user);
    for (const k of this.#views.keys()) if (k.startsWith(`${user}|`)) this.#views.delete(k);
  }

  async #list(sdk: Sdk, user: string): Promise<GCalendar[]> {
    const had = this.#calendars.get(user);
    if (had && Date.now() - had.at < TIMING.calendarsMs) return had.list;
    const r = await this.google.call(sdk, user, 'GET', '/users/me/calendarList', {
      query: { maxResults: '250' },
    });
    const list = ((r.items ?? []) as Record<string, unknown>[])
      .filter((c) => typeof c.id === 'string')
      .map((c) => ({
        id: String(c.id),
        name: String(c.summaryOverride ?? c.summary ?? c.id),
        color: /^#[0-9a-f]{6}$/i.test(String(c.backgroundColor)) ? String(c.backgroundColor) : '',
        primary: c.primary === true,
      }))
      .sort((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
    this.#calendars.set(user, { at: Date.now(), list });
    return list;
  }

  /** The person's calendars to choose from: all but Colony's own. */
  async calendars(sdk: Sdk, a: Account): Promise<GCalendar[]> {
    return (await this.#list(sdk, a.owner)).filter((c) => c.id !== a.calendar_id);
  }

  async choose(sdk: Sdk, user: string, shown: string[], popups: boolean): Promise<void> {
    const a = await this.account(sdk, user);
    if (!a) throw new PlannerError('Connect Google Calendar first.');
    await sdk.db.query('UPDATE accounts SET shown = $2, popups = $3 WHERE owner = $1', [
      user,
      [...new Set(shown)].slice(0, 30),
      popups,
    ]);
    if (a.popups !== popups) {
      await sdk.db.query(
        `UPDATE items SET rev = rev + 1 WHERE owner = $1 AND google_id IS NOT NULL AND remind <> '{}'
           AND at IS NOT NULL AND done_at IS NULL AND deleted_at IS NULL`,
        [user],
      );
      this.soon(sdk, user);
    }
    this.#drop(user);
  }

  // ---- other calendars -----------------------------------------------------------------------

  /** What's on the person's other calendars on these days, and what went wrong. */
  async others(
    sdk: Sdk,
    user: string,
    from: string,
    to: string,
  ): Promise<{ entries: Entry[]; problem: string | null }> {
    const a = await this.account(sdk, user);
    if (!a || a.expired || !a.shown.length) return { entries: [], problem: null };
    let problem: string | null = null;
    let list: GCalendar[] = [];
    try {
      list = await this.calendars(sdk, a);
    } catch (err) {
      problem = (err as Error).message;
    }
    const parts = await Promise.all(
      a.shown
        .map((id) => list.find((c) => c.id === id))
        .filter((c): c is GCalendar => !!c)
        .map(async (c) => {
          const k = `${user}|${c.id}|${from}|${to}`;
          const had = this.#views.get(k);
          if (had && Date.now() - had.at < TIMING.viewMs) return had.entries;
          try {
            const got = await this.#read(sdk, user, c, from, to);
            if (this.#views.size > 300) this.#views.clear();
            this.#views.set(k, { at: Date.now(), entries: got });
            return got;
          } catch (err) {
            problem = (err as Error).message;
            return had?.entries ?? [];
          }
        }),
    );
    return { entries: sortEntries(parts.flat()), problem };
  }

  async #read(sdk: Sdk, user: string, c: GCalendar, from: string, to: string): Promise<Entry[]> {
    const zone = zoneOf(sdk);
    const out: Entry[] = [];
    let page = '';
    for (let n = 0; n < 4; n++) {
      const r = await this.google.call(sdk, user, 'GET', `/calendars/${enc(c.id)}/events`, {
        query: {
          singleEvents: 'true',
          orderBy: 'startTime',
          maxResults: '1000',
          timeZone: zone,
          timeMin: new Date(instantOf(from, '00:00', zone)).toISOString(),
          timeMax: new Date(instantOf(addDays(to, 1), '00:00', zone)).toISOString(),
          fields:
            'nextPageToken,items(id,status,summary,location,htmlLink,start,end,eventType,attendees(self,responseStatus),recurringEventId,colorId)',
          ...(page ? { pageToken: page } : {}),
        },
      });
      for (const e of (r.items ?? []) as GEvent[]) {
        const entry = otherOf(e, c, zone);
        if (entry) out.push(entry);
      }
      if (typeof r.nextPageToken !== 'string') break;
      page = r.nextPageToken;
    }
    return out;
  }

  // ---- Colony's own calendar -----------------------------------------------------------------

  /** Sync in a moment: something changed here. */
  soon(sdk: Sdk, user: string): void {
    clearTimeout(this.#soon.get(user));
    this.#soon.set(
      user,
      setTimeout(() => {
        this.#soon.delete(user);
        void this.run(sdk, user);
      }, TIMING.settleMs),
    );
  }

  async all(sdk: Sdk): Promise<void> {
    const r = await sdk.db.query<{ owner: string }>(
      'SELECT owner FROM accounts WHERE NOT expired ORDER BY synced_at NULLS FIRST LIMIT 100',
    );
    for (const { owner } of r.rows) await this.run(sdk, owner);
  }

  /** One round for one person. A call while one runs gets a round of its own after it. */
  run(sdk: Sdk, user: string): Promise<void> {
    const next = (this.#running.get(user) ?? Promise.resolve()).then(() => this.#round(sdk, user));
    this.#running.set(user, next);
    void next.finally(() => {
      if (this.#running.get(user) === next) this.#running.delete(user);
    });
    return next;
  }

  async #round(sdk: Sdk, user: string): Promise<void> {
    const a = await this.account(sdk, user);
    if (!a || a.expired) return;
    let problem: string | null = null;
    try {
      if (await this.#pull(sdk, a)) this.#changed();
      await this.#push(sdk, a);
    } catch (err) {
      const e = err as GoogleError;
      if (e.reason === 'SIGN_IN') return;
      problem =
        e.status === 404
          ? 'The "Colony" calendar is gone from your Google account. Connect again to make a new one.'
          : e.message;
      if (!(err instanceof GoogleError)) sdk.log.warn('Google sync failed', { error: e.message });
    }
    await sdk.db.query(
      `UPDATE accounts SET problem = $2, synced_at = CASE WHEN $2::text IS NULL THEN now() ELSE synced_at END
       WHERE owner = $1 AND calendar_id = $3 AND NOT expired`,
      [user, problem, a.calendar_id],
    );
    if (problem !== a.problem) this.#changed();
  }

  async #pull(sdk: Sdk, a: Account): Promise<boolean> {
    const path = `/calendars/${enc(a.calendar_id)}/events`;
    const events: GEvent[] = [];
    let token = a.sync_token;
    let page = '';
    let next: string | null = null;
    for (let n = 0; n < 100; n++) {
      let r: Record<string, unknown>;
      try {
        r = await this.google.call(sdk, a.owner, 'GET', path, {
          query: {
            maxResults: '250',
            showDeleted: 'true',
            ...(token ? { syncToken: token } : {}),
            ...(page ? { pageToken: page } : {}),
          },
        });
      } catch (err) {
        if (!(err instanceof GoogleError) || err.status !== 410 || !token) throw err;
        // The token is too old: read everything once.
        token = null;
        page = '';
        events.length = 0;
        continue;
      }
      events.push(...((r.items ?? []) as GEvent[]));
      if (typeof r.nextPageToken === 'string') {
        page = r.nextPageToken;
        await sleep(TIMING.gapMs);
        continue;
      }
      if (typeof r.nextSyncToken === 'string') next = r.nextSyncToken;
      break;
    }
    let changed = false;
    // A series before the days that differ from it.
    for (const e of events.filter((x) => !x.recurringEventId))
      changed = (await this.#take(sdk, a, e, null)) || changed;
    for (const e of events.filter((x) => x.recurringEventId))
      changed = (await this.#takeException(sdk, a, e)) || changed;
    if (next && next !== a.sync_token)
      await sdk.db.query('UPDATE accounts SET sync_token = $2 WHERE owner = $1', [a.owner, next]);
    return changed;
  }

  async #byGoogle(sdk: Sdk, owner: string, id: string): Promise<Item | null> {
    const r = await sdk.db.query<Item>(
      `SELECT ${COLUMNS} FROM items WHERE owner = $1 AND google_id = $2`,
      [owner, id],
    );
    return r.rows[0] ?? null;
  }

  async #take(sdk: Sdk, a: Account, e: GEvent, parent: Item | null): Promise<boolean> {
    const item = await this.#byGoogle(sdk, a.owner, e.id);
    const dirty = item ? item.rev !== item.pushed_rev : false;
    // Changed on both sides: the later one counts. A deletion here always stands.
    if (item?.deleted_at || (item && e.updated && e.updated === item.google_updated)) return false;
    if (dirty && !(e.updated && Date.parse(e.updated) > Date.parse(iso(item!.updated_at))))
      return false;
    if (e.status === 'cancelled') {
      if (!item) return false;
      await sdk.db.query('DELETE FROM items WHERE id = $1', [item.id]);
      return true;
    }
    const v = itemOf(e, zoneOf(sdk));
    if (!v) return false;
    if (!item) {
      const { rows } = await sdk.db.query<{ id: string }>(
        `INSERT INTO items (owner, owner_name, kind, title, body, day, at, tz, minutes, days, rrule,
           skips, remind, color, google_id, parent, rev, pushed_rev)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::int[], $14, $15, $16, 1, 1)
         ON CONFLICT DO NOTHING RETURNING id`,
        [
          a.owner,
          parent?.owner_name ?? '',
          v.kind,
          v.title,
          v.body,
          v.day,
          v.at,
          v.tz,
          v.minutes,
          v.days,
          v.rrule,
          v.skips,
          // What was made at Google is Google's to remind of, unless it says when.
          parent ? parent.remind : v.remind,
          v.color ?? null,
          e.id,
          parent?.id ?? null,
        ],
      );
      if (rows[0]) await plan(sdk, rows[0].id);
      return !!rows[0];
    }
    const color = v.color === undefined ? item.color : v.color;
    const skips = v.rrule ? v.skips : [];
    const same =
      item.title === v.title &&
      item.body === v.body &&
      item.day === v.day &&
      item.at === v.at &&
      item.tz === v.tz &&
      (item.kind !== 'event' || item.minutes === v.minutes) &&
      (item.at !== null || item.days === v.days) &&
      item.rrule === v.rrule &&
      item.color === color &&
      skips.every((k) => item.skips.includes(k));
    if (same && !dirty) return false;
    const other = item.day !== v.day || item.at !== v.at || item.rrule !== v.rrule;
    await sdk.db.query(
      `UPDATE items SET title = $2, body = $3, day = $4, at = $5, tz = $6, minutes = $7, days = $8,
         rrule = $9, skips = $10, moved = CASE WHEN $11 THEN '{}' ELSE moved END, color = $12,
         pushed_rev = rev, updated_at = now() WHERE id = $1`,
      [
        item.id,
        v.title,
        v.body,
        v.day,
        v.at,
        v.tz,
        item.kind === 'event' ? v.minutes : 0,
        item.kind === 'event' ? v.days : 1,
        v.rrule,
        other ? skips : [...new Set([...item.skips, ...skips])],
        other,
        color,
      ],
    );
    if (other) await sdk.db.query('DELETE FROM alerts WHERE item_id = $1', [item.id]);
    await plan(sdk, item.id);
    return true;
  }

  /** One day of a series that was changed or deleted at Google. */
  async #takeException(sdk: Sdk, a: Account, e: GEvent): Promise<boolean> {
    const series = await this.#byGoogle(sdk, a.owner, e.recurringEventId!);
    if (!series || series.deleted_at || !series.rrule) return false;
    const o = e.originalStartTime;
    let key: string | null = null;
    if (o?.dateTime) {
      const w = wallOf(Date.parse(o.dateTime), series.tz);
      key = occurrenceKey(w.day, w.time);
    } else if (isDay(o?.date)) key = o.date;
    if (!key) return false;
    const gone = e.status === 'cancelled';
    const list = gone ? 'skips' : 'moved';
    let changed = false;
    if (!series[list].includes(key)) {
      await sdk.db.query(`UPDATE items SET ${list} = array_append(${list}, $2) WHERE id = $1`, [
        series.id,
        key,
      ]);
      await sdk.db.query(
        'DELETE FROM alerts WHERE item_id = $1 AND occurrence = $2 AND sent_at IS NULL',
        [series.id, key],
      );
      await plan(sdk, series.id);
      changed = true;
    }
    return (await this.#take(sdk, a, e, series)) || changed;
  }

  async #push(sdk: Sdk, a: Account): Promise<void> {
    const { rows } = await sdk.db.query<Item>(
      `SELECT ${COLUMNS} FROM items WHERE owner = $1 AND rev <> pushed_rev AND kind <> 'note'
         AND (day IS NOT NULL OR google_id IS NOT NULL)
       ORDER BY updated_at LIMIT ${PER_RUN + 1}`,
      [a.owner],
    );
    for (const [i, item] of rows.slice(0, PER_RUN).entries()) {
      if (i) await sleep(TIMING.gapMs);
      await this.#send(sdk, a, item);
    }
    if (rows.length > PER_RUN) this.soon(sdk, a.owner);
  }

  async #send(sdk: Sdk, a: Account, item: Item): Promise<void> {
    const path = `/calendars/${enc(a.calendar_id)}/events`;
    const call = (method: 'POST' | 'PATCH' | 'DELETE', id: string, body?: Json) =>
      this.google.call(sdk, a.owner, method, id ? `${path}/${enc(id)}` : path, {
        ...(body !== undefined ? { body } : {}),
      });
    const gone = (err: unknown) => err instanceof GoogleError && [404, 410].includes(err.status);
    if (item.deleted_at || !item.day) {
      if (item.google_id)
        await call('DELETE', item.google_id).catch((err: unknown) => {
          if (!gone(err)) throw err;
        });
      if (item.deleted_at) await sdk.db.query('DELETE FROM items WHERE id = $1', [item.id]);
      else
        await sdk.db.query(
          'UPDATE items SET google_id = NULL, pushed_rev = $2 WHERE id = $1 AND rev = $2',
          [item.id, item.rev],
        );
      return;
    }
    let id = item.google_id;
    let saved: Record<string, unknown> = {};
    if (id) {
      try {
        saved = await call('PATCH', id, eventOf(item, a.popups, true));
      } catch (err) {
        if (!gone(err)) throw err;
        id = null; // Deleted there, changed here since: it comes back.
      }
    }
    if (!id) {
      // An id of our own (Google takes hex digits), so that sending it twice can't make two.
      // The revision keeps it apart from one that was deleted before.
      id = `${item.id.replaceAll('-', '')}${item.google_id ? item.rev.toString(16).padStart(6, '0') : ''}`;
      await sdk.db.query('UPDATE items SET google_id = $2 WHERE id = $1', [item.id, id]);
      try {
        saved = await call('POST', '', { ...eventOf(item, a.popups, false), id });
      } catch (err) {
        if (!(err instanceof GoogleError) || err.status !== 409) throw err;
        saved = await call('PATCH', id, { ...eventOf(item, a.popups, true), status: 'confirmed' });
      }
    }
    // Not if it changed again meanwhile: then the next round sends that.
    await sdk.db.query('UPDATE items SET pushed_rev = $2, google_updated = $3 WHERE id = $1', [
      item.id,
      item.rev,
      typeof saved.updated === 'string' ? saved.updated : null,
    ]);
  }
}

function otherOf(e: GEvent, c: GCalendar, zone: string): Entry | null {
  if (e.status === 'cancelled' || !e.start || !e.end || e.eventType === 'workingLocation')
    return null;
  if (e.attendees?.some((x) => x.self && x.responseStatus === 'declined')) return null;
  const v = itemOf(e, zone);
  if (!v) return null;
  const base = {
    id: e.id,
    key: e.id,
    source: 'google' as const,
    kind: 'event' as const,
    title: v.title,
    done: false,
    repeats: !!e.recurringEventId,
    color: COLOR_OF[e.colorId ?? ''] ?? null,
    ...(c.color ? { tint: c.color } : {}),
    shared: false,
    mine: true,
    calendar: c.name,
    ...(e.location ? { where: e.location.slice(0, 200) } : {}),
    ...(e.htmlLink?.startsWith('https://') ? { href: e.htmlLink } : {}),
  };
  if (v.at) {
    const start = Date.parse(e.start.dateTime!);
    const end = start + v.minutes * 60_000;
    const from = wallOf(start, zone);
    return {
      ...base,
      day: from.day,
      time: from.time,
      endDay: wallOf(end > start ? end - 1 : end, zone).day,
      endTime: v.minutes ? wallOf(end, zone).time : null,
      start,
      end,
    };
  }
  return {
    ...base,
    day: v.day,
    time: null,
    endDay: addDays(v.day, v.days - 1),
    endTime: null,
    start: instantOf(v.day, '00:00', zone),
    end: instantOf(addDays(v.day, v.days), '00:00', zone),
  };
}
