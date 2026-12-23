import { createFakeCore, type FakeHttpRequest, type FakeHttpResponse } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifest from '../manifest.json' with { type: 'json' };
import mod, { TIMING, type AccountData, type CarData } from './backend.ts';
import { redirectOk, SIGN_IN_MS } from './client.ts';
import { readingOf } from './reading.ts';

const REDIRECT = 'https://colony.example.com/m/ford/connect';
const START = Date.parse('2026-12-23T12:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

type Metrics = Record<string, unknown>;
/** The shape Ford's service answers with, for a gas car. */
const telemetry = (more: Metrics = {}, at = START - 12 * 60_000) => {
  const m = (value: unknown, extra = {}) => ({ updateTime: iso(at), value, ...extra });
  return {
    updateTime: iso(at),
    vehicleId: 'vehicle-id',
    vin: '3FA6P0H7XTEST0001',
    metrics: {
      fuelLevel: m(62.4),
      fuelRange: m(457),
      odometer: m(98_556),
      oilLifeRemaining: m(48),
      batteryStateOfCharge: m(86, { vehicleBattery: 'PRIMARY_BATTERY' }),
      batteryVoltage: m(12.4),
      ignitionStatus: m('OFF'),
      displaySystemOfMeasure: m('IMPERIAL'),
      doorLockStatus: [m('LOCKED', { vehicleDoor: 'ALL_DOORS' })],
      doorStatus: [
        m('CLOSED', { vehicleDoor: 'UNSPECIFIED_FRONT', vehicleOccupantRole: 'DRIVER' }),
        m('CLOSED', { vehicleDoor: 'REAR_LEFT' }),
      ],
      tirePressure: [
        m(234, { vehicleWheel: 'FRONT_LEFT', wheelPlacardFront: 234 }),
        m(234, { vehicleWheel: 'FRONT_RIGHT', wheelPlacardFront: 234 }),
        m(228, { vehicleWheel: 'REAR_LEFT', wheelPlacardRear: 234 }),
        m(234, { vehicleWheel: 'REAR_RIGHT', wheelPlacardRear: 234 }),
      ],
      tirePressureSystemStatus: [m('NORMAL_OPERATION')],
      position: m({ location: { lat: 12.3456, lon: 65.4321 } }),
      ...more,
    },
  };
};

type Answer = FakeHttpResponse | ((req: FakeHttpRequest) => FakeHttpResponse);
const json = (o: unknown, status = 200): FakeHttpResponse => ({ status, body: JSON.stringify(o) });
const idToken = (authTime: number) =>
  `x.${Buffer.from(JSON.stringify({ auth_time: authTime / 1000 })).toString('base64url')}.x`;

const T = 'GET /fcon-query/v1/telemetry';
const G = 'GET /fcon-query/v1/garage';
const TOKEN = 'POST /dah2vb2cprod.onmicrosoft.com/oauth2/v2.0/token';

/** Ford, answering by "METHOD /path"; tests replace answers as they go. */
function setup(settings = {}) {
  let issued = 0;
  const answers: Record<string, Answer> = {
    [TOKEN]: () =>
      json({
        access_token: `access-${++issued}`,
        refresh_token: `refresh-${issued}`,
        id_token: idToken(Date.now()),
        expires_in: 1200,
      }),
    [T]: () => json(telemetry()),
    [G]: json({ vin: 'VIN', modelName: 'Fusion', modelYear: '2019', color: 'VELOCITY BLUE' }),
  };
  const core = createFakeCore(mod, {
    manifest: manifest as never,
    settings,
    http: (req) => {
      const a = answers[`${req.method} ${new URL(req.url).pathname}`] ?? { status: 404 };
      return typeof a === 'function' ? a(req) : a;
    },
  });
  const calls = (key: string) =>
    core.httpCalls.filter((c) => `${c.method} ${new URL(c.url).pathname}` === key);
  const begin = async (more = {}) => {
    const r = (await core.action('connect', null, {
      clientId: 'client-id',
      clientSecret: 's3cret',
      redirectUri: REDIRECT,
      ...more,
    })) as { ok: boolean; message?: string; data: { url: string } };
    return r;
  };
  const query = async () => new URL((await begin()).data.url).searchParams;
  return {
    core,
    answers,
    calls,
    begin,
    query,
    car: (options = {}) => core.widget('car', options) as Promise<CarData>,
    account: () => core.page('account') as Promise<AccountData>,
    /** Let minutes pass, with the module's every-minute job running. */
    minutes: async (n: number) => {
      for (let i = 0; i < n; i++) {
        vi.setSystemTime(Date.now() + 60_000);
        await core.runSchedules();
      }
    },
    signIn: async () => {
      await core.start();
      const q = await query();
      return core.action('finish', null, { code: 'c0de', state: q.get('state')! });
    },
  };
}

beforeEach(() => void vi.useFakeTimers({ now: START, toFake: ['Date'] }));
afterEach(() => void vi.useRealTimers());

describe('signing in', () => {
  it('keeps the secrets encrypted and reads the car right away', async () => {
    const t = setup();
    await t.core.start();
    expect(await t.car()).toMatchObject({ state: 'setup' });
    const q = await t.query();
    expect(Object.fromEntries(q)).toMatchObject({
      response_type: 'code',
      client_id: 'client-id',
      redirect_uri: REDIRECT,
    });
    // Ford refuses a longer one.
    expect(q.get('state')).toHaveLength(16);
    const done = await t.core.action('finish', null, { code: 'c0de', state: q.get('state')! });
    expect(done).toEqual({ ok: true, message: 'Signed in, and the car answered.' });

    const sent = new URLSearchParams(t.calls(TOKEN)[0]!.body);
    expect(Object.fromEntries(sent)).toEqual({
      grant_type: 'authorization_code',
      client_id: 'client-id',
      client_secret: 's3cret',
      code: 'c0de',
      redirect_uri: REDIRECT,
    });
    expect(t.core.secrets.get('refresh')).toBe('refresh-1');
    const kept = JSON.stringify([...t.core.kv.values()]);
    expect(kept).not.toMatch(/s3cret|refresh-1|access-1/);
    expect(await t.account()).toMatchObject({
      connected: true,
      expired: false,
      problem: null,
      until: iso(START + SIGN_IN_MS),
    });
  });

  it('never keeps where the car is, or its VIN', async () => {
    const t = setup();
    await t.signIn();
    await t.minutes(2);
    const all = JSON.stringify([...t.core.kv.values(), await t.car(), t.core.logs]);
    expect(all).not.toMatch(/12\.3456|65\.4321|3FA6P0H7X|vehicle-id/);
  });

  it('refuses what is missing, another sign-in, an old one, and a second use', async () => {
    const t = setup();
    await t.core.start();
    expect(await t.begin({ clientSecret: '' })).toMatchObject({ ok: false });
    expect(await t.begin({ redirectUri: 'http://10.0.0.5/x' })).toMatchObject({ ok: false });
    const finish = (state: string) => t.core.action('finish', null, { code: 'c', state });
    const q = await t.query();
    expect(await finish('other')).toMatchObject({ ok: false });
    expect(await finish(q.get('state')!)).toMatchObject({ ok: true });
    expect(await finish(q.get('state')!)).toMatchObject({ ok: false });
    const late = await t.query();
    vi.setSystemTime(Date.now() + 31 * 60_000);
    expect(await finish(late.get('state')!)).toMatchObject({ ok: false });
  });

  it("says what Ford said when a sign-in fails, and leaves the one that's there alone", async () => {
    const t = setup();
    await t.signIn();
    const q = await t.query();
    t.answers[TOKEN] = json(
      { error: 'invalid_grant', error_description: 'AADB2C90085: internal error.\r\nTrace: 1' },
      400,
    );
    const r = await t.core.action('finish', null, { code: 'c', state: q.get('state')! });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('AADB2C90085') });
    expect((r as { message: string }).message).not.toContain('Trace');
    expect(t.core.secrets.get('refresh')).toBe('refresh-1');
    expect(await t.car()).toMatchObject({ state: 'ok' });
  });

  it('renews with the stored secret when it is left blank', async () => {
    const t = setup();
    await t.signIn();
    expect(await t.begin({ clientSecret: '' })).toMatchObject({ ok: true });
    expect(await t.begin({ clientSecret: '', clientId: 'another' })).toMatchObject({ ok: false });
  });

  it('knows which addresses Ford returns to', () => {
    expect(redirectOk('https://a.example.com/x')).toBe(true);
    expect(redirectOk('http://localhost:8765/colony')).toBe(true);
    expect(redirectOk('http://127.0.0.1:8765/colony')).toBe(false);
    expect(redirectOk('nope')).toBe(false);
  });
});

