import { defineModule, type Json } from '@colony/sdk';
import { parseCalendar, type CalEvent } from './ical.ts';
import { parseFeed, type Feed } from './feed.ts';
import {
  rememberedPlace,
  rememberPlace,
  searchPlaces,
  today,
  weather,
  type WeatherData,
  type WeatherOptions,
} from './weather.ts';

/**
 * Essentials: the everyday widgets. Most live entirely in the browser (clock, search,
 * bookmarks, iframe, image, spacer). The backend does what needs the network or storage:
 * weather (Open-Meteo), RSS/Atom feeds and iCal calendars (the addresses admins enter, via the
 * "widgets" network permission), and notes edited in place.
 */

const NOTE_MAX = 20_000;
const noteKey = (widgetId: string) => `note:${widgetId}`;

export interface NoteData {
  text: string;
  updatedAt: string | null;
}

export interface FeedData extends Feed {
  /** The feed's address, for "open the site" when the feed has no link. */
  url: string;
}

export interface CalendarData {
  name: string | null;
  events: CalEvent[];
}

function httpUrl(raw: unknown, what: string): string {
  if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw.trim()))
    throw new Error(`Set the ${what} address (http or https) in the widget settings.`);
  return raw.trim();
}

const MOCK_FEED: FeedData = {
  url: 'https://example.com/feed.xml',
  title: 'Example news',
  link: 'https://example.com/',
  items: [1, 2, 3, 4, 5].map((i) => ({
    title: `Example headline number ${i}`,
    link: `https://example.com/${i}`,
    date: new Date(Date.UTC(2026, 0, i, 9)).toISOString(),
    summary: 'A short summary of the story.',
  })),
};

export default defineModule({
  // The weather widget's place field: search by city or ZIP/postal code.
  lookups: {
    place: (query, { sdk }) => searchPlaces(sdk, query),
  },

  widgets: {
    async weather(o, { sdk }) {
      const data = await weather(sdk, o as WeatherOptions);
      await rememberPlace(sdk, o as WeatherOptions);
      return data;
    },

    async rss(o, { sdk }) {
      const url = httpUrl(o.url, 'feed');
      const r = await sdk.http.fetch(url, {
        headers: {
          accept:
            'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5',
        },
        timeoutMs: 10_000,
      });
      if (!r.ok) throw new Error(`The feed answered HTTP ${r.status}.`);
      const max = Math.min(50, Math.max(1, Number(o.max) || 10));
      const feed = parseFeed(r.body, url, max);
      if (!feed.items.length && !/<(rss|feed|rdf:RDF)[\s>]/i.test(r.body))
        throw new Error("That address isn't an RSS or Atom feed.");
      return { url, ...feed } satisfies FeedData as unknown as Json;
    },

    async calendar(o, { sdk }) {
      const url = httpUrl(o.url, 'calendar');
      const r = await sdk.http.fetch(url, {
        headers: { accept: 'text/calendar, */*;q=0.5' },
        timeoutMs: 10_000,
      });
      if (!r.ok) throw new Error(`The calendar answered HTTP ${r.status}.`);
      const days = Math.min(90, Math.max(1, Number(o.days) || 14));
      const now = Date.now();
      // From the start of today (UTC; close enough to keep today's earlier events).
      const from = now - (now % 86_400_000);
      const events = parseCalendar(r.body, from, now + days * 86_400_000, {
        max: Math.min(200, Number(o.max) || 50),
        // Times that name no zone are wall-clock times: read them in Colony's zone.
        zone: sdk.format.prefs?.timezone ?? null,
      });
      const name = /^X-WR-CALNAME:(.*)$/m.exec(r.body)?.[1]?.trim() || null;
      return { name, events } satisfies CalendarData as unknown as Json;
    },

    async note(o, { sdk, widgetId }) {
      const saved = await sdk.kv.get<NoteData>(noteKey(widgetId));
      return (saved ?? {
        text: typeof o.text === 'string' ? o.text : '',
        updatedAt: null,
      }) as unknown as Json;
    },
  },

  services: {
    weather: {
      /**
       * `{ place, latitude, longitude }` → TodayWeather. Without a place: null, or with
       * `anyPlace: true` that of a weather widget in use. Ask for that only for someone who is
       * signed in: it can be from a board that visitors don't see.
       */
      async today(args, { sdk }) {
        const o = (args ?? {}) as WeatherOptions & { anyPlace?: boolean };
        const given = o.place?.trim() || typeof o.latitude === 'number';
        const where = given ? o : o.anyPlace ? await rememberedPlace(sdk) : null;
        return where ? today(sdk, where) : null;
      },
      /** The place search, for another module's settings. */
      places: (args, { sdk }) => searchPlaces(sdk, String((args as { query?: Json })?.query ?? '')),
    },
  },

  actions: {
    async 'save-note'(_target, params, { sdk }) {
      const widgetId = String(params.widgetId);
      const text = String(params.text ?? '');
      if (text.length > NOTE_MAX)
        return { ok: false, message: `Notes are limited to ${NOTE_MAX} characters.` };
      const data: NoteData = { text, updatedAt: new Date().toISOString() };
      await sdk.kv.set(noteKey(widgetId), data as unknown as Json);
      return { ok: true, message: 'Note saved.', data: data as unknown as Json };
    },
  },

  mock: {
    widgets: {
      weather: () =>
        ({
          place: 'Oslo',
          current: {
            tempC: 4,
            feelsC: 1,
            sky: 'partly',
            text: 'Partly cloudy',
            isDay: true,
            windKmh: 12,
            humidity: 71,
          },
          days: [0, 1, 2, 3, 4].map((i) => ({
            date: `2026-01-0${i + 1}`,
            sky: (['partly', 'rain', 'clear', 'snow', 'cloudy'] as const)[i]!,
            text: '',
            maxC: 5 - i,
            minC: -2 - i,
          })),
        }) satisfies WeatherData as unknown as Json,
      rss: () => MOCK_FEED as unknown as Json,
      calendar: () =>
        ({
          name: 'Family',
          events: [
            {
              title: 'Bins out',
              location: null,
              start: '2026-01-05T00:00:00.000Z',
              end: '2026-01-06T00:00:00.000Z',
              allDay: true,
            },
            {
              title: 'Dentist',
              location: 'Main St',
              start: '2026-01-06T09:30:00.000Z',
              end: '2026-01-06T10:00:00.000Z',
              allDay: false,
            },
          ],
        }) satisfies CalendarData as unknown as Json,
    },
  },
});
