import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createFakeCore, type FakeCore } from '@colony/sdk/testing';
import type { Actor, Json, Manifest, Notification } from '@colony/sdk';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import rawManifest from '../manifest.json' with { type: 'json' };
import mod, { type Day, type FullItem, type Home, type Range, type Settings } from './backend.ts';
import { SCOPES } from './google.ts';
import { StandIn } from './standin.ts';
import { TIMING } from './sync.ts';

/** Against a real Postgres (./dev db up): the SQL is half of this module. */
const URL_ = process.env.COLONY_TEST_DATABASE_URL;
if (process.env.COLONY_REQUIRE_DB_TESTS === '1' && !URL_)
  throw new Error('COLONY_REQUIRE_DB_TESTS=1 but COLONY_TEST_DATABASE_URL is not set');

const manifest = rawManifest as unknown as Manifest;
const SAM = { id: '11111111-1111-4111-8111-111111111111', name: 'sam', role: 'admin' as const };
const KIM = { id: '22222222-2222-4222-8222-222222222222', name: 'kim', role: 'viewer' as const };
const migration = readFileSync(new URL('../migrations/001_items.sql', import.meta.url), 'utf8');
// Wednesday 23 December 2026, 14:10 in New York.
const NOW = Date.parse('2026-12-23T19:10:00Z');
const MIN = 60_000;