describe('reading the car', () => {
  it('shows gas and status in the units of the car, or the chosen ones', async () => {
    const t = setup();
    await t.signIn();
    await t.minutes(1);
    expect(await t.car()).toMatchObject({
      state: 'ok',
      name: '2019 Fusion',
      color: 'VELOCITY BLUE',
      fuel: { percent: 62, low: false },
      range: { value: 284, unit: 'mi' },
      odometer: { value: 61_240, unit: 'mi' },
      oil: { percent: 48, low: false },
      battery: { text: '86%', low: false },
      tiresLow: false,
      locked: true,
      open: [],
      engineOn: false,
      at: iso(START - 12 * 60_000),
      note: null,
    });
    expect((await t.car()).tires[0]).toEqual({
      wheel: 'FL',
      pressure: { value: 34, unit: 'psi' },
      low: false,
    });
    const metric = await t.car({ units: 'metric', doors: false });
    expect(metric).toMatchObject({ range: { value: 457, unit: 'km' }, locked: null, open: null });
    expect(metric.tires[0]!.pressure).toEqual({ value: 2.3, unit: 'bar' });
  });

  it('asks every ten minutes, never twice within a minute, and not for a board', async () => {
    const t = setup();
    await t.signIn();
    expect(t.calls(T)).toHaveLength(1);
    expect(t.calls(G)).toHaveLength(0);
    await t.minutes(1);
    expect(t.calls(G)).toHaveLength(1);
    for (let i = 0; i < 5; i++) await t.car();
    await t.minutes(8);
    expect(t.calls(T)).toHaveLength(1);
    await t.minutes(1);
    expect(t.calls(T)).toHaveLength(2);
    expect(t.calls(G)).toHaveLength(1);
    expect(t.core.metrics).toContainEqual(
      expect.objectContaining({ key: 'ford.fuel_percent', value: 62.4 }),
    );
  });

  it('copes with a car that reports little', async () => {
    const t = setup();
    t.answers[T] = json({ updateTime: iso(START), metrics: { odometer: { value: 1000 } } });
    await t.signIn();
    expect(await t.car()).toMatchObject({
      state: 'ok',
      fuel: null,
      range: null,
      oil: null,
      battery: null,
      tires: [],
      tiresLow: null,
      locked: null,
      open: null,
    });
    t.answers[T] = json({ metrics: {} });
    await t.minutes(10);
    expect(await t.account()).toMatchObject({ problem: expect.stringContaining('no readings') });
    // What was read before stays.
    expect(await t.car()).toMatchObject({ state: 'ok', note: null });
  });

  it('ignores a mileage that goes back and a tank over full', () => {
    const first = readingOf(telemetry(), null)!;
    const next = readingOf(
      telemetry({ odometer: { value: 0 }, fuelLevel: { value: 103 } }),
      first,
    )!;
    expect(next).toMatchObject({ odometerKm: 98_556, fuel: 100 });
  });

  it('only says the engine is on while that is fresh', async () => {
    const t = setup();
    t.answers[T] = json(telemetry({ ignitionStatus: { value: 'ON', updateTime: iso(START) } }));
    await t.signIn();
    expect(await t.car()).toMatchObject({ engineOn: true });
    vi.setSystemTime(START + TIMING.engineMs);
    expect(await t.car()).toMatchObject({ engineOn: false });
  });

  it('keeps the last reading over a restart', async () => {
    const t = setup();
    await t.signIn();
    await t.minutes(1);
    await mod.onDisable!(undefined as never);
    expect(await t.car()).toMatchObject({ state: 'waiting' });
    await t.core.start();
    expect(await t.car()).toMatchObject({ state: 'ok', name: '2019 Fusion' });
  });
});

