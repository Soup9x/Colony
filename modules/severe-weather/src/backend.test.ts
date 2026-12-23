import { createFakeCore, type FakeHttpHandler } from '@colony/sdk/testing';
import type { Json, Manifest } from '@colony/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifest from '../manifest.json' with { type: 'json' };
import module, { type AlertsData } from './backend.ts';
import { alertsOf } from './nws.ts';

const NOW = Date.parse('2026-07-12T22:12:00Z');
const PLACE = { place: 'Springfield, Illinois', latitude: 39.8, longitude: -89.65 };

/** An alert as api.weather.gov sends it. */
function feature(over: Record<string, unknown> = {}, vtec = 'NEW.KILX.SV.W.0045') {
  const { parameters, ...rest } = over as { parameters?: object };
  return {
    type: 'Feature',
    properties: {
      id: `urn:oid:2.49.0.1.840.0.${Math.random()}`,
      areaDesc: 'Sangamon, IL',
      references: [],
      sent: '2026-07-12T17:10:00-05:00',
      effective: '2026-07-12T17:10:00-05:00',
      onset: '2026-07-12T17:10:00-05:00',
      expires: '2026-07-12T17:45:00-05:00',
      ends: '2026-07-12T17:45:00-05:00',
      status: 'Actual',
      messageType: 'Alert',
      severity: 'Severe',
      event: 'Severe Thunderstorm Warning',
      senderName: 'NWS Lincoln IL',
      headline: 'Severe Thunderstorm Warning issued July 12 at 5:10PM CDT',
      description:
        'At 510 PM CDT, a severe thunderstorm was located near Springfield, moving\neast at 35 mph.\n\nHAZARD...60 mph wind gusts and quarter size hail.\n\nSOURCE...Radar indicated.\n\nIMPACT...Expect wind damage to roofs, siding,\nand trees.',
      instruction: 'Move to an interior room on the\nlowest floor of a building.',
      parameters: {
        VTEC: vtec ? [`/O.${vtec}.260712T2210Z-260712T2245Z/`] : undefined,
        ...parameters,
      },
      ...rest,
    },
  };
}
const watch = () =>
  feature(
    {
      event: 'Flood Watch',
      onset: '2026-07-13T01:00:00Z',
      expires: '2026-07-13T02:00:00Z',
      ends: '2026-07-13T12:00:00Z',
      description:
        '* WHAT...Flooding caused by excessive\nrainfall is possible.\n\n* WHERE...Here.',
    },
    'NEW.KILX.FA.A.0003',
  );
const advisory = () =>
  feature({ event: 'Heat Advisory', severity: 'Moderate' }, 'NEW.KILX.HT.Y.0002');

let answer: unknown[] | Error;
const http: FakeHttpHandler = ({ url }) => {
  if (url.startsWith('https://geocoding-api.open-meteo.com/'))
    return {
      body: JSON.stringify({
        results: [
          { name: 'Springfield', latitude: -30.5, longitude: 25.1, country_code: 'ZA' },
          {
            name: 'Springfield',
            latitude: 37.2,
            longitude: -93.3,
            country_code: 'US',
            admin1: 'Missouri',
          },
          {
            name: 'Springfield',
            latitude: 39.80172,
            longitude: -89.64371,
            country_code: 'US',
            admin1: 'Illinois',
            admin2: 'Sangamon',
          },
        ],
      }),
    };
  if (answer instanceof Error) throw answer;
  return { body: JSON.stringify({ type: 'FeatureCollection', features: answer }) };
};
const make = (settings: Record<string, Json> = PLACE) =>
  createFakeCore(module, { manifest: manifest as unknown as Partial<Manifest>, settings, http });
async function started(settings?: Record<string, Json>) {
  const core = make(settings);
  await core.start();
  await vi.advanceTimersByTimeAsync(0);
  return core;
}
const alerts = async (core: ReturnType<typeof make>) =>
  (await core.widget('alerts')) as unknown as AlertsData;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  answer = [];
});
afterEach(() => vi.useRealTimers());

