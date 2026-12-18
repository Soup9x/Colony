import type { LookupResult, Sdk } from '@colony/sdk';

/** Open-Meteo (no API key; https://open-meteo.com). Temperatures are kept in Celsius. */

export type Sky = 'clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'snow' | 'storm';

/** WMO weather interpretation codes → a sky and words. */
export function describe(code: number): { sky: Sky; text: string } {
  if (code === 0) return { sky: 'clear', text: 'Clear' };
  if (code === 1) return { sky: 'partly', text: 'Mostly clear' };
  if (code === 2) return { sky: 'partly', text: 'Partly cloudy' };
  if (code === 3) return { sky: 'cloudy', text: 'Overcast' };
  if (code === 45 || code === 48) return { sky: 'fog', text: 'Fog' };
  if (code >= 51 && code <= 57) return { sky: 'drizzle', text: 'Drizzle' };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82))
    return { sky: 'rain', text: code >= 65 && code !== 80 ? 'Heavy rain' : 'Rain' };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86)
    return { sky: 'snow', text: 'Snow' };
  if (code >= 95) return { sky: 'storm', text: 'Thunderstorm' };
  return { sky: 'cloudy', text: 'Unknown' };
}

export interface WeatherData {
  place: string;
  current: {
    tempC: number;
    feelsC: number;
    sky: Sky;
    text: string;
    isDay: boolean;
    windKmh: number;
    humidity: number;
  };
  days: { date: string; sky: Sky; text: string; maxC: number; minC: number }[];
}

export interface WeatherOptions {
  place?: string;
  latitude?: number;
  longitude?: number;
  days?: number;
}

interface Geo {
  name: string;
  latitude: number;
  longitude: number;
  country?: string;
  admin1?: string;
}

/** A place name → coordinates (cached for 30 days). */
async function geocode(sdk: Sdk, place: string): Promise<Geo> {
  const key = `geo:${place.toLowerCase().slice(0, 100)}`;
  const cached = await sdk.kv.get<Geo>(key);
  if (cached) return cached;
  const r = await sdk.http.fetch(
    `https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=${encodeURIComponent(place)}`,
    { timeoutMs: 8000 },
  );
  if (!r.ok) throw new Error(`Couldn't look up "${place}" (HTTP ${r.status}).`);
  const hit = r.json<{ results?: Geo[] }>().results?.[0];
  if (!hit) throw new Error(`No place called "${place}" found. Try "City, Country".`);
  const geo: Geo = {
    name: hit.name,
    latitude: hit.latitude,
    longitude: hit.longitude,
    ...(hit.country ? { country: hit.country } : {}),
    ...(hit.admin1 ? { admin1: hit.admin1 } : {}),
  };
  await sdk.kv.set(key, geo as never, { ttlSec: 30 * 86_400 });
  return geo;
}

interface GeoHit extends Geo {
  country_code?: string;
  postcodes?: string[];
}

/**
 * Places for the widget settings' search box: a city ("North Muskegon", "Bergen, Norway",
 * "Springfield, IL") or a ZIP/postal code. Choosing one stores its name and coordinates, so
 * the widget shows the name, not the numbers.
 */
export async function searchPlaces(sdk: Sdk, query: string): Promise<LookupResult[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const r = await sdk.http.fetch(
    `https://geocoding-api.open-meteo.com/v1/search?count=8&language=en&format=json&name=${encodeURIComponent(q)}`,
    { timeoutMs: 8000 },
  );
  if (!r.ok) throw new Error(`The place search answered HTTP ${r.status}.`);
  const hits = r.json<{ results?: GeoHit[] }>().results ?? [];
  return hits
    .filter((h) => Number.isFinite(h.latitude) && Number.isFinite(h.longitude))
    .map((h) => {
      const parts = [
        h.name,
        h.admin1 && h.admin1 !== h.name ? h.admin1 : null,
        h.country_code ?? h.country,
      ];
      const label = parts.filter(Boolean).join(', ').slice(0, 100);
      const lat = Math.round(h.latitude * 10_000) / 10_000;
      const lon = Math.round(h.longitude * 10_000) / 10_000;
      const postcode = h.postcodes?.find((p) => p.replace(/\s/g, '') === q.replace(/\s/g, ''));
      return {
        label,
        detail: [h.country, `${lat.toFixed(2)}, ${lon.toFixed(2)}`, postcode]
          .filter(Boolean)
          .join(' · '),
        value: { place: label, latitude: lat, longitude: lon },
      };
    });
}

export async function weather(sdk: Sdk, o: WeatherOptions): Promise<WeatherData> {
  let lat = o.latitude;
  let lon = o.longitude;
  let place = o.place?.trim() || '';
  if (typeof lat !== 'number' || typeof lon !== 'number') {
    if (!place) throw new Error('Set a place (or coordinates) in the widget settings.');
    const g = await geocode(sdk, place);
    lat = g.latitude;
    lon = g.longitude;
    place = g.name;
  }
  const days = Math.min(7, Math.max(0, o.days ?? 5));
  const q = new URLSearchParams({
    latitude: lat.toFixed(4),
    longitude: lon.toFixed(4),
    current:
      'temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m,relative_humidity_2m',
    daily: 'weather_code,temperature_2m_max,temperature_2m_min',
    timezone: 'auto',
    forecast_days: String(Math.max(1, days)),
  });
  const r = await sdk.http.fetch(`https://api.open-meteo.com/v1/forecast?${q}`, {
    timeoutMs: 8000,
  });
  if (!r.ok) {
    const reason = (() => {
      try {
        return r.json<{ reason?: string }>().reason;
      } catch {
        return undefined;
      }
    })();
    throw new Error(`Weather service: ${reason ?? `HTTP ${r.status}`}`);
  }
  const j = r.json<{
    current: Record<string, number>;
    daily: {
      time: string[];
      weather_code: number[];
      temperature_2m_max: number[];
      temperature_2m_min: number[];
    };
  }>();
  const c = j.current;
  const now = describe(c.weather_code ?? -1);
  return {
    place: place || `${lat.toFixed(2)}, ${lon.toFixed(2)}`,
    current: {
      tempC: c.temperature_2m ?? NaN,
      feelsC: c.apparent_temperature ?? NaN,
      sky: now.sky,
      text: now.text,
      isDay: c.is_day === 1,
      windKmh: c.wind_speed_10m ?? NaN,
      humidity: c.relative_humidity_2m ?? NaN,
    },
    days: days
      ? j.daily.time.slice(0, days).map((date, i) => ({
          date,
          ...describe(j.daily.weather_code[i] ?? -1),
          maxC: j.daily.temperature_2m_max[i] ?? NaN,
          minC: j.daily.temperature_2m_min[i] ?? NaN,
        }))
      : [],
  };
}