describe('needs attention', () => {
  const lines = async (metrics: Metrics, settings = {}) => {
    const t = setup(settings);
    t.answers[T] = json(telemetry(metrics));
    await t.signIn();
    await t.minutes(1);
    return mod.attention!({ sdk: t.core.sdk, integrations: [] } as never);
  };

  it('is quiet when all is well', async () => {
    expect(await lines({})).toEqual([]);
  });

  it('lists low gas, tires, oil, battery and warning lights', async () => {
    const found = await lines({
      fuelLevel: { value: 9 },
      fuelRange: { value: 64 },
      oilLifeRemaining: { value: 5 },
      batteryStateOfCharge: { value: 30 },
      tirePressure: [{ value: 150, vehicleWheel: 'REAR_LEFT', wheelPlacardRear: 234 }],
      indicators: { checkEngineLight: { value: true }, washerFluidLow: { value: false } },
    });
    expect(found).toEqual([
      expect.objectContaining({
        key: 'fuel',
        title: '2019 Fusion: gas is at 9%',
        detail: 'About 40 mi left',
      }),
      expect.objectContaining({ key: 'tires', detail: 'Rear left' }),
      expect.objectContaining({ key: 'oil' }),
      expect.objectContaining({ key: 'battery' }),
      expect.objectContaining({ key: 'warnings', detail: 'Check engine light' }),
    ]);
  });

  it('tells other modules about gas and problems, not about locks', async () => {
    const t = setup();
    expect(await t.core.service('ford-car', 'summary')).toBeNull();
    t.answers[T] = json(telemetry({ fuelLevel: { updateTime: iso(START), value: 9 } }));
    await t.signIn();
    expect(await t.core.service('ford-car', 'summary')).toEqual({
      name: 'Your Ford',
      color: '',
      fuel: { percent: 9, low: true },
      range: { value: 284, unit: 'mi' },
      problems: ['gas is at 9%'],
      at: expect.any(String) as string,
    });
  });

  it('goes by the level in the settings', async () => {
    const at20 = { fuelLevel: { value: 20 } };
    expect(await lines(at20)).toEqual([]);
    expect(await lines(at20, { lowFuel: 25 })).toHaveLength(1);
  });
});

