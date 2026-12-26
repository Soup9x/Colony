import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeCore, type FakeHttpResponse } from '@colony/sdk/testing';
import manifest from '../manifest.json' with { type: 'json' };
import mod, { levelOf, TIMING, type DriveData } from './backend.ts';
import { routeOf } from './tomtom.ts';

// 8:00 in New York.
const START = Date.parse('2026-12-23T13:00:00Z');
const KEY = 'secret-key';
const PLACES = {
  home: '1 Example Street, Springfield',
  homeLat: 42.1,
  homeLon: -85.1,
  work: '2 Sample Avenue, Shelbyville',
  workLat: 42.3,
  workLon: -85.5,
};

const answer = (summary = {}, more = {}) => ({
  formatVersion: '0.0.12',
  routes: [
    {
      summary: {
        lengthInMeters: 33_800,
        travelTimeInSeconds: 2040,
        trafficDelayInSeconds: 420,
        noTrafficTravelTimeInSeconds: 1500,
        historicTrafficTravelTimeInSeconds: 1680,
        liveTrafficIncidentsTravelTimeInSeconds: 2040,
        ...summary,
      },
      sections: [
        { startPointIndex: 0, endPointIndex: 400, sectionType: 'TRAVEL_MODE', travelMode: 'car' },
        {
          startPointIndex: 100,
          endPointIndex: 200,
          sectionType: 'TRAFFIC',
          simpleCategory: 'JAM',
          delayInSeconds: 300,
          magnitudeOfDelay: 3,
        },
        {
          startPointIndex: 310,
          endPointIndex: 320,
          sectionType: 'TRAFFIC',
          simpleCategory: 'ROAD_WORK',
          delayInSeconds: 20,
          magnitudeOfDelay: 1,
        },
      ],
      guidance: {
        instructions: [
          { routeOffsetInMeters: 0, pointIndex: 0, street: 'Example Street' },
          { routeOffsetInMeters: 3380, pointIndex: 50, roadNumbers: ['I-96'] },
          { routeOffsetInMeters: 27_040, pointIndex: 300, roadNumbers: ['US-131', 'M-6'] },
          { routeOffsetInMeters: 33_800, pointIndex: 400, instructionType: 'LOCATION_ARRIVAL' },
        ],
      },
      ...more,
    },
  ],
});
const json = (o: unknown, status = 200): FakeHttpResponse => ({ status, body: JSON.stringify(o) });

const car = {
  name: '2019 Fusion',
  fuel: { percent: 62, low: false },
  range: { value: 284, unit: 'mi' },
  problems: [],
  at: null,
};

function setup({
  settings = { apiKey: KEY } as Record<string, string>,
  service = (() => car) as () => unknown,
  http = null as ((url: string) => FakeHttpResponse) | null,
} = {}) {
  const t = { answer: json(answer()), service };
  const core = createFakeCore(mod, {
    manifest: manifest as never,
    settings,
    prefs: { timezone: 'America/New_York', temperatureUnit: 'F' },
    http: (req) => http?.(req.url) ?? t.answer,
    services: (ref, method) => {
      expect([ref, method]).toEqual(['ford-car@1', 'summary']);
      return t.service();
    },
  });
  return Object.assign(t, {
    core,
    drive: (o = {}) => core.widget('drive', { ...PLACES, ...o }) as Promise<DriveData>,
    path: () => new URL(core.httpCalls.at(-1)!.url),
  });
}

beforeEach(() => void vi.useFakeTimers({ now: START, toFake: ['Date'] }));
afterEach(() => void vi.useRealTimers());
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

