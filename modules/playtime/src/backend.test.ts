import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createFakeCore, type FakeCore } from '@colony/sdk/testing';
import type { Json, Manifest } from '@colony/sdk';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import rawManifest from '../manifest.json' with { type: 'json' };
import mod from './backend.ts';
import { spread, weekOf } from './days.ts';
import type { Reading } from './store.ts';
import { rangeOf, type GamesData, type WeeksData } from './views.ts';

const manifest = rawManifest as unknown as Manifest;
const ZONE = 'America/New_York';
// Sunday 27 December 2026, 18:00 in New York.
const NOW = Date.parse('2026-12-27T23:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('days', () => {
  const at = (iso: string) => Date.parse(iso);
  const days = (...args: Parameters<typeof spread>) => Object.fromEntries(spread(...args));

  it('splits a stretch at midnight', () => {
    // Until 00:30 on the 28th in New York.
    const end = at('2026-12-28T05:30:00Z');
    expect(days(90, end, end - 15 * MIN, end, ZONE)).toEqual({
      '2026-12-27': 60,
      '2026-12-28': 30,
    });
    expect(days(10, null, end - 15 * MIN, end, ZONE)).toEqual({ '2026-12-28': 10 });
  });
  it('goes by when it was last played, within the time between the looks', () => {
    const last = at('2026-12-27T04:00:00Z');
    expect(days(60, last, last - HOUR, last + 12 * HOUR, ZONE)).toEqual({ '2026-12-26': 60 });
    expect(days(60, last - 90 * DAY, last, last + HOUR, ZONE)).toEqual({ '2026-12-26': 60 });
  });
  it('spreads evenly over a long gap, and loses nothing', () => {
    const got = days(100, NOW - DAY, NOW - 4 * DAY, NOW, ZONE);
    expect(Object.keys(got)).toEqual(['2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26']);
    expect(Object.values(got).reduce((a, b) => a + b)).toBe(100);
  });
  it('knows weeks and months', () => {
    expect(weekOf('2026-12-27', 0)).toBe('2026-12-27');
    expect(weekOf('2026-12-27', 1)).toBe('2026-12-21');
    expect(rangeOf('month', '2027-01-15', 1)).toEqual({
      from: '2027-01-01',
      to: '2027-01-31',
      previous: '2026-12-01',
    });
  });
});

/** Against a real Postgres (./dev db up): the SQL is half of this module. */
const URL_ = process.env.COLONY_TEST_DATABASE_URL;
if (process.env.COLONY_REQUIRE_DB_TESTS === '1' && !URL_)
  throw new Error('COLONY_REQUIRE_DB_TESTS=1 but COLONY_TEST_DATABASE_URL is not set');