describe('when Ford has trouble', () => {
  const refuse = json({ error: 'invalid_grant', error_description: 'AADB2C90085: no' }, 400);

  it('sits out an outage of the sign-in without asking for a new one', async () => {
    const t = setup();
    await t.signIn();
    const fine = t.answers[TOKEN]!;
    t.answers[TOKEN] = refuse;
    await t.minutes(90);
    expect(await t.car()).toMatchObject({
      state: 'ok',
      expired: false,
      note: expect.stringContaining('Last read'),
    });
    expect(t.core.notifications).toHaveLength(0);
    t.answers[TOKEN] = fine;
    await t.minutes(10);
    expect(await t.car()).toMatchObject({ expired: false, note: null });
    expect(await t.core.kv.get('account')).not.toHaveProperty('refusedSince');
  });

  it('asks for a new sign-in once when it stays refused, and recovers by itself', async () => {
    const t = setup();
    await t.signIn();
    const fine = t.answers[TOKEN]!;
    t.answers[TOKEN] = refuse;
    await t.minutes(8 * 60);
    expect(await t.car()).toMatchObject({ state: 'ok', expired: true });
    expect(t.core.notifications).toHaveLength(1);
    expect(t.core.statuses.at(-1)).toMatchObject({ state: 'degraded' });
    const before = t.calls(TOKEN).length;
    await t.minutes(120);
    expect(t.calls(TOKEN).length - before).toBe(2);
    t.answers[TOKEN] = fine;
    await t.minutes(60);
    expect(await t.car()).toMatchObject({ expired: false });
    expect(t.core.statuses.at(-1)).toMatchObject({ state: 'up' });
  });

  it('waits as long as Ford asks', async () => {
    const t = setup();
    await t.signIn();
    t.answers[T] = { status: 429, body: '', headers: { 'retry-after': '1500' } };
    await t.minutes(10);
    const asked = t.calls(T).length;
    await t.minutes(20);
    expect(t.calls(T)).toHaveLength(asked);
    await t.minutes(10);
    expect(t.calls(T)).toHaveLength(asked + 1);
  });

  it('renews the access token, and keeps the refresh token Ford replaces', async () => {
    const t = setup();
    await t.signIn();
    await t.minutes(20);
    expect(t.calls(TOKEN)).toHaveLength(2);
    expect(t.core.secrets.get('refresh')).toBe('refresh-2');
  });

  it('reminds two weeks before the year is over, once', async () => {
    const t = setup();
    await t.signIn();
    vi.setSystemTime(START + SIGN_IN_MS - TIMING.remindMs + 1000);
    await t.core.runSchedules();
    await t.core.runSchedules();
    expect(t.core.notifications.map((n) => n.title)).toEqual(['Your Ford sign-in ends soon']);
  });
});

it('forgets everything when disconnected', async () => {
  const t = setup();
  await t.signIn();
  await t.minutes(1);
  expect(await t.core.action('disconnect', null, {})).toMatchObject({ ok: true });
  expect(t.core.kv.size).toBe(0);
  expect(t.core.secrets.size).toBe(0);
  expect(await t.car()).toMatchObject({ state: 'setup' });
});