describe('the drive', () => {
  it('says how long it takes now, against a usual day, and where it is slow', async () => {
    const t = setup();
    await t.core.start();
    const d = await t.drive();
    expect(d).toMatchObject({
      state: 'ok',
      note: null,
      from: 'Home',
      to: 'Work',
      drive: {
        minutes: 34,
        extraMinutes: 6,
        comparedTo: 'usual',
        level: 'slow',
        distance: { value: 21, unit: 'mi' },
        via: 'I-96',
        arriveAt: new Date(START + 2040_000).toISOString(),
      },
    });
    expect(d.drive!.slow).toEqual([
      {
        kind: 'jam',
        road: 'I-96',
        bad: true,
        minutes: 5,
        from: expect.closeTo(0.24),
        to: expect.closeTo(0.52),
      },
    ]);
    const u = t.path();
    expect(u.pathname).toBe('/routing/1/calculateRoute/42.1,-85.1:42.3,-85.5/json');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      key: KEY,
      traffic: 'true',
      computeTravelTimeFor: 'all',
      sectionType: 'traffic',
    });
    expect(u.searchParams.has('avoid')).toBe(false);
    expect(t.core.statuses.at(-1)).toMatchObject({ state: 'up' });
  });

  it('never puts an address, a coordinate or the key on the board', async () => {
    const t = setup();
    await t.core.start();
    const all = JSON.stringify([await t.drive(), t.core.logs]);
    expect(all).not.toMatch(/Example|Sample|42\.1|85\.5|secret-key/);
    const props = manifest.widgets[0]!.optionsSchema.properties as Record<string, object>;
    for (const k of Object.keys(PLACES)) expect(props[k]).toHaveProperty('x-colony-private', true);
  });

  it('turns around at noon, or at the chosen hour, or never', async () => {
    const t = setup();
    await t.core.start();
    expect(await t.drive({ switchHour: 8 })).toMatchObject({ back: true });
    expect(await t.drive({ direction: 'back', workName: 'Office' })).toMatchObject({
      from: 'Office',
      to: 'Home',
    });
    expect(t.path().pathname).toContain('/42.3,-85.5:42.1,-85.1/');
    later(4 * 3_600_000);
    expect(await t.drive()).toMatchObject({ back: true });
    expect(await t.drive({ direction: 'there' })).toMatchObject({ back: false });
  });

  it('takes the units and tolls from the options', async () => {
    const t = setup();
    await t.core.start();
    const d = await t.drive({ units: 'metric', avoidTolls: true });
    expect(d.drive!.distance).toEqual({ value: 34, unit: 'km' });
    expect(d.gas!.range).toEqual({ value: 457, unit: 'km' });
    expect(t.path().searchParams.get('avoid')).toBe('tollRoads');
  });

  it('copes with an answer that has only the basics', () => {
    const bare = answer({}, { sections: undefined, guidance: undefined }).routes[0]!;
    const summary = { lengthInMeters: 1000, travelTimeInSeconds: 90 };
    expect(routeOf({ routes: [{ ...bare, summary }] })).toEqual({
      seconds: 90,
      meters: 1000,
      usualSeconds: null,
      clearSeconds: null,
      via: null,
      slow: [],
    });
    expect(routeOf({ routes: [] })).toBeNull();
    expect(routeOf('<h1>')).toBeNull();
    const lost = routeOf(answer({}, { guidance: undefined }))!;
    expect(lost.slow[0]).toMatchObject({ kind: 'jam', road: null, from: null, to: null });
  });

  it('only calls it slow when the difference matters', () => {
    expect(levelOf(700, 600)).toBe('ok');
    expect(levelOf(3700, 3500)).toBe('ok');
    expect(levelOf(1680, 1500)).toBe('slow');
    expect(levelOf(2400, 1500)).toBe('bad');
    expect(levelOf(2400, null)).toBe('ok');
  });
});