describe.runIf(URL_)('planner', () => {
  const schema = `planner_test_${randomBytes(4).toString('hex')}`;
  let pool: pg.Pool;
  let core: FakeCore;
  let google: StandIn;
  let channels: Record<string, number>;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL_!, max: 4, options: `-c search_path=${schema}` });
    const c = await pool.connect();
    await c.query(`CREATE SCHEMA ${schema}`);
    await c.query(migration);
    c.release();
    TIMING.gapMs = 0;
    TIMING.settleMs = 1;
  });
  afterAll(async () => {
    await pool?.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool?.end();
  });

  const make = () =>
    createFakeCore(mod, {
      manifest,
      prefs: { timezone: 'America/New_York', timeFormat: '12h', dateFormat: 'MM/DD/YYYY' },
      now: () => Date.now(),
      http: (req) => google.handle(req),
      userChannels: channels,
      db: async (sql, params) => {
        // As over Colony's channel to a module: plain JSON.
        // The database's clock follows the test's.
        const now = `'${new Date().toISOString()}'::timestamptz`;
        const r = await pool.query(sql.replaceAll('now()', now), params);
        return { rows: JSON.parse(JSON.stringify(r.rows)) as unknown[], rowCount: r.rowCount ?? 0 };
      },
    });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
    await pool.query('TRUNCATE items, done, alerts, accounts CASCADE');
    google = new StandIn();
    google.scope = SCOPES.join(' ');
    channels = {};
    core = make();
    await core.start();
    core.as(SAM);
  });
  afterEach(async () => {
    await core.stop();
    vi.useRealTimers();
  });

  const at = (iso: string) => vi.setSystemTime(Date.parse(iso));
  const load = <T>(params: Record<string, string>) => core.page('planner', params) as Promise<T>;
  const home = () => load<Home>({ view: 'home' });
  const range = (from: string, to = from) => load<Range>({ view: 'range', from, to });
  const run = async (id: string, params: Record<string, Json>) => {
    const r = (await core.action(id, null, params)) as {
      ok: boolean;
      message?: string;
      data?: { id: string; url: string };
    };
    if (!r.ok) throw new Error(r.message);
    return r;
  };
  const save = async (p: Record<string, Json>) =>
    (await run('save', { kind: 'task', ...p })).data!.id;
  const tick = () => core.runSchedules('Reminders');
  const sent = () => core.notifications.splice(0) as Notification[];
  const titles = (r: Range) => r.entries.map((e) => `${e.day} ${e.time ?? '-'} ${e.title}`);

  describe('items', () => {
    it('adds a line of plain words, and says what it understood', async () => {
      const r = await run('add', { text: 'remind me to call the dentist tomorrow at 3pm' });
      expect(r.message).toBe('Call the dentist, tomorrow at 3:00 PM');
      const h = await home();
      expect(h.tasks).toMatchObject([
        { title: 'Call the dentist', day: '2026-12-24', time: '15:00', remind: true, done: false },
      ]);
      expect((await range('2026-12-20', '2026-12-26')).entries).toHaveLength(1);
      await run('add', { text: 'Wifi password is on the fridge', kind: 'note' });
      expect((await home()).notes).toMatchObject([{ body: 'Wifi password is on the fridge' }]);
    });

    it('keeps everything private until it is shared', async () => {
      const secret = await save({ title: 'Gift for Kim', day: '2026-12-24' });
      const shared = await save({ title: 'Buy milk', day: '2026-12-24', shared: true });
      await run('add', { text: 'note: secret note' });
      core.as(KIM);
      expect((await home()).tasks.map((t) => t.title)).toEqual(['Buy milk']);
      expect((await home()).notes).toEqual([]);
      expect(titles(await range('2026-12-24'))).toEqual(['2026-12-24 - Buy milk']);
      expect(await core.search('gift')).toEqual([]);
      expect(await core.search('milk')).toHaveLength(1);
      await expect(load({ view: 'item', id: secret })).rejects.toThrow(/no longer exists/);
      for (const [id, params] of [
        ['done', { id: secret, key: '2026-12-24' }],
        ['remove', { id: secret }],
        ['save', { id: secret, kind: 'task', title: 'x' }],
      ] as const)
        await expect(run(id, params)).rejects.toThrow(/no longer exists/);
      // A shared one can be ticked off by anyone, and changed only by its owner.
      expect((await home()).tasks[0]).toMatchObject({ mine: false, by: 'sam' });
      await run('done', { id: shared, key: '2026-12-24' });
      await expect(run('remove', { id: shared })).rejects.toThrow('Only sam can change this.');
      core.as(SAM);
      expect((await home()).tasks.find((t) => t.id === shared)?.done).toBe(true);
    });

    it('gives a widget by itself nothing but a counter', async () => {
      await save({ title: 'Private' });
      const before = (await core.widget('planner')) as { rev: string };
      expect(Object.keys(before)).toEqual(['rev']);
      await save({ title: 'Another' });
      expect(((await core.widget('planner')) as { rev: string }).rev).not.toBe(before.rev);
    });

    it('checks what it is sent', async () => {
      await expect(save({ title: ' ' })).rejects.toThrow('Give it a name.');
      await expect(save({ title: 'x', day: '2027-02-30' })).rejects.toThrow(/day/);
      await expect(save({ title: 'x', day: '2027-02-01', rrule: 'FREQ=HOURLY' })).rejects.toThrow();
      await expect(save({ kind: 'event', title: 'x' })).rejects.toThrow('An event needs a day.');
    });

    it('shows a repeating to-do at its current occurrence', async () => {
      const id = await save({ title: 'Bins', day: '2026-12-01', rrule: 'FREQ=WEEKLY' });
      // Tuesdays: the 22nd is the latest, the ones before it don't pile up.
      expect((await home()).tasks).toMatchObject([{ day: '2026-12-22', done: false }]);
      await run('done', { id, key: '2026-12-22' });
      expect((await home()).tasks).toMatchObject([{ day: '2026-12-29', done: false }]);
      const days = (await range('2026-12-20', '2026-12-31')).entries;
      expect(days.map((e) => [e.day, e.done])).toEqual([
        ['2026-12-22', true],
        ['2026-12-29', false],
      ]);
      await run('done', { id, key: '2026-12-22', done: false });
      expect((await home()).tasks).toMatchObject([{ day: '2026-12-22' }]);
      await expect(run('done', { id, key: '2026-12-23' })).rejects.toThrow(/that day/);
    });

    it('changes or deletes one day of a series', async () => {
      const id = await save({
        kind: 'event',
        title: 'Standup',
        day: '2026-12-21',
        time: '10:00',
        minutes: 15,
        rrule: 'FREQ=DAILY',
      });
      await run('save', {
        kind: 'event',
        id,
        only: '2026-12-24T10:00',
        title: 'Standup, later',
        day: '2026-12-24',
        time: '11:00',
        minutes: 15,
      });
      await run('remove', { id, only: '2026-12-25T10:00' });
      expect(titles(await range('2026-12-23', '2026-12-26'))).toEqual([
        '2026-12-23 10:00 Standup',
        '2026-12-24 11:00 Standup, later',
        '2026-12-26 10:00 Standup',
      ]);
      await run('remove', { id });
      expect((await range('2026-12-23', '2026-12-26')).entries).toHaveLength(1);
    });

    it('shows long events on every day they touch', async () => {
      await save({ kind: 'event', title: 'Trip', day: '2026-12-30', days: 5 });
      await save({ kind: 'event', title: 'Party', day: '2026-12-31', time: '21:00', minutes: 300 });
      expect((await range('2027-01-01')).entries).toMatchObject(
        [
          { title: 'Party', day: '2026-12-31', endDay: '2027-01-01', endTime: '02:00' },
          { title: 'Trip', day: '2026-12-30', endDay: '2027-01-03' },
        ].reverse(),
      );
    });
  });

  describe('reminders', () => {
    it('sends each once, to its owner', async () => {
      await save({
        title: 'Oven',
        day: '2026-12-23',
        time: '14:30',
        remind: [10, 0],
        body: '200 °C',
      });
      at('2026-12-23T19:19:59Z');
      await tick();
      expect(sent()).toEqual([]);
      at('2026-12-23T19:20:03Z');
      await tick();
      await tick();
      expect(sent()).toEqual([
        expect.objectContaining({
          title: 'Oven',
          body: 'Due today at 2:30 PM\n\n200 °C',
          userId: SAM.id,
          link: '/m/planner/calendar',
        }),
      ]);
      at('2026-12-23T19:30:01Z');
      await tick();
      expect(sent()).toHaveLength(1);
      at('2026-12-24T19:30:01Z');
      await tick();
      expect(sent()).toEqual([]);
    });

    it('neither loses nor repeats one over a restart', async () => {
      await save({ title: 'Once', day: '2026-12-23', time: '15:00', remind: [0] });
      await save({
        title: 'Every day',
        day: '2026-12-20',
        time: '08:00',
        remind: [0],
        rrule: 'FREQ=DAILY',
      });
      await core.stop();
      at('2026-12-27T14:00:00Z'); // Four days later, 9:00.
      core = make();
      await core.start({ installed: true });
      core.as(SAM);
      const out = sent();
      expect(out.map((n) => n.title).sort()).toEqual(['Every day', 'Once']);
      expect(out.find((n) => n.title === 'Once')!.body).toMatch(
        /^Was due on 12\/23\/2026 at 3:00 PM/,
      );
      expect(out.find((n) => n.title === 'Every day')!.body).toMatch(/^Was due today at 8:00 AM/);
      await core.stop();
      core = make();
      await core.start({ installed: true });
      expect(sent()).toEqual([]);
      at('2026-12-28T13:00:01Z');
      await tick();
      expect(sent()).toHaveLength(1);
    });

    it('tries again when Colony could not take it', async () => {
      for (let i = 0; i < 3; i++)
        await save({ title: `T${i}`, day: '2026-12-23', time: '15:00', remind: [0] });
      at('2026-12-23T20:00:01Z');
      let n = 0;
      const real = core.sdk.notify;
      core.sdk.notify = async (x) => {
        if (++n === 2) throw Object.assign(new Error('slow down'), { code: 'ERR_RATE_LIMIT' });
        return real(x);
      };
      await tick();
      expect(sent().map((x) => x.title)).toHaveLength(1);
      await tick();
      expect(sent().map((x) => x.title)).toHaveLength(2);
      await tick();
      expect(sent()).toEqual([]);
    });

    it('keeps its time on the clock when the clocks change', async () => {
      at('2027-03-13T12:00:00Z');
      await save({
        title: 'Pill',
        day: '2027-03-13',
        time: '09:00',
        remind: [0],
        rrule: 'FREQ=DAILY',
      });
      const times: string[] = [];
      for (const t of [
        '2027-03-13T14:00:01Z',
        '2027-03-14T12:59:59Z',
        '2027-03-14T13:00:01Z',
        '2027-03-14T14:00:01Z',
      ]) {
        at(t);
        await tick();
        if (sent().length) times.push(t);
      }
      expect(times).toEqual(['2027-03-13T14:00:01Z', '2027-03-14T13:00:01Z']);
    });

    it('reminds of a whole day at the time each person chose', async () => {
      await save({ title: 'Rent', day: '2026-12-25', remind: [0, 1440] });
      at('2026-12-24T14:00:01Z'); // 9:00 the day before
      await tick();
      expect(sent()).toMatchObject([{ body: 'Due tomorrow' }]);
      await run('prefs', { morning: '07:30' });
      at('2026-12-25T12:30:01Z');
      await tick();
      expect(sent()).toMatchObject([{ body: 'Due today' }]);
    });

    it('is quiet about what is done, deleted or moved', async () => {
      const a = await save({ title: 'A', day: '2026-12-23', time: '15:00', remind: [0] });
      const b = await save({ title: 'B', day: '2026-12-23', time: '15:00', remind: [0] });
      const c = await save({ title: 'C', day: '2026-12-23', time: '15:00', remind: [0] });
      const d = await save({
        title: 'D',
        day: '2026-12-22',
        time: '15:00',
        remind: [0],
        rrule: 'FREQ=DAILY',
      });
      await run('done', { id: a, key: '2026-12-23T15:00' });
      await run('remove', { id: b });
      await run('save', {
        kind: 'task',
        id: c,
        title: 'C',
        day: '2026-12-23',
        time: '16:00',
        remind: [0],
      });
      await run('done', { id: d, key: '2026-12-23T15:00' });
      at('2026-12-23T20:00:01Z');
      await tick();
      expect(sent()).toEqual([]);
      at('2026-12-23T21:00:01Z');
      await tick();
      expect(sent().map((n) => n.title)).toEqual(['C']);
      at('2026-12-24T20:00:01Z');
      await tick();
      expect(sent().map((n) => n.title)).toEqual(['D']);
    });

    it('shows what went off until it is done, put away or snoozed', async () => {
      channels[SAM.id] = 0;
      const id = await save({ title: 'Oven', day: '2026-12-23', time: '14:30', remind: [0] });
      at('2026-12-23T19:30:01Z');
      await tick();
      sent();
      let h = await home();
      expect(h.silent).toBe(true);
      expect(h.due).toMatchObject([{ title: 'Oven', day: '2026-12-23', time: '14:30' }]);
      core.as(KIM);
      expect((await home()).due).toEqual([]);
      await expect(run('dismiss', { alert: h.due[0]!.alert })).rejects.toThrow(/gone/);
      core.as(SAM);
      await run('dismiss', { alert: h.due[0]!.alert, minutes: 10 });
      expect((await home()).due).toEqual([]);
      at('2026-12-23T19:40:02Z');
      await tick();
      expect(sent()).toHaveLength(1);
      h = await home();
      expect(h.due).toHaveLength(1);
      await run('done', { id, key: h.due[0]!.key });
      expect((await home()).due).toEqual([]);
    });
  });

  describe('Google Calendar', () => {
    const connect = async () => {
      await run('google-app', {
        clientId: 'abc.apps.googleusercontent.com',
        clientSecret: 'secret',
      });
      const url = new URL(
        (await run('connect', { redirectUri: 'https://colony.example.com/m/planner/calendar' }))
          .data!.url,
      );
      return run('finish', { code: 'code', state: url.searchParams.get('state')! });
    };
    const syncNow = () => core.runSchedules('Google Calendar');
    /** Let the sync that a change starts run to its end, then one more. */
    const settle = async () => {
      await new Promise((r) => setTimeout(r, 15));
      await syncNow();
    };
    const pause = (ms = MIN) => vi.setSystemTime(Date.now() + ms);

    it('asks for no more than it needs, in a calendar of its own', async () => {
      await run('google-app', {
        clientId: 'abc.apps.googleusercontent.com',
        clientSecret: 'secret',
      });
      const url = new URL((await run('connect', { redirectUri: 'http://localhost' })).data!.url);
      expect(url.searchParams.get('scope')!.split(' ')).toEqual([
        'https://www.googleapis.com/auth/calendar.app.created',
        'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
        'https://www.googleapis.com/auth/calendar.events.readonly',
      ]);
      await expect(run('finish', { code: 'c', state: 'other' })).rejects.toThrow(/another sign-in/);
      for (const redirectUri of ['http://colony.lan/x', 'https://192.168.1.5/x'])
        await expect(run('connect', { redirectUri })).rejects.toThrow(/Google/);
      expect((await connect()).message).toBe('Connected as sam@example.com.');
      expect(google.colony.summary).toBe('Colony');
      // Never written to: the person's own calendar.
      await save({ title: 'x', day: '2026-12-24' });
      await settle();
      const writes = google.requests.filter((r) => r.method !== 'GET' && r.path.includes('sam'));
      expect(writes).toEqual([]);
    });

    it('wants every permission ticked', async () => {
      google.scope = SCOPES.slice(1).join(' ');
      await expect(connect()).rejects.toThrow(/tick them all/);
      expect((await home()).google.state).toBe('off');
    });

    it('keeps the setup to admins, and each account to its person', async () => {
      await connect();
      core.as(KIM);
      await expect(core.action('google-app', null, { clientId: 'x' })).rejects.toThrow();
      const s = await load<Settings>({ view: 'settings' });
      expect(s).toMatchObject({ google: { ready: true, state: 'off', email: null } });
      expect(s.clientId).toBeUndefined();
      google.put(google.calendars.get(google.email)!, 'priv1', {
        summary: 'Doctor',
        start: { dateTime: '2026-12-24T10:00:00-05:00' },
        end: { dateTime: '2026-12-24T11:00:00-05:00' },
      });
      expect((await range('2026-12-24')).entries).toEqual([]);
      core.as(SAM);
      expect((await range('2026-12-24')).entries).toMatchObject([
        { title: 'Doctor', time: '10:00', endTime: '11:00', source: 'google', tint: '#9a9cff' },
      ]);
    });

    it('sends items there, also ones from before, and changes and deletions', async () => {
      const before = await save({ title: 'Pay rent', day: '2027-01-01', remind: [0] });
      await run('add', { text: 'note: stays here' });
      await save({ title: 'Someday' });
      await connect();
      await settle();
      const id = await save({
        kind: 'event',
        title: 'Dinner',
        day: '2026-12-31',
        time: '23:00',
        minutes: 120,
        color: 'purple',
        remind: [30],
        rrule: 'FREQ=YEARLY',
      });
      await settle();
      expect(google.events()).toHaveLength(2);
      const dinner = () => google.events().find((e) => String(e.summary).includes('Dinner'))!;
      expect(dinner()).toMatchObject({
        start: { dateTime: '2026-12-31T23:00:00', timeZone: 'America/New_York' },
        end: { dateTime: '2027-01-01T01:00:00', timeZone: 'America/New_York' },
        recurrence: ['RRULE:FREQ=YEARLY'],
        colorId: '3',
        reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] },
      });
      pause();
      await run('save', { kind: 'event', id, title: 'Dinner!', day: '2026-12-31', remind: [] });
      await run('done', { id: before, key: '2027-01-01' });
      await settle();
      expect(dinner()).toMatchObject({
        summary: 'Dinner!',
        start: { date: '2026-12-31' },
        end: { date: '2027-01-01' },
      });
      expect(dinner().recurrence).toBeUndefined();
      expect(google.events().map((e) => e.summary)).toContain('✓ Pay rent');
      await run('remove', { id });
      await settle();
      expect(google.events()).toHaveLength(1);
      expect((await pool.query('SELECT count(*)::int AS n FROM items')).rows[0]).toEqual({ n: 3 });
      // Nothing changed: nothing is sent.
      google.requests.length = 0;
      await syncNow();
      expect(google.requests.map((r) => r.method)).toEqual(['GET']);
    });

    it('takes over what is added, changed and deleted there', async () => {
      await connect();
      await settle();
      const id = await save({ title: 'Call Ada', day: '2026-12-24', time: '09:00', remind: [0] });
      await settle();
      pause();
      const mine = google.events()[0]!;
      google.put(google.colony, String(mine.id), {
        summary: 'Call Ada back',
        start: { dateTime: '2026-12-24T17:00:00-05:00' },
        end: { dateTime: '2026-12-24T17:30:00-05:00' },
      });
      google.put(google.colony, 'fromphone', {
        summary: 'Haircut',
        description: 'Bring<br>cash &amp; card',
        start: { dateTime: '2026-12-24T18:00:00Z', timeZone: 'America/New_York' },
        end: { dateTime: '2026-12-24T18:45:00Z', timeZone: 'America/New_York' },
      });
      await syncNow();
      expect((await home()).tasks).toMatchObject([{ id, title: 'Call Ada back', time: '17:00' }]);
      const day = (await range('2026-12-24')).entries;
      expect(day).toMatchObject([
        { title: 'Haircut', time: '13:00', endTime: '13:45', kind: 'event' },
        { title: 'Call Ada back', kind: 'task' },
      ]);
      expect((await load<FullItem>({ view: 'item', id: day[0]!.id })).body).toBe(
        'Bring\ncash & card',
      );
      // The reminder moved along.
      at('2026-12-24T14:00:05Z');
      await tick();
      expect(sent()).toEqual([]);
      at('2026-12-24T22:00:05Z');
      await tick();
      expect(sent()).toHaveLength(1);
      google.put(google.colony, 'fromphone', { status: 'cancelled' });
      await syncNow();
      expect((await range('2026-12-24')).entries).toHaveLength(1);
    });

    it('follows one changed or deleted day of a series', async () => {
      await connect();
      await settle();
      await save({
        kind: 'event',
        title: 'Class',
        day: '2026-12-21',
        time: '18:00',
        minutes: 60,
        rrule: 'FREQ=DAILY',
      });
      await settle();
      const series = google.events()[0]!;
      const one = (d: string) => ({
        recurringEventId: series.id,
        originalStartTime: { dateTime: `${d}T18:00:00-05:00` },
      });
      google.put(google.colony, `${series.id}_1`, {
        ...one('2026-12-24'),
        summary: 'Class (moved)',
        start: { dateTime: '2026-12-24T20:00:00-05:00' },
        end: { dateTime: '2026-12-24T21:00:00-05:00' },
      });
      google.put(google.colony, `${series.id}_2`, { ...one('2026-12-25'), status: 'cancelled' });
      await syncNow();
      expect(titles(await range('2026-12-23', '2026-12-26'))).toEqual([
        '2026-12-23 18:00 Class',
        '2026-12-24 20:00 Class (moved)',
        '2026-12-26 18:00 Class',
      ]);
      // A day left out here goes there as an exception, without the moved one.
      const id = (await range('2026-12-26')).entries[0]!.id;
      pause();
      await run('remove', { id, only: '2026-12-26T18:00' });
      await settle();
      expect(google.colony.events.get(String(series.id))!.recurrence).toEqual([
        'RRULE:FREQ=DAILY',
        'EXDATE;TZID=America/New_York:20261225T180000',
        'EXDATE;TZID=America/New_York:20261226T180000',
      ]);
    });

    it('lets the later change win', async () => {
      await connect();
      await settle();
      const id = await save({ title: 'One', day: '2026-12-24' });
      await settle();
      const gid = String(google.events()[0]!.id);
      const both = async (first: () => unknown, second: () => unknown) => {
        // No sync in between.
        TIMING.settleMs = 60_000;
        pause();
        await first();
        pause();
        await second();
        TIMING.settleMs = 1;
        await syncNow();
      };
      const here = (title: string) => () =>
        run('save', { kind: 'task', id, title, day: '2026-12-24' });
      const there = (summary: string) => () => google.put(google.colony, gid, { summary });
      await both(here('Here'), there('There, later'));
      expect((await home()).tasks[0]!.title).toBe('There, later');
      await both(there('There'), here('Here, later'));
      expect(google.events()[0]!.summary).toBe('Here, later');
      expect((await home()).tasks[0]!.title).toBe('Here, later');
    });

    it('reads everything again when Google forgot the token', async () => {
      await connect();
      await settle();
      for (let i = 0; i < 7; i++) await save({ title: `T${i}`, day: '2026-12-24' });
      await settle();
      await syncNow();
      google.oldest = 9999;
      google.put(google.colony, 'extra1', {
        summary: 'New',
        start: { date: '2026-12-24' },
        end: { date: '2026-12-25' },
      });
      await syncNow();
      expect((await range('2026-12-24')).entries).toHaveLength(8);
      expect((await home()).google.problem).toBeNull();
    });

    it('says when Google wants a new sign-in, once, and goes on after it', async () => {
      await connect();
      await settle();
      const calendar = google.colony.id;
      google.revoked = true;
      pause(2 * 3_600_000);
      await save({ title: 'Meanwhile', day: '2026-12-24' });
      await settle();
      await syncNow();
      expect(sent()).toMatchObject([{ title: 'Sign in to Google Calendar again', userId: SAM.id }]);
      expect((await home()).google.state).toBe('expired');
      expect((await range('2026-12-24')).entries).toHaveLength(1);
      await connect();
      await settle();
      expect(google.colony.id).toBe(calendar);
      expect(google.calendars.size).toBe(2);
      expect(google.events().map((e) => e.summary)).toEqual(['Meanwhile']);
    });

    it('waits when Google says so, and tells when its calendar is gone', async () => {
      await connect();
      await settle();
      google.fail.push({
        status: 429,
        body: '{"error":{"message":"slow"}}',
        headers: { 'retry-after': '120' },
      });
      await save({ title: 'A', day: '2026-12-24' });
      await settle();
      expect((await home()).google.problem).toMatch(/slow down/);
      google.requests.length = 0;
      await syncNow();
      expect(google.requests).toEqual([]);
      pause(3 * MIN);
      await syncNow();
      expect((await home()).google.problem).toBeNull();
      expect(google.events()).toHaveLength(1);
      google.calendars.delete(google.colony.id);
      await syncNow();
      expect((await home()).google.problem).toMatch(/gone from your Google account/);
      await connect();
      await settle();
      expect(google.events()).toHaveLength(1);
      expect((await home()).tasks).toHaveLength(1);
    });

    describe('the day, for the Morning brief', () => {
      const ask = (actor: Actor | undefined, args: Json = null) =>
        mod.services!['planner-day']!.today!(args, {
          sdk: core.sdk,
          integrations: [],
          ...(actor ? { actor } : {}),
        }) as Promise<Day>;
      const brief: Actor = { type: 'system', id: 'module:brief' };

      it("gives one person's events and what is left to do", async () => {
        await run('save', {
          kind: 'event',
          title: 'Standup',
          day: '2026-12-23',
          time: '09:30',
          minutes: 30,
        });
        await run('save', {
          kind: 'event',
          title: 'Dentist',
          day: '2026-12-24',
          time: '10:00',
          minutes: 60,
        });
        await run('save', { kind: 'task', title: 'Trash', day: '2026-12-23' });
        await run('save', { kind: 'task', title: 'Late', day: '2026-12-21' });
        await run('save', { kind: 'task', title: 'Someday' });
        await run('save', { kind: 'task', title: 'Later', day: '2026-12-29' });
        const { data } = await run('save', {
          kind: 'task',
          title: 'Plants',
          day: '2026-12-23',
          rrule: 'FREQ=DAILY',
        });
        await run('done', { id: data!.id, key: '2026-12-23', done: true });
        const d = await ask(brief, { user: SAM.id });
        expect(d).toMatchObject({ today: '2026-12-23', doneToday: 1, problem: null });
        expect(d.events.map((e) => e.title)).toEqual(['Standup']);
        expect(d.tomorrow.map((e) => e.title)).toEqual(['Dentist']);
        expect(d.tasks.map((t) => t.title).sort()).toEqual(['Late', 'Trash']);
        expect(await ask(brief, { user: KIM.id })).toMatchObject({ events: [], tasks: [] });
        // Colony itself, for whoever is signed in: what the arguments say doesn't count.
        expect((await ask({ type: 'user', ...KIM }, { user: SAM.id })).tasks).toEqual([]);
        expect((await ask({ type: 'user', ...SAM })).tasks).toHaveLength(2);
      });

      it('tells no other module', async () => {
        await expect(ask({ type: 'system', id: 'module:other' }, { user: SAM.id })).rejects.toThrow(
          /can't ask/,
        );
        await expect(ask(undefined, { user: SAM.id })).rejects.toThrow(/can't ask/);
        await expect(ask(brief)).rejects.toThrow(/Whose/);
      });
    });

    it('stops at once when disconnected, and keeps the items', async () => {
      await connect();
      await settle();
      await save({ title: 'Stays', day: '2026-12-24' });
      await settle();
      await run('disconnect', {});
      expect(core.secrets.get(`google.${SAM.id}`)).toBeUndefined();
      expect((await home()).google.state).toBe('off');
      expect((await home()).tasks).toHaveLength(1);
      google.requests.length = 0;
      await save({ title: 'Later', day: '2026-12-24' });
      await settle();
      expect(google.requests).toEqual([]);
    });
  });
});
