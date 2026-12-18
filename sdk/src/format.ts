import type { Format } from './module.ts';

/** The global settings formatting depends on (core settings: General). */
export interface FormatPrefs {
  timezone: string;
  timeFormat: '24h' | '12h';
  dateFormat: 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'DD.MM.YYYY';
  temperatureUnit: 'C' | 'F';
  dataUnit: 'iec' | 'si';
  /** BCP 47 locale for numbers. Default "en". */
  locale?: string;
}

export const DEFAULT_FORMAT_PREFS: FormatPrefs = {
  timezone: 'UTC',
  timeFormat: '24h',
  dateFormat: 'YYYY-MM-DD',
  temperatureUnit: 'C',
  dataUnit: 'iec',
};

const toDate = (t: Date | number | string) => (t instanceof Date ? t : new Date(t));

/** The single implementation of time zone, 12/24h, date order and unit formatting. */
export function createFormat(prefs: FormatPrefs, now: () => number = Date.now): Format {
  const locale = prefs.locale ?? 'en';
  const parts = (t: Date | number | string) => {
    const p = new Intl.DateTimeFormat('en-US', {
      timeZone: prefs.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(toDate(t));
    const get = (type: string) => p.find((x) => x.type === type)?.value ?? '';
    return {
      y: get('year'),
      m: get('month'),
      d: get('day'),
      h: Number(get('hour')),
      min: get('minute'),
    };
  };

  const date = (t: Date | number | string) => {
    const { y, m, d } = parts(t);
    switch (prefs.dateFormat) {
      case 'DD/MM/YYYY':
        return `${d}/${m}/${y}`;
      case 'MM/DD/YYYY':
        return `${m}/${d}/${y}`;
      case 'DD.MM.YYYY':
        return `${d}.${m}.${y}`;
      default:
        return `${y}-${m}-${d}`;
    }
  };
  const time = (t: Date | number | string) => {
    const { h, min } = parts(t);
    if (prefs.timeFormat === '24h') return `${String(h).padStart(2, '0')}:${min}`;
    return `${h % 12 || 12}:${min} ${h < 12 ? 'AM' : 'PM'}`;
  };
  const number = (n: number, opts?: Intl.NumberFormatOptions) =>
    new Intl.NumberFormat(locale, opts).format(n);

  return {
    prefs: { ...prefs },
    date,
    time,
    dateTime: (t) => `${date(t)} ${time(t)}`,
    relative(t) {
      const diff = toDate(t).getTime() - now();
      const abs = Math.abs(diff);
      const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
      if (abs < 45_000) return rtf.format(0, 'second');
      const units: [Intl.RelativeTimeFormatUnit, number][] = [
        ['day', 86_400_000],
        ['hour', 3_600_000],
        ['minute', 60_000],
      ];
      for (const [unit, ms] of units) {
        if (abs >= ms || unit === 'minute') return rtf.format(Math.round(diff / ms), unit);
      }
      return rtf.format(0, 'second');
    },
    bytes(n, decimals = 1) {
      const si = prefs.dataUnit === 'si';
      const base = si ? 1000 : 1024;
      const units = si
        ? ['B', 'kB', 'MB', 'GB', 'TB', 'PB']
        : ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
      let i = 0;
      let v = Math.abs(n);
      while (v >= base && i < units.length - 1) {
        v /= base;
        i++;
      }
      const shown = i === 0 ? Math.round(v) : Number(v.toFixed(decimals));
      return `${n < 0 ? '-' : ''}${number(shown, { maximumFractionDigits: decimals })} ${units[i]}`;
    },
    temperature(c) {
      const v = prefs.temperatureUnit === 'F' ? (c * 9) / 5 + 32 : c;
      return `${number(v, { maximumFractionDigits: 1 })} °${prefs.temperatureUnit}`;
    },
    number,
    percent: (f, decimals = 0) => number(f, { style: 'percent', maximumFractionDigits: decimals }),
    duration(ms) {
      const s = Math.floor(Math.abs(ms) / 1000);
      const d = Math.floor(s / 86400);
      const h = Math.floor((s % 86400) / 3600);
      const m = Math.floor((s % 3600) / 60);
      const out = [d && `${d}d`, h && `${h}h`, m && `${m}m`].filter(Boolean);
      return out.length ? out.slice(0, 3).join(' ') : `${s % 60}s`;
    },
  };
}
