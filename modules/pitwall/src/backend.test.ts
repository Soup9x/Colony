import { readFileSync } from 'node:fs';
import type { Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpRequest } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import module, { type StandingsData, type WeekendData } from './backend.ts';
import { tokenOf, weatherOf } from './pitwall.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const TOKEN = 'kiosk-token-for-tests-0123456789';
const integration = (over: Partial<WidgetIntegration> = {}): WidgetIntegration => ({
  id: 1,
  type: 'pitwall.server',
  name: 'Pitwall',
  config: { url: 'http://pitwall.lan:8080/' },
  secrets: { kioskLink: `https://f1.example.com/kiosk?token=${TOKEN}&rotate=1` },
  ...over,
});

const row = (pos: number, code: string, over = {}) => ({
  pos,
  code,
  name: `Driver ${code}`,
  team: 'Team',
  color: '#FF8000',
  points: 100 - pos * 10,
  gap: pos * 10 - 10,
  change: 0,
  followed: false,
  ...over,
});
/** As Pitwall's /kiosk/data answers. */
const kiosk = (over = {}) => ({
  generated_at: '2025-10-24T12:00:00+00:00',
  tz: 'America/New_York',
  weekend: true,
  held: null,
  next: {
    event: 'Mexico City Grand Prix',
    session: 'Practice 1',
    start: '2025-10-24T18:30:00+00:00',
    end: '2025-10-24T19:30:00+00:00',
    when: 'Fri 24 Oct, 2:30 PM',
    track: 'Fri 24 Oct, 12:30 PM',
    forecast: '☀️ 22 °C / 72 °F · 10% rain',
  },
  event: {
    name: 'Mexico City Grand Prix',
    season: 2025,
    round: 4,
    place: 'Mexico City, Mexico',
    sprint: false,
  },
  timeline: [
    { label: 'FP1', state: 'next', marker: '▶', when: '', start: '2025-10-24T18:30:00+00:00' },
    { label: 'Race', state: 'later', marker: '', when: 'TBC', start: null },
  ],
  weather: [{ label: 'FP1', text: '☀️ 22 °C / 72 °F · 10% rain' }],
  tyres: { hard: 'C2', medium: 'C4', soft: 'C5' },
  penalties: [{ driver: 'Max Verstappen', text: 'back of the grid' }],
  drivers: [row(1, 'NOR', { followed: true }), row(2, 'PIA', { change: -1 })],
  constructors: [
    row(1, 'MCL', { name: 'Team', team: null }),
    row(2, 'FER', { name: 'Ferrari', team: null }),
  ],
  round: 3,
  trivia: [],
  ...over,
});

let answer: { status: number; body: string };
let calls: FakeHttpRequest[];
const start = async () => {
  const core = createFakeCore(module, {
    manifest,
    integrationHosts: ['pitwall.lan:8080'],
    http: (req) => {
      calls.push(req);
      return answer;
    },
  });
  await core.start();
  return core;
};
const says = (body: unknown, status = 200) => ({ status, body: JSON.stringify(body) });
const test = async (i = integration()) =>
  (await start()).integrationTest('server', i.config, i.secrets);

beforeEach(() => {
  calls = [];
  answer = says(kiosk());
});

describe('kiosk link', () => {
  it('takes the whole link or only its token', () => {
    expect(tokenOf(` http://x:8080/kiosk?token=${TOKEN} `)).toBe(TOKEN);
    expect(tokenOf(`http://x/kiosk?layout=portrait&token=${TOKEN}&interval=30`)).toBe(TOKEN);
    expect(tokenOf(TOKEN)).toBe(TOKEN);
    expect(tokenOf('http://x:8080/kiosk')).toBeNull();
    expect(tokenOf('')).toBeNull();
  });
});

describe('weather', () => {
  it('reads either unit, or only one of temperature and rain', () => {
    expect(weatherOf('⛅ 50 °F · 0% rain')).toEqual({ icon: '⛅', celsius: 10, rain: 0 });
    expect(weatherOf('-3 °C')).toEqual({ icon: '', celsius: -3, rain: null });
    expect(weatherOf('🌧️ · 80% rain')).toMatchObject({ celsius: null, rain: 80 });
    expect(weatherOf('')).toBeNull();
  });
});

describe('race weekend', () => {
  it('reads the sessions with their weather, tires and penalties', async () => {
    const d = (await (await start()).widget('weekend', {}, integration())) as WeekendData;
    expect(calls[0]!.url).toBe(`http://pitwall.lan:8080/kiosk/data?token=${TOKEN}`);
    expect(d.next).toEqual({
      event: 'Mexico City Grand Prix',
      session: 'Practice 1',
      start: '2025-10-24T18:30:00+00:00',
      forecast: { icon: '☀️', celsius: 22, rain: 10 },
    });
    expect(d.sessions).toEqual([
      {
        label: 'FP1',
        state: 'next',
        start: '2025-10-24T18:30:00+00:00',
        weather: { icon: '☀️', celsius: 22, rain: 10 },
      },
      { label: 'Race', state: 'later', start: null, weather: null },
    ]);
    expect(d.tires).toEqual({ hard: 'C2', medium: 'C4', soft: 'C5' });
    expect(d.penalties).toEqual([{ driver: 'Max Verstappen', text: 'back of the grid' }]);
    expect(JSON.stringify(d)).not.toContain(TOKEN);
  });

  it('copes with a season that is over', async () => {
    answer = says(kiosk({ next: null, event: null, timeline: [], weather: [], tyres: null }));
    const d = (await (await start()).widget('weekend', {}, integration())) as WeekendData;
    expect(d).toMatchObject({ event: null, next: null, sessions: [], tires: null });
  });
});