describe('asking TomTom', () => {
  it('asks every five minutes by day and less at night, once for all boards', async () => {
    const t = setup();
    await t.core.start();
    await Promise.all([t.drive(), t.drive(), t.drive({ workName: 'Office' })]);
    later(TIMING.dayMs - 1000);
    await t.drive();
    expect(t.core.httpCalls).toHaveLength(1);
    later(1000);
    await t.drive();
    expect(t.core.httpCalls).toHaveLength(2);

    vi.setSystemTime(START + 16 * 3_600_000);
    await t.drive({ direction: 'there' });
    later(TIMING.nightMs - 1000);
    await t.drive({ direction: 'there' });
    expect(t.core.httpCalls).toHaveLength(3);
  });

  it('stays within the free limit on a display that is always on', async () => {
    const t = setup();
    await t.core.start();
    for (let i = 0; i < 24 * 60; i++) {
      await t.drive();
      later(60_000);
    }
    expect(t.core.httpCalls.length * 31).toBeLessThan(20_000 / 2);
  });

  it('keeps the last answer for a while when TomTom fails', async () => {
    const t = setup();
    await t.core.start();
    await t.drive();
    t.answer = { status: 503, body: '' };
    later(TIMING.dayMs);
    expect(await t.drive()).toMatchObject({ state: 'ok', note: expect.stringContaining('503') });
    later(TIMING.keepMs);
    expect(await t.drive()).toMatchObject({ state: 'waiting', drive: null });
    t.answer = json(answer());
    later(TIMING.retryMs);
    expect(await t.drive()).toMatchObject({ state: 'ok', note: null });
  });

  it('says when the key is refused, and tries a new one at once', async () => {
    const t = setup();
    t.answer = { status: 403, body: '<h1>Developer Inactive</h1>' };
    await t.core.start();
    expect(await t.drive()).toMatchObject({ state: 'waiting', note: expect.stringMatching(/key/) });
    expect(t.core.statuses.at(-1)).toMatchObject({ state: 'degraded' });
    later(60_000);
    await t.drive();
    expect(t.core.httpCalls).toHaveLength(1);
    t.answer = json(answer());
    await t.core.setSettings({ apiKey: 'other' });
    expect(await t.drive()).toMatchObject({ state: 'ok' });
    expect(t.core.statuses.at(-1)).toMatchObject({ state: 'up' });
  });

  it('waits when the limit is used up', async () => {
    const t = setup();
    t.answer = { status: 429, body: '' };
    await t.core.start();
    expect(await t.drive()).toMatchObject({ note: expect.stringMatching(/limit/) });
    later(TIMING.refusedMs - 1000);
    await t.drive();
    expect(t.core.httpCalls).toHaveLength(1);
  });

  it('asks nothing without a key or an address', async () => {
    const t = setup({ settings: {} });
    await t.core.start();
    expect(await t.drive()).toMatchObject({ state: 'key' });
    await expect(t.core.lookup('home', 'example')).rejects.toThrow(/key/);
    await t.core.setSettings({ apiKey: KEY });
    expect(await t.drive({ workLat: null })).toMatchObject({ state: 'places' });
    expect(t.core.httpCalls).toHaveLength(0);
  });
});

describe('gas', () => {
  it('shows what the car says, and warns when it does not reach there and back', async () => {
    const t = setup();
    await t.core.start();
    expect((await t.drive()).gas).toEqual({
      car: '2019 Fusion',
      percent: 62,
      range: { value: 284, unit: 'mi' },
      low: false,
      short: false,
    });
    t.service = () => ({ ...car, range: { value: 60, unit: 'km' } });
    expect((await t.drive()).gas).toMatchObject({ low: true, short: true });
    expect((await t.drive({ gas: false })).gas).toBeNull();
  });

  it('does without a car', async () => {
    const t = setup();
    await t.core.start();
    for (const service of [
      () => null,
      () => ({ name: 'x', fuel: null, range: null }),
      () => {
        throw new Error('The module is gone.');
      },
    ]) {
      t.service = service;
      expect(await t.drive()).toMatchObject({ state: 'ok', gas: null });
    }
  });
});