describe('reading alerts', () => {
  it('shows what matters, worst first', () => {
    const got = alertsOf({ features: [advisory(), watch(), feature()] }, NOW);
    expect(got.map((a) => [a.event, a.kind, a.severity, a.hazard])).toEqual([
      ['Severe Thunderstorm Warning', 'warning', 'critical', 'storm'],
      ['Flood Watch', 'watch', 'warning', 'flood'],
      ['Heat Advisory', 'advisory', 'warning', 'heat'],
    ]);
    expect(got[0]).toMatchObject({
      key: 'KILX.SV.W.0045.2026',
      ends: '2026-07-12T22:45:00.000Z',
      summary:
        '60 mph wind gusts and quarter size hail. Expect wind damage to roofs, siding, and trees.',
      instruction: 'Move to an interior room on the lowest floor of a building.',
    });
    expect(got[1]).toMatchObject({
      summary: 'Flooding caused by excessive rainfall is possible.',
      // When the event ends, not when its message has to be renewed.
      ends: '2026-07-13T12:00:00.000Z',
    });
  });

  it('leaves out tests, cancelled and ended ones', () => {
    const features = [
      feature({ status: 'Test' }),
      feature({ messageType: 'Cancel' }),
      feature({}, 'CAN.KILX.SV.W.0045'),
      feature({ ends: '2026-07-12T22:00:00Z' }),
    ];
    expect(alertsOf({ features }, NOW)).toEqual([]);
  });

  it('keeps its key over updates, with and without an event number', () => {
    const [a] = alertsOf({ features: [feature({}, 'CON.KILX.SV.W.0045')] }, NOW);
    expect(a!.key).toBe('KILX.SV.W.0045.2026');
    const references = [
      { identifier: 'second', sent: '2026-07-12T21:00:00Z' },
      { identifier: 'first', sent: '2026-07-12T20:00:00Z' },
    ];
    const [b] = alertsOf(
      { features: [feature({ event: 'Special Weather Statement', references }, '')] },
      NOW,
    );
    expect(b).toMatchObject({ key: 'first', kind: 'advisory' });
  });

  it('follows an upgrade in one message to the new event', () => {
    const f = feature({
      event: 'Winter Storm Warning',
      parameters: {
        VTEC: [
          '/O.UPG.KGRR.WS.A.0001.261224T0000Z-261225T0000Z/',
          '/O.NEW.KGRR.WS.W.0002.261224T0000Z-261225T0000Z/',
        ],
      },
    });
    expect(alertsOf({ features: [f] }, NOW)[0]).toMatchObject({
      key: 'KGRR.WS.W.0002.2026',
      kind: 'warning',
      hazard: 'winter',
    });
  });

  it('turns capitals into a sentence', () => {
    const parameters = {
      NWSheadline: ['...GALE WARNING UNTIL 6 PM...\n...HEAVY SPRAY TONIGHT...'],
    };
    const f = feature({ event: 'Gale Warning', description: 'TODAY...Wind.', parameters }, '');
    expect(alertsOf({ features: [f] }, NOW)[0]!.summary).toBe(
      'Gale warning until 6 pm, heavy spray tonight',
    );
  });

  it('knows "until further notice" from a message that expires', () => {
    const f = feature({
      event: 'Flood Warning',
      ends: null,
      parameters: { VTEC: ['/O.CON.KILX.FL.W.0011.000000T0000Z-000000T0000Z/'] },
    });
    expect(alertsOf({ features: [f] }, NOW)[0]!.ends).toBeNull();
  });
});