describe.runIf(URL_)('counting', () => {
  const schema = `playtime_test_${randomBytes(4).toString('hex')}`;
  let pool: pg.Pool;
  let core: FakeCore;
  /** What the other modules answer; absent: not installed. */
  let services: Partial<Record<string, Reading[] | Error>>;

  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: URL_!, max: 4, options: `-c search_path=${schema}` });
    const c = await pool.connect();
    await c.query(`CREATE SCHEMA ${schema}`);
    await c.query(readFileSync(new URL('../migrations/001_playtime.sql', import.meta.url), 'utf8'));
    c.release();
  });
  afterAll(async () => {
    await pool?.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool?.end();
  });
  beforeEach(async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    await pool.query('TRUNCATE accounts, games, played');
    services = {};
    core = createFakeCore(mod, {
      manifest,
      prefs: { timezone: ZONE, dateFormat: 'DD/MM/YYYY' },
      now: () => Date.now(),
      services: (ref) => {
        const got = services[ref.split('-')[0]!];
        if (!got) throw Object.assign(new Error('none'), { code: 'ERR_NO_PROVIDER' });
        if (got instanceof Error) throw got;
        return { accounts: got } as unknown as Json;
      },
      db: async (sql, params) => {
        const r = await pool.query(sql, params);
        return { rows: JSON.parse(JSON.stringify(r.rows)) as unknown[], rowCount: r.rowCount ?? 0 };
      },
    });
    await core.start();
  });
  afterEach(async () => {
    await core.stop();
    vi.useRealTimers();
  });

  const account = (
    games: Record<string, number>,
    lastPlayed: number | null = Date.now(),
  ): Reading => ({
    id: '7',
    name: 'Sam',
    problem: null,
    games: Object.entries(games).map(([name, minutes]) => ({
      id: name.toLowerCase(),
      name,
      art: null,
      minutes,
      lastPlayed,
    })),
  });
  const look = () => [...core.schedules.values()][0]!.fn();
  const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const games = (options = {}) => core.widget('games', options) as Promise<GamesData>;
  const weeks = (options = {}) => core.widget('weeks', options) as Promise<WeeksData>;
  const minutesOf = (d: GamesData) => Object.fromEntries(d.games.map((g) => [g.name, g.minutes]));

  it('counts what is added after the first look', async () => {
    services.steam = [account({ Alpha: 6000, Beta: 300 })];
    await look();
    expect(await games()).toMatchObject({
      state: 'ok',
      since: '2026-12-27',
      minutes: 0,
      fallback: true,
      games: [{ name: 'Alpha', minutes: 6000 }, { name: 'Beta' }],
      notes: [],
    });
    later(HOUR);
    services.steam = [account({ Alpha: 6045, Beta: 300 })];
    await look();
    await look();
    later(HOUR);
    services.steam = [account({ Alpha: 6060, Beta: 300, 'New one': 20 })];
    await look();
    const d = await games();
    expect(minutesOf(d)).toEqual({ Alpha: 60, 'New one': 20 });
    expect(d).toMatchObject({ minutes: 80, before: null, fallback: false });
    expect(d.games[0]).toMatchObject({ ever: 6060, sources: ['steam'] });
    expect(d.days).toHaveLength(7);
    expect(d.days[6]).toMatchObject({ day: '2026-12-27', minutes: 80 });
  });

  it('does not take corrections for hours played', async () => {
    services.steam = [account({ Alpha: 100, Beta: 300 })];
    await look();
    later(HOUR);
    // More than the hour that passed, a counter that went back, and an old game that shows up.
    services.steam = [
      account({ Alpha: 5000, Beta: 200 }),
      { ...account({ Hidden: 30 }, NOW - 400 * DAY), id: '7' },
    ];
    services.steam = [{ ...services.steam[0]!, games: services.steam.flatMap((a) => a.games) }];
    await look();
    expect((await games()).minutes).toBe(0);
    later(HOUR);
    services.steam = [account({ Alpha: 5030, Beta: 200, Hidden: 30 })];
    await look();
    expect(minutesOf(await games())).toEqual({ Alpha: 30 });
  });

  it('adds Steam and Xbox up, by name', async () => {
    services.steam = [account({ 'Halo™  Infinite': 10 }), account({ 'Halo™  Infinite': 10 })];
    services.xbox = [account({ 'Halo Infinite': 100, Gamma: 5 })];
    await look();
    later(HOUR);
    services.steam = [account({ 'Halo™  Infinite': 30 })];
    services.xbox = [account({ 'Halo Infinite': 130, Gamma: 5 })];
    await look();
    const d = await games();
    expect(d.games).toHaveLength(1);
    expect(d.games[0]).toMatchObject({ minutes: 50, ever: 160 });
    expect(d.games[0]!.sources.toSorted()).toEqual(['steam', 'xbox']);
    expect((await games({ source: 'xbox' })).minutes).toBe(30);
    expect((await games({ period: 'all' })).minutes).toBe(165);
    expect(await weeks()).toMatchObject({ series: ['Halo Infinite'] });
  });

  it('compares with the same part of the week before', async () => {
    vi.setSystemTime(Date.parse('2026-12-14T20:00:00Z')); // a Monday
    services.steam = [account({ Alpha: 1000 })];
    await look();
    let total = 1000;
    const play = async (iso: string, minutes: number) => {
      vi.setSystemTime(Date.parse(iso) - 2 * HOUR);
      await look();
      vi.setSystemTime(Date.parse(iso));
      services.steam = [account({ Alpha: (total += minutes) })];
      await look();
    };
    await play('2026-12-22T20:00:00Z', 60);
    await play('2026-12-26T20:00:00Z', 90);
    await play('2026-12-29T20:00:00Z', 30);
    // Tuesday: 30 so far, 60 by last Tuesday.
    expect(await games()).toMatchObject({ minutes: 30, before: 60 });
    const w = await weeks({ weeks: 4 });
    expect(w.weeks.map((x) => [x.from, x.minutes, x.counted])).toEqual([
      ['2026-12-07', 0, false],
      ['2026-12-14', 0, true],
      ['2026-12-21', 150, true],
      ['2026-12-28', 30, true],
    ]);
    expect(w.average).toBe(150);
  });

  it('says what is missing or wrong', async () => {
    expect(await games()).toMatchObject({ state: 'reading' });
    await look();
    expect(await games()).toMatchObject({ state: 'setup', notes: [] });
    services.steam = [{ id: null, name: 'Steam', games: [], problem: 'It is private.' }];
    services.xbox = [];
    await look();
    expect(await games()).toMatchObject({ state: 'setup', notes: ['Steam: It is private.'] });
    services.steam = [account({ Alpha: 1 })];
    await look();
    services.steam = new Error('too slow');
    await look();
    expect(await games()).toMatchObject({ state: 'ok', notes: ['Steam: too slow'] });
    delete services.steam;
    await look();
    expect((await weeks()).notes).toEqual([
      'Steam isn’t connected, so its hours aren’t counted right now.',
    ]);
    expect((await games({ source: 'xbox' })).state).toBe('setup');
  });
});

it('has sample data for mock mode', async () => {
  const core = createFakeCore(mod, { manifest, mock: true });
  await core.start();
  expect(((await core.widget('games')) as GamesData).before).not.toBeNull();
  const w = (await core.widget('weeks', { weeks: 12 })) as WeeksData;
  expect(w.weeks).toHaveLength(12);
  expect(w.series).toHaveLength(5);
  await core.stop();
});