it('finds an address or a business and fills in where it is', async () => {
  const t = setup();
  t.answer = json({
    results: [
      {
        type: 'Point Address',
        address: {
          freeformAddress: '1 Example Street, Springfield, MI 49000',
          countrySubdivision: 'MI',
          country: 'United States',
        },
        position: { lat: 42.1, lon: -85.1 },
      },
      {
        type: 'POI',
        poi: { name: 'Example Works' },
        address: { freeformAddress: '2 Sample Avenue, Shelbyville, MI 49001' },
        position: { lat: 42.3, lon: -85.5 },
      },
      { type: 'Street', address: {} },
    ],
  });
  await t.core.start();
  expect(await t.core.lookup('work', '1 Example St/2, Springfield')).toEqual([
    {
      label: '1 Example Street, Springfield, MI 49000',
      detail: 'MI, United States',
      value: { work: '1 Example Street, Springfield, MI 49000', workLat: 42.1, workLon: -85.1 },
    },
    {
      label: 'Example Works, 2 Sample Avenue, Shelbyville, MI 49001',
      value: {
        work: 'Example Works, 2 Sample Avenue, Shelbyville, MI 49001',
        workLat: 42.3,
        workLon: -85.5,
      },
    },
  ]);
  expect(t.path().pathname).toBe('/search/2/search/1%20Example%20St%2F2%2C%20Springfield.json');
  expect(t.path().searchParams.get('typeahead')).toBe('true');
});

it('looks for addresses only when the key or its limit has no room for the full search', async () => {
  const t = setup({
    http: (url) =>
      url.includes('/search/2/geocode/')
        ? json({
            results: [
              { address: { freeformAddress: '1 Example Street' }, position: { lat: 1, lon: 2 } },
            ],
          })
        : json({}, 429),
  });
  await t.core.start();
  expect(await t.core.lookup('home', 'example')).toMatchObject([{ label: '1 Example Street' }]);
});

it('says why a search fails, on the page of the module too when it is the key', async () => {
  const t = setup();
  await t.core.start();
  t.answer = json({}, 400);
  await expect(t.core.lookup('home', 'example')).rejects.toThrow(/can't search/);
  expect(t.core.statuses.at(-1)).toMatchObject({ state: 'unknown' });
  t.answer = json({ detailedError: { code: 'Unauthorized' } }, 401);
  await expect(t.core.lookup('home', 'example')).rejects.toThrow(/doesn't accept the API key/);
  expect(t.core.statuses.at(-1)).toMatchObject({ state: 'degraded' });
  expect(JSON.stringify(t.core.logs)).not.toMatch(/example|secret-key/);
});

describe('the service other parts of Colony use', () => {
  const current = (t: ReturnType<typeof setup>) => t.core.service('commute', 'current');

  it('tells the drive of the widget, in the direction of the moment', async () => {
    const t = setup();
    await t.core.start();
    expect(await current(t)).toBeNull();
    await t.drive({ workName: 'Office' });
    expect(await current(t)).toEqual({
      to: 'Office',
      minutes: 34,
      usualMinutes: 28,
      at: new Date(START).toISOString(),
    });
    expect(t.core.httpCalls).toHaveLength(1);
    later(5 * 3_600_000);
    expect(await current(t)).toMatchObject({ to: 'Home' });
  });

  it('still knows it after a restart, and has nothing to say when TomTom fails', async () => {
    const t = setup();
    await t.core.start();
    await t.drive();
    await mod.onDisable!(undefined as never);
    await t.core.start();
    expect(await current(t)).toMatchObject({ to: 'Work' });
    t.answer = { status: 503, body: '' };
    later(TIMING.dayMs + TIMING.keepMs);
    expect(await current(t)).toBeNull();
  });

  it('stays with the first widget', async () => {
    const t = setup();
    await t.core.start();
    await t.drive();
    await mod.widgets!.drive!({ ...PLACES, workName: 'School' }, {
      sdk: t.core.sdk,
      widgetId: 'another',
    } as never);
    expect(await current(t)).toMatchObject({ to: 'Work' });
  });
});