describe('standings', () => {
  const standings = async (options = {}) =>
    (await (await start()).widget('standings', options, integration())) as StandingsData;

  it('gives drivers and teams, or one of them', async () => {
    const d = await standings();
    expect(d.after).toBe('After round 3');
    expect(d.drivers!.map((r) => [r.code, r.change, r.followed])).toEqual([
      ['NOR', 0, true],
      ['PIA', -1, false],
    ]);
    // The team of a driver who is followed.
    expect(d.teams!.map((r) => r.followed)).toEqual([true, false]);
    expect((await standings({ show: 'drivers' })).teams).toBeNull();
    expect((await standings({ show: 'teams' })).drivers).toBeNull();
  });

  it('says when they are last season’s', async () => {
    const event = { name: 'Bahrain Grand Prix', season: 2027, round: 1, place: '', sprint: false };
    answer = says(kiosk({ round: 24, event }));
    expect((await standings()).after).toBe('2026 season, after round 24');
  });

  it('passes on that spoiler mode holds them back', async () => {
    answer = says(kiosk({ held: 'Mexico City Grand Prix', drivers: [], constructors: [] }));
    expect(await standings()).toMatchObject({ held: 'Mexico City Grand Prix', drivers: [] });
  });

  it('leaves out rows and colors it can’t use', async () => {
    answer = says(kiosk({ drivers: [row(1, 'NOR', { color: 'red;x' }), { pos: 2 }, null] }));
    const { drivers } = await standings();
    expect(drivers).toHaveLength(1);
    expect(drivers![0]!.color).toBeNull();
  });
});

describe('asking Pitwall', () => {
  it('asks once for both widgets, and again after a failure', async () => {
    const core = await start();
    answer = says({}, 500);
    await expect(core.widget('weekend', {}, integration())).rejects.toThrow(/HTTP 500/);
    answer = says(kiosk());
    await core.widget('weekend', {}, integration());
    await core.widget('standings', {}, integration());
    expect(calls).toHaveLength(2);
  });

  it('tests the connection', async () => {
    expect(await test()).toEqual({
      state: 'up',
      reason: 'Next: Practice 1, Mexico City Grand Prix.',
    });
    answer = says(kiosk({ next: null, held: 'Abu Dhabi Grand Prix' }));
    expect((await test()).reason).toBe(
      'Connected. No sessions are scheduled. Spoiler mode holds back Abu Dhabi Grand Prix.',
    );
  });

  it('says what is wrong', async () => {
    answer = says({ detail: 'Not Found' }, 404);
    expect(await test()).toMatchObject({
      state: 'down',
      reason: expect.stringMatching(/doesn’t know this kiosk link/),
    });
    answer = { status: 200, body: '<html>Sign in</html>' };
    expect(await test()).toMatchObject({
      state: 'down',
      reason: expect.stringMatching(/Something other than Pitwall/),
    });
    expect(await test(integration({ secrets: { kioskLink: 'http://x/kiosk' } }))).toMatchObject({
      state: 'down',
      reason: expect.stringMatching(/isn’t a kiosk link/),
    });
  });
});

describe('events for automations', () => {
  afterEach(() => vi.useRealTimers());

  it('says once that a session starts, and 15 minutes before', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2025-10-24T18:00:00Z') });
    const core = await start();
    const i = integration();
    await core.integrationTest('server', i.config, i.secrets);
    const at = async (time: string) => {
      vi.setSystemTime(new Date(`2025-10-24T${time}Z`));
      await core.runSchedules();
      return core.published.splice(0).map((e) => [e.type, e.payload]);
    };
    const race = { session: 'FP1', event: 'Mexico City Grand Prix' };
    expect(await at('18:14:50')).toEqual([]);
    expect(await at('18:15:05')).toEqual([['session.soon', race]]);
    expect(await at('18:29:50')).toEqual([]);
    expect(await at('18:30:05')).toEqual([['session.started', race]]);
    expect(await at('18:30:20')).toEqual([]);
  });

  it('leaves out one that was cancelled', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2025-10-24T18:20:00Z') });
    const [fp1] = kiosk().timeline;
    answer = says(kiosk({ timeline: [{ ...fp1, state: 'cancelled' }] }));
    const core = await start();
    const i = integration();
    await core.integrationTest('server', i.config, i.secrets);
    vi.setSystemTime(new Date('2025-10-24T18:31:00Z'));
    await core.runSchedules();
    expect(core.published).toEqual([]);
  });
});