describe('the module', () => {
  it('asks for the place and shows it on the board', async () => {
    answer = [feature()];
    const core = await started();
    expect(core.httpCalls.map((c) => c.url)).toEqual([
      'https://api.weather.gov/alerts/active?point=39.8,-89.65',
    ]);
    const d = await alerts(core);
    expect(d).toMatchObject({ place: 'Springfield, Illinois', problem: null, old: false });
    expect(d.alerts).toHaveLength(1);
    // Nothing about where home is reaches a board.
    expect(JSON.stringify(d)).not.toContain('39.8');
    expect(core.statuses).toEqual([{ state: 'up', subject: 'module:severe-weather' }]);
  });

  it('does nothing without a place', async () => {
    const core = await started({});
    expect(core.httpCalls).toEqual([]);
    expect(await core.attention()).toEqual([]);
    expect((await alerts(core)).place).toBeNull();
  });

  it('finds a place that was typed but not picked, by state too', async () => {
    const core = await started({ place: 'Springfield, IL' });
    expect(core.httpCalls.at(-1)!.url).toContain('point=39.8017,-89.6437');
    const hits = await core.lookup('place', 'springfield');
    expect(hits.map((h) => h.label)).toEqual(['Springfield, Missouri', 'Springfield, Illinois']);
    expect(hits[1]!.value).toEqual({
      place: 'Springfield, Illinois',
      latitude: 39.8017,
      longitude: -89.6437,
    });
  });

  it('says so when the place is unknown', async () => {
    const core = await started({ place: 'Springfield, Norway' });
    expect((await alerts(core)).problem).toContain(`There's no "Springfield, Norway"`);
  });

  it('says so when the Weather Service does not cover the place', async () => {
    const core = createFakeCore(module, {
      manifest: manifest as unknown as Partial<Manifest>,
      settings: { place: 'Oslo', latitude: 59.9, longitude: 10.7 },
      http: () => ({
        status: 400,
        body: '{"detail":"Parameter \\"point\\" is invalid: out of bounds"}',
      }),
    });
    await core.start();
    await vi.advanceTimersByTimeAsync(0);
    expect((await alerts(core)).problem).toContain('outside the area');
  });

  it('lists warnings and watches in Needs attention, or what was chosen', async () => {
    answer = [feature(), watch(), advisory()];
    const core = await started();
    const items = await core.attention();
    expect(items).toEqual([
      {
        key: 'KILX.SV.W.0045.2026',
        title: 'Severe Thunderstorm Warning until 22:45',
        detail: expect.stringContaining('60 mph'),
        severity: 'critical',
        since: '2026-07-12T22:10:00.000Z',
        href: '/m/severe-weather/alerts',
      },
      expect.objectContaining({
        severity: 'warning',
        title: expect.stringMatching(/^Flood Watch from .+ until /),
      }),
    ]);
    core.setSettings({ ...PLACE, attentionFor: 'all' });
    expect(await core.attention()).toHaveLength(3);
    core.setSettings({ ...PLACE, attentionFor: 'none' });
    expect(await core.attention()).toEqual([]);
  });

  it('notifies once per warning, and again when it gets worse', async () => {
    answer = [feature(), watch()];
    const core = await started();
    expect(core.notifications).toHaveLength(1);
    expect(core.notifications[0]).toMatchObject({
      title: 'Severe Thunderstorm Warning until 22:45',
      severity: 'critical',
      link: '/m/severe-weather/alerts',
    });
    answer = [feature({}, 'CON.KILX.SV.W.0045')];
    await core.runSchedules('read');
    // A restart doesn't forget.
    await core.start({ installed: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(core.notifications).toHaveLength(1);
    answer = [
      feature({ parameters: { thunderstormDamageThreat: ['DESTRUCTIVE'] } }, 'CON.KILX.SV.W.0045'),
    ];
    await core.runSchedules('read');
    await core.runSchedules('read');
    expect(core.notifications).toHaveLength(2);
  });

  it("doesn't call it quiet when it can't check", async () => {
    answer = new Error('no route');
    const core = await started();
    await expect(core.attention()).rejects.toThrow('no route');
    expect(core.statuses).toEqual([]);
    vi.setSystemTime(NOW + 11 * 60_000);
    await core.runSchedules('read');
    expect(core.statuses.at(-1)).toMatchObject({ state: 'degraded' });
    // The status says it now.
    expect(await core.attention()).toEqual([]);
    expect(await alerts(core)).toMatchObject({ old: true, problem: 'no route' });
    answer = [];
    await core.runSchedules('read');
    expect(core.statuses.at(-1)).toMatchObject({ state: 'up' });
    expect(await alerts(core)).toMatchObject({ old: false, problem: null });
  });

  it('drops a warning when it ends, also while the service is away', async () => {
    answer = [feature()];
    const core = await started();
    answer = new Error('no route');
    vi.setSystemTime(NOW + 34 * 60_000);
    expect(await core.attention()).toEqual([]);
    expect((await alerts(core)).alerts).toEqual([]);
  });

  it('reads again at once for another place, and never shows the old one there', async () => {
    answer = [feature()];
    const core = await started();
    answer = [];
    core.setSettings({ place: 'Elsewhere', latitude: 40, longitude: -90 });
    expect(await alerts(core)).toMatchObject({ place: 'Elsewhere', alerts: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(core.httpCalls.at(-1)!.url).toContain('point=40,-90');
    expect(await core.attention()).toEqual([]);
  });
});
