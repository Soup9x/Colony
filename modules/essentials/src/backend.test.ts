import type { Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import manifestJson from '../manifest.json' with { type: 'json' };
import mod from './backend.ts';

// JSON imports widen literals (colonyApi: number); the manifest is checked when packed.
const manifest = manifestJson as Manifest;

describe('essentials', () => {
  it('geocodes a place once, then reads the forecast', async () => {
    const urls: string[] = [];
    const core = createFakeCore(mod, {
      manifest,
      http: ({ url }) => {
        urls.push(url);
        if (url.includes('geocoding'))
          return {
            status: 200,
            body: JSON.stringify({
              results: [{ name: 'Bergen', latitude: 60.39, longitude: 5.32 }],
            }),
          };
        return {
          status: 200,
          body: JSON.stringify({
            current: {
              temperature_2m: 7.5,
              apparent_temperature: 4,
              weather_code: 61,
              is_day: 1,
              wind_speed_10m: 20,
              relative_humidity_2m: 90,
            },
            daily: {
              time: ['2026-01-05', '2026-01-06'],
              weather_code: [3, 71],
              temperature_2m_max: [8, 2],
              temperature_2m_min: [3, -1],
            },
          }),
        };
      },
    });
    const opts = { place: 'Bergen, Norway', days: 2 };
    const data = await core.widget('weather', opts);
    expect(data).toMatchObject({
      place: 'Bergen',
      current: { tempC: 7.5, sky: 'rain', text: 'Rain', isDay: true },
      days: [
        { date: '2026-01-05', sky: 'cloudy', maxC: 8, minC: 3 },
        { date: '2026-01-06', sky: 'snow' },
      ],
    });
    await core.widget('weather', opts);
    expect(urls.filter((u) => u.includes('geocoding'))).toHaveLength(1);
    expect(urls[1]).toContain('latitude=60.3900');
  });

  it('finds a place by city or ZIP and keeps a western (negative) longitude', async () => {
    const urls: string[] = [];
    const core = createFakeCore(mod, {
      manifest,
      http: ({ url }) => {
        urls.push(url);
        if (url.includes('geocoding'))
          return {
            status: 200,
            body: JSON.stringify({
              results: [
                {
                  name: 'North Muskegon',
                  latitude: 43.25612,
                  longitude: -86.26757,
                  country: 'United States',
                  country_code: 'US',
                  admin1: 'Michigan',
                  postcodes: ['49445'],
                },
              ],
            }),
          };
        return {
          status: 200,
          body: JSON.stringify({
            current: { temperature_2m: -2, weather_code: 71, is_day: 0 },
            daily: { time: [], weather_code: [], temperature_2m_max: [], temperature_2m_min: [] },
          }),
        };
      },
    });
    expect(await core.lookup('place', 'x')).toEqual([]); // too short to search
    const [hit] = await core.lookup('place', '49445');
    expect(urls[0]).toContain('name=49445');
    expect(hit).toEqual({
      label: 'North Muskegon, Michigan, US',
      detail: 'United States · 43.26, -86.27 · 49445',
      value: { place: 'North Muskegon, Michigan, US', latitude: 43.2561, longitude: -86.2676 },
    });

    // What the settings dialog saves when that result is picked: the name is shown, and the
    // forecast is asked for west of Greenwich, without geocoding again.
    const data = await core.widget('weather', { ...hit!.value, days: 0 });
    expect(data).toMatchObject({ place: 'North Muskegon, Michigan, US' });
    expect(urls.at(-1)).toContain('latitude=43.2561');
    expect(urls.at(-1)).toContain('longitude=-86.2676');
    expect(urls.filter((u) => u.includes('geocoding'))).toHaveLength(1);
  });

  it('fetches feeds and calendars only from the addresses in the widget options', async () => {
    const core = createFakeCore(mod, {
      manifest,
      http: ({ url }) =>
        url.endsWith('.ics')
          ? { status: 200, body: 'BEGIN:VCALENDAR\r\nX-WR-CALNAME:Home\r\nEND:VCALENDAR' }
          : {
              status: 200,
              body: '<rss><channel><title>T</title><item><title>A</title></item></channel></rss>',
            },
    });
    expect(await core.widget('rss', { url: 'https://news.example.com/rss' })).toMatchObject({
      title: 'T',
      items: [{ title: 'A' }],
    });
    expect(await core.widget('calendar', { url: 'http://cal.lan:5232/home.ics' })).toEqual({
      name: 'Home',
      events: [],
    });
    await expect(core.widget('rss', { url: 'nope' })).rejects.toThrow('feed address');
  });

  it("reads calendar times that name no zone in Colony's time zone", async () => {
    const core = createFakeCore(mod, {
      manifest,
      prefs: { timezone: 'Asia/Tokyo' },
      http: () => ({
        status: 200,
        body: [
          'BEGIN:VCALENDAR',
          'BEGIN:VEVENT',
          'UID:a',
          'DTSTART:20200101T090000',
          'RRULE:FREQ=DAILY',
          'SUMMARY:Breakfast',
          'END:VEVENT',
          'END:VCALENDAR',
        ].join('\r\n'),
      }),
    });
    const data = (await core.widget('calendar', { url: 'https://cal.example.com/a.ics' })) as {
      events: { start: string }[];
    };
    expect(data.events.length).toBeGreaterThan(0);
    // 09:00 in Tokyo is midnight UTC.
    for (const e of data.events) expect(e.start.slice(11, 16)).toBe('00:00');
  });

  it('keeps notes edited on the board, starting from the configured text', async () => {
    const core = createFakeCore(mod, { manifest });
    expect(await core.widget('note', { text: '# Hi' })).toEqual({ text: '# Hi', updatedAt: null });
    const r = await core.action('save-note', null, { widgetId: 'test-widget', text: '- [x] done' });
    expect(r).toMatchObject({ ok: true });
    expect(await core.widget('note', { text: '# Hi' })).toMatchObject({ text: '- [x] done' });
  });

  it('serves fixtures in mock mode', async () => {
    const core = createFakeCore(mod, { manifest, mock: true });
    expect(await core.widget('weather', {})).toMatchObject({ place: 'Oslo' });
    expect(await core.widget('rss', {})).toMatchObject({ title: 'Example news' });
  });

  describe('the weather service', () => {
    const NOW = Date.parse('2026-12-23T12:20:00Z');
    /** Open-Meteo's answer for a place five hours behind UTC. */
    const answer = {
      utc_offset_seconds: -18_000,
      current: { temperature_2m: 4, apparent_temperature: 1, weather_code: 2, is_day: 0 },
      hourly: {
        time: ['2026-12-23T06:00', '2026-12-23T07:00', '2026-12-23T08:00', '2026-12-23T09:00'],
        temperature_2m: [3, 4, null, 6],
        weather_code: [2, 2, 2, 61],
        precipitation_probability: [0, 5, 10, 80],
        is_day: [0, 0, 1, 1],
      },
      daily: {
        temperature_2m_max: [9, 5],
        temperature_2m_min: [1, 0],
        sunrise: ['2026-12-23T08:10', '2026-12-24T08:10'],
        sunset: ['2026-12-23T17:15', '2026-12-24T17:16'],
      },
    };
    const make = () =>
      createFakeCore(mod, {
        manifest,
        http: () => ({ status: 200, body: JSON.stringify(answer) }),
      });
    beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: NOW }));
    afterEach(() => void vi.useRealTimers());

    it('tells today, from this hour on, and asks once for everyone', async () => {
      const core = make();
      const args = { place: 'Springfield, IL', latitude: 39.8, longitude: -89.6 };
      const [today] = await Promise.all([
        core.service('weather', 'today', args),
        core.service('weather', 'today', args),
      ]);
      expect(today).toEqual({
        place: 'Springfield, IL',
        tempC: 4,
        feelsC: 1,
        sky: 'partly',
        text: 'Partly cloudy',
        isDay: false,
        highC: 9,
        lowC: 1,
        sunrise: Date.parse('2026-12-23T13:10:00Z'),
        sunset: Date.parse('2026-12-23T22:15:00Z'),
        hours: [
          {
            at: Date.parse('2026-12-23T12:00:00Z'),
            tempC: 4,
            sky: 'partly',
            isDay: false,
            rain: 5,
          },
          { at: Date.parse('2026-12-23T14:00:00Z'), tempC: 6, sky: 'rain', isDay: true, rain: 80 },
        ],
      });
      expect(core.httpCalls).toHaveLength(1);
    });

    it('falls back to the place of a weather widget in use, only when asked to', async () => {
      const core = make();
      expect(await core.service('weather', 'today', { anyPlace: true })).toBeNull();
      const show = (place: string) =>
        core.widget('weather', { place, latitude: 1, longitude: 2, days: 0 });
      await show('Home');
      expect(await core.service('weather', 'today', { anyPlace: true })).toMatchObject({
        place: 'Home',
      });
      expect(await core.service('weather', 'today', {})).toBeNull();
      await show('Cabin');
      expect(await core.service('weather', 'today', { anyPlace: true })).toMatchObject({
        place: 'Home',
      });
      vi.setSystemTime(NOW + 25 * 3_600_000);
      await show('Cabin');
      expect(await core.service('weather', 'today', { anyPlace: true })).toMatchObject({
        place: 'Cabin',
      });
    });
  });
});
