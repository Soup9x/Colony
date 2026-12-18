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
