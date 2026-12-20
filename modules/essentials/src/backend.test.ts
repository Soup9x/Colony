import type { Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { describe, expect, it } from 'vitest';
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
});
