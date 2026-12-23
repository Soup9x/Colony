import type { AttentionEntry, AttentionList, Json, Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifestJson from '../manifest.json' with { type: 'json' };
import mod, { sample, type Brief } from './backend.ts';
import { nightStart } from './night.ts';
import { phaseOf } from './sky.ts';
import { greeting, summary, wetFrom, type Clock } from './words.ts';

const manifest = manifestJson as unknown as Manifest;
const MIN = 60_000;
/** Wednesday 23 December 2026, 7:00 AM in New York. */
const NOW = Date.parse('2026-12-23T12:00:00Z');
const noProvider = () =>
  Object.assign(new Error('No installed module.'), { code: 'ERR_NO_PROVIDER' });

const entry = (key: string, over: Partial<AttentionEntry> = {}): AttentionEntry => ({
  key,
  title: `${key} is down`,
  severity: 'critical',
  source: 'Pulse',
  ...over,
});

type Service = (args: Json) => unknown;
function setup(services: Record<string, Service> = {}, settings = {}) {
  const wrong: Partial<AttentionList> = { items: [] };
  const calls: { ref: string; args: Json }[] = [];
  const core = createFakeCore(mod, {
    manifest,
    settings,
    prefs: { timezone: 'America/New_York' },
    attention: () => wrong,
    services: (ref, method, args) => {
      calls.push({ ref: `${ref}.${method}`, args });
      const s = services[`${ref}.${method}`];
      if (!s) throw noProvider();
      return s(args);
    },
  });
  const mine = async (options: Record<string, Json> = {}) =>
    (await core.widget('today', options, undefined, { view: 'mine' })) as Brief;
  const shared = async (options: Record<string, Json> = {}) =>
    (await core.widget('today', options)) as Brief;
  return { core, wrong, calls, mine, shared };
}

beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
afterEach(() => void vi.useRealTimers());
const at = (iso: string) => vi.setSystemTime(Date.parse(iso));

describe('the card', () => {
  const s = sample(NOW);
  const all = {
    'weather@1.today': () => s.weather,
    'planner-day@1.today': () => s.day,
    'ford-car@1.summary': () => s.car,
    'attention-hidden@1.keys': () => [],
  };

  it('puts the parts together for the person who asks', async () => {
    const { core, mine, calls } = setup(all);
    core.as({ id: 'sam-id', name: 'sam' });
    const b = await mine({ place: 'Springfield', latitude: 1, longitude: 2 });
    expect(b).toMatchObject({
      name: 'sam',
      weather: s.weather,
      day: s.day,
      car: s.car,
      trouble: [],
    });
    expect(calls.find((c) => c.ref.startsWith('planner'))?.args).toEqual({ user: 'sam-id' });
    expect(calls.find((c) => c.ref.startsWith('weather'))?.args).toEqual({
      place: 'Springfield',
      latitude: 1,
      longitude: 2,
      anyPlace: true,
    });
  });

  it("shares nobody's calendar with a board, nor the place of another board's widget", async () => {
    const { shared, calls } = setup(all);
    expect(await shared()).toMatchObject({ name: null, day: null, car: s.car });
    expect(calls.map((c) => c.ref)).not.toContain('planner-day@1.today');
    expect(calls.find((c) => c.ref.startsWith('weather'))?.args).toEqual({ anyPlace: false });
  });

  it('works with none of the other modules', async () => {
    expect(await setup().mine()).toMatchObject({
      weather: null,
      day: null,
      car: null,
      night: { fresh: [], fixed: [], older: [] },
      trouble: [],
    });
  });

  it('leaves out a part that fails, and says so', async () => {
    const { mine } = setup({
      ...all,
      'weather@1.today': () => {
        throw new Error('HTTP 503');
      },
    });
    expect(await mine()).toMatchObject({
      weather: null,
      car: s.car,
      trouble: ['The weather: HTTP 503'],
    });
  });

  it("doesn't ask for what is switched off", async () => {
    const { mine, calls } = setup(all);
    const b = await mine({ calendar: false, todos: false, car: false, overnight: false });
    expect(b).toMatchObject({ day: null, car: null, night: null });
    expect(calls.map((c) => c.ref)).toEqual(['weather@1.today']);
  });

  it('finds places through Essentials, or says what is missing', async () => {
    const hit = [{ label: 'Oslo', value: { place: 'Oslo' } }];
    expect(await setup({ 'weather@1.places': () => hit }).core.lookup('place', 'osl')).toEqual(hit);
    await expect(setup().core.lookup('place', 'osl')).rejects.toThrow(/Essentials/);
  });
});

describe('overnight', () => {
  it('remembers what broke and was fixed while no board was open', async () => {
    at('2026-12-23T06:00:00Z'); // 1 AM
    const { core, wrong, mine } = setup();
    await core.start();
    await core.runSchedules();
    at('2026-12-23T07:00:00Z');
    wrong.items = [entry('photos', { since: '2026-12-23T06:58:00Z' })];
    await core.runSchedules();
    at('2026-12-23T07:15:00Z');
    wrong.items = [entry('nas')];
    await core.runSchedules();
    at('2026-12-23T12:00:00Z');
    expect((await mine()).night).toMatchObject({
      since: Date.parse('2026-12-23T03:00:00Z'), // 10 PM
      fresh: [{ key: 'nas', from: Date.parse('2026-12-23T07:15:00Z') }],
      fixed: [
        {
          title: 'photos is down',
          from: Date.parse('2026-12-23T06:58:00Z'),
          to: Date.parse('2026-12-23T07:15:00Z'),
          times: 1,
        },
      ],
      older: [],
    });
  });

  it('keeps apart what was wrong before the night, or before there was a log', async () => {
    const { wrong, mine } = setup();
    wrong.items = [
      entry('disk', { since: '2026-12-20T00:00:00Z' }),
      entry('unknown'),
      entry('new', { since: '2026-12-23T08:00:00Z' }),
    ];
    const n = (await mine()).night!;
    expect(n.fresh.map((p) => p.key)).toEqual(['new']);
    expect(n.older.map((p) => p.key)).toEqual(['disk', 'unknown']);
  });

  it('leaves out blips, and takes a short gap for the same problem', async () => {
    const { core, wrong, mine } = setup();
    await core.start();
    const steps: [number, string[]][] = [
      [0, []],
      [1, ['blip', 'flaky']],
      [3, ['flaky']],
      [6, []],
      [11, ['flaky']],
      [16, []],
      [40, []],
    ];
    for (const [min, keys] of steps) {
      vi.setSystemTime(NOW + min * MIN);
      wrong.items = keys.map((k) => entry(k));
      await core.runSchedules();
    }
    expect((await mine()).night!.fixed).toEqual([
      expect.objectContaining({ key: 'flaky', from: NOW + MIN, to: NOW + 16 * MIN, times: 1 }),
    ]);
  });

  it("doesn't take a module that didn't answer for a fix", async () => {
    const { core, wrong, mine } = setup();
    await core.start();
    await core.runSchedules();
    vi.setSystemTime(NOW + MIN);
    wrong.items = [entry('photos')];
    await core.runSchedules();
    vi.setSystemTime(NOW + 30 * MIN);
    wrong.items = [];
    wrong.unchecked = ['Pulse'];
    expect((await mine()).night).toMatchObject({ fixed: [], unchecked: ['Pulse'] });
    wrong.items = [entry('photos')];
    wrong.unchecked = [];
    expect((await mine()).night).toMatchObject({ fresh: [{ key: 'photos', from: NOW + MIN }] });
  });

  it('leaves out what is hidden, and what the car part says already', async () => {
    const { wrong, mine } = setup({
      'attention-hidden@1.keys': () => ['pc'],
      'ford-car@1.summary': () => sample(NOW).car,
    });
    wrong.items = ['pc', 'ford:fuel', 'nas'].map((k) => entry(k));
    expect((await mine()).night!.older.map((p) => p.key)).toEqual(['nas']);
  });

  it('knows when the night began, also when the clocks change in it', () => {
    const start = (now: string, zone: string, from = '22:00') =>
      new Date(nightStart(Date.parse(now), from, zone)).toISOString();
    expect(start('2026-12-23T12:00:30Z', 'America/New_York')).toBe('2026-12-23T03:00:00.000Z');
    expect(start('2026-12-24T03:30:00Z', 'America/New_York')).toBe('2026-12-24T03:00:00.000Z');
    // New York: forward on 8 March 2026, back on 1 November 2026.
    expect(start('2026-03-08T12:00:00Z', 'America/New_York')).toBe('2026-03-08T03:00:00.000Z');
    expect(start('2026-11-01T12:00:00Z', 'America/New_York')).toBe('2026-11-01T02:00:00.000Z');
    expect(start('2026-12-23T07:00:00Z', 'Asia/Kolkata', '23:30')).toBe('2026-12-22T18:00:00.000Z');
  });
});

describe('the words', () => {
  const clock: Clock = {
    time: (t) => new Date(t).toISOString().slice(11, 16),
    hour: (t) => new Date(t).getUTCHours(),
    day: (t) => new Date(t).toISOString().slice(0, 10),
  };
  const both = { calendar: true, todos: true };
  const T = Date.parse('2026-12-23T07:00:00Z');
  const quiet = (over: Partial<Brief> = {}): Brief => ({
    ...sample(T),
    night: { since: 0, fresh: [], fixed: [], older: [], unchecked: [] },
    ...over,
  });

  it('greets by the clock, with a name', () => {
    expect(greeting(T, clock, 'sam')).toBe('Good morning, Sam');
    expect(greeting(T + 7 * 60 * MIN, clock, 'McKay')).toBe('Good afternoon, McKay');
    expect(greeting(T + 12 * 60 * MIN, clock, null)).toBe('Good evening');
  });

  it('sums up the day, what broke first', () => {
    expect(summary(sample(T), clock, both)).toBe(
      'paperless-db on nas-01 keeps restarting. Team standup at 09:00, then 1 more. Rain likely from 12:00.',
    );
    expect(summary(quiet({ weather: null, day: null, car: null }), clock, both)).toBe(
      'A quiet night.',
    );
  });

  it('looks at tomorrow once today is over', () => {
    const b = quiet({ weather: null });
    const later = { ...b, now: T + 9 * 60 * MIN };
    const first = { ...b.day!.events[0]!, title: 'Dentist', start: T + 26 * 60 * MIN };
    later.day = { ...b.day!, tomorrow: [first], tasks: [] };
    expect(summary(later, clock, both)).toBe(
      'Nothing more today. Tomorrow starts with Dentist at 09:00. A quiet night.',
    );
  });

  it('only warns of rain that is still to come, today', () => {
    const w = sample(T).weather!;
    expect(wetFrom(quiet(), clock)).toMatchObject({ what: 'Rain' });
    expect(wetFrom(quiet({ weather: { ...w, sky: 'rain' } }), clock)).toBeNull();
    const tomorrow = w.hours.map((h) => ({ ...h, at: h.at + 24 * 60 * MIN }));
    expect(wetFrom(quiet({ weather: { ...w, hours: tomorrow } }), clock)).toBeNull();
  });

  it('knows dawn from day', () => {
    const w = { ...sample(T).weather!, sunrise: T, sunset: T + 9 * 60 * MIN };
    expect(phaseOf(T + 30 * MIN, 7, w)).toBe('dawn');
    expect(phaseOf(T + 120 * MIN, 9, w)).toBe('day');
    expect(phaseOf(T - 120 * MIN, 5, w)).toBe('night');
    expect(phaseOf(T, 18, null)).toBe('dusk');
  });
});
