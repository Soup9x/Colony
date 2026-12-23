import type { Json, LookupResult, Sdk } from '@colony/sdk';

/**
 * The US National Weather Service's alerts (https://api.weather.gov, no key), as the few things
 * Colony shows. An alert is a CAP message: every update of it is a new message with a new id, so
 * `key` is what stays the same for one warning from its first message to its last.
 */

export type Kind = 'warning' | 'watch' | 'advisory';
/** The drawing that goes with it. */
export type Hazard = 'tornado' | 'storm' | 'flood' | 'winter' | 'wind' | 'heat' | 'fire' | 'other';

export interface Alert {
  key: string;
  event: string;
  kind: Kind;
  hazard: Hazard;
  severity: 'warning' | 'critical';
  /** Higher is worse; a rise is worth telling about again. */
  rank: number;
  /** Null: in force since we don't know when. */
  starts: string | null;
  /** Null: until further notice. */
  ends: string | null;
  area: string;
  office: string;
  /** In a sentence or two: what is expected. */
  summary: string;
  description: string;
  instruction: string;
}

interface Properties {
  id?: string;
  areaDesc?: string;
  sent?: string;
  onset?: string | null;
  effective?: string;
  expires?: string;
  ends?: string | null;
  status?: string;
  messageType?: string;
  severity?: string;
  event?: string;
  senderName?: string;
  headline?: string | null;
  description?: string | null;
  instruction?: string | null;
  references?: { identifier?: string; sent?: string }[];
  parameters?: Record<string, string[] | undefined>;
}

// Office, phenomenon, significance, number and end of one event ("P-VTEC"), such as
// /O.CON.KGRR.SV.W.0045.000000T0000Z-260712T2245Z/
const VTEC =
  /\/[A-Z]\.([A-Z]{3})\.([A-Z]{4})\.([A-Z]{2})\.([A-Z])\.(\d{4})\.\d{6}T\d{4}Z-(\d{6}T\d{4}Z)\//;
const NO_END = '000000T0000Z';

const time = (v: unknown): string | null => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

function kindOf(event: string, significance: string | undefined): Kind {
  if (significance)
    return significance === 'W' ? 'warning' : significance === 'A' ? 'watch' : 'advisory';
  if (/\bwatch$/i.test(event)) return 'watch';
  // The few without "Warning" in their name are for emergencies.
  if (/\b(warning|emergency)$/i.test(event) || /^evacuation/i.test(event)) return 'warning';
  return 'advisory';
}

const HAZARDS: [RegExp, Hazard][] = [
  [/tornado/i, 'tornado'],
  [/thunderstorm|special marine/i, 'storm'],
  [/flood|tsunami|surge|surf|rip current|beach|seiche|hydrologic|hazardous seas/i, 'flood'],
  [/winter|snow|blizzard|ice|freez|frost|cold|chill|avalanche|sleet/i, 'winter'],
  [/fire|red flag|smoke|air quality|ashfall/i, 'fire'],
  [/heat/i, 'heat'],
  [/wind|gale|hurricane|tropical|typhoon|dust|squall|small craft|storm w/i, 'wind'],
];
const hazardOf = (event: string): Hazard => HAZARDS.find(([re]) => re.test(event))?.[1] ?? 'other';

/** The Weather Service breaks lines at 69 characters; an empty line starts a new paragraph. */
const paragraphs = (text: string) =>
  text
    .replace(/\r/g, '')
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, ' ').trim())
    .filter(Boolean);

/** "* WHAT...Heavy snow expected." → "Heavy snow expected." */
function section(all: string[], name: string): string | null {
  for (const p of all) {
    const m = new RegExp(`^(?:\\* )?${name}\\s*\\.{3}\\s*`, 'i').exec(p);
    if (m) return p.slice(m[0].length).trim() || null;
  }
  return null;
}

/** Some parts still come in capitals, with dots for commas. */
function calm(text: string): string {
  if (/[a-z]/.test(text)) return text;
  const t = text
    .toLowerCase()
    .replace(/(\s*\.{3,}\s*)+/g, ', ')
    .replace(/^, |, $/g, '');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function summaryOf(p: Properties, text: string[]): string {
  const hazard = section(text, 'HAZARD');
  const impact = section(text, 'IMPACT');
  const shout = p.parameters?.NWSheadline?.[0]?.replace(/\s+/g, ' ').trim();
  const s = calm(
    section(text, 'WHAT') ??
      (hazard ? [hazard, impact].filter(Boolean).join(' ') : null) ??
      shout ??
      text[0] ??
      p.headline ??
      '',
  );
  return s.length > 300 ? `${s.slice(0, 299).trimEnd()}…` : s;
}

/** What storm warnings are tagged with when they are worse than usual. */
function threatOf(p: Properties): number {
  const tags = [
    'tornadoDamageThreat',
    'thunderstormDamageThreat',
    'flashFloodDamageThreat',
  ].flatMap((k) => p.parameters?.[k] ?? []);
  if (tags.some((t) => /catastrophic|destructive/i.test(t))) return 2;
  return tags.some((t) => /considerable/i.test(t)) ? 1 : 0;
}

/** One alert from the feed; null for tests, cancellations and what is over. */
export function alertOf(raw: unknown, now: number): Alert | null {
  const p = (raw as { properties?: Properties } | null)?.properties;
  if (!p?.event || p.status !== 'Actual' || p.messageType === 'Cancel') return null;
  // One message can end one event and start another.
  const codes = (p.parameters?.VTEC ?? []).map((v) => VTEC.exec(v)).filter((m) => m !== null);
  const live = codes.filter((m) => !/^(CAN|EXP|UPG)$/.test(m[1]!));
  if (codes.length && !live.length) return null;
  const code = live[0];

  const ends = time(p.ends) ?? (code?.[6] === NO_END ? null : time(p.expires));
  if (ends && Date.parse(ends) <= now) return null;

  const first = [...(p.references ?? [])].sort((a, b) =>
    (a.sent ?? '').localeCompare(b.sent ?? ''),
  )[0];
  // The numbers start again every year.
  const year = (first?.sent ?? p.sent ?? '').slice(0, 4);
  const kind = kindOf(p.event, code?.[4]);
  const critical = kind === 'warning' && /^(extreme|severe)$/i.test(p.severity ?? '');
  const text = paragraphs(p.description ?? '');
  return {
    key: (code
      ? [...code.slice(2, 6), year].join('.')
      : (first?.identifier ?? p.id ?? `${p.event} ${p.sent}`)
    ).slice(0, 200),
    event: p.event,
    kind,
    hazard: hazardOf(p.event),
    severity: critical ? 'critical' : 'warning',
    rank: { advisory: 0, watch: 1, warning: 2 }[kind] + (critical ? 1 + threatOf(p) : 0),
    starts: time(p.onset) ?? time(p.effective),
    ends,
    area: p.areaDesc ?? '',
    office: p.senderName ?? 'National Weather Service',
    summary: summaryOf(p, text),
    description: text.join('\n\n').slice(0, 8000),
    instruction: paragraphs(p.instruction ?? '')
      .join('\n\n')
      .slice(0, 4000),
  };
}

/** Worst first, then what starts first; each once. */
export function alertsOf(body: unknown, now: number): Alert[] {
  const features = (body as { features?: unknown } | null)?.features;
  if (!Array.isArray(features)) throw new Error("The Weather Service's answer makes no sense.");
  const found = new Map<string, Alert>();
  for (const f of features) {
    const a = alertOf(f, now);
    if (a && a.rank >= (found.get(a.key)?.rank ?? 0)) found.set(a.key, a);
  }
  return [...found.values()].sort(
    (a, b) => b.rank - a.rank || (a.starts ?? '').localeCompare(b.starts ?? ''),
  );
}

export interface Point {
  latitude: number;
  longitude: number;
}

export async function activeAlerts(sdk: Sdk, at: Point, now: number): Promise<Alert[]> {
  // Four decimals at most, and no zeros at the end: other forms are redirected or refused.
  const n = (v: number) => String(Math.round(v * 10_000) / 10_000);
  const r = await sdk.http.fetch(
    `https://api.weather.gov/alerts/active?point=${n(at.latitude)},${n(at.longitude)}`,
    { headers: { accept: 'application/geo+json' }, timeoutMs: 15_000 },
  );
  if (r.status === 400 && r.body.includes('out of bounds'))
    throw new Error('This place is outside the area the National Weather Service covers.');
  if (!r.ok) throw new Error(`The Weather Service answered HTTP ${r.status}.`);
  return alertsOf(r.json(), now);
}

// ---- places ------------------------------------------------------------------------------------

/** Where the National Weather Service warns. */
const COVERED = new Set(['US', 'PR', 'VI', 'GU', 'AS', 'MP']);
const STATES: Record<string, string> = Object.fromEntries(
  (
    'AL Alabama,AK Alaska,AZ Arizona,AR Arkansas,CA California,CO Colorado,CT Connecticut,DE Delaware,' +
    'DC District of Columbia,FL Florida,GA Georgia,HI Hawaii,ID Idaho,IL Illinois,IN Indiana,IA Iowa,' +
    'KS Kansas,KY Kentucky,LA Louisiana,ME Maine,MD Maryland,MA Massachusetts,MI Michigan,MN Minnesota,' +
    'MS Mississippi,MO Missouri,MT Montana,NE Nebraska,NV Nevada,NH New Hampshire,NJ New Jersey,' +
    'NM New Mexico,NY New York,NC North Carolina,ND North Dakota,OH Ohio,OK Oklahoma,OR Oregon,' +
    'PA Pennsylvania,RI Rhode Island,SC South Carolina,SD South Dakota,TN Tennessee,TX Texas,UT Utah,' +
    'VT Vermont,VA Virginia,WA Washington,WV West Virginia,WI Wisconsin,WY Wyoming'
  )
    .split(',')
    .map((s) => [s.slice(0, 2).toLowerCase(), s.slice(3).toLowerCase()]),
);

interface Hit extends Point {
  name: string;
  country_code?: string;
  country?: string;
  admin1?: string;
  admin2?: string;
}

/** Places in the United States by city, "City, State" or ZIP code (Open-Meteo, no key). */
export async function searchPlaces(sdk: Sdk, query: string): Promise<LookupResult[]> {
  const [name = '', region = ''] = query.split(',').map((s) => s.trim());
  if (name.length < 2) return [];
  const r = await sdk.http.fetch(
    `https://geocoding-api.open-meteo.com/v1/search?count=100&language=en&format=json&name=${encodeURIComponent(name)}`,
    { timeoutMs: 8000 },
  );
  if (!r.ok) throw new Error(`The place search answered HTTP ${r.status}.`);
  const wanted = STATES[region.toLowerCase()] ?? region.toLowerCase();
  return (r.json<{ results?: Hit[] }>().results ?? [])
    .filter(
      (h) =>
        COVERED.has(h.country_code ?? '') &&
        Number.isFinite(h.latitude) &&
        Number.isFinite(h.longitude) &&
        (!wanted ||
          /^(us|usa|united states)$/.test(wanted) ||
          [h.admin1, h.country].some((x) => x?.toLowerCase().startsWith(wanted))),
    )
    .slice(0, 8)
    .map((h) => {
      const latitude = Math.round(h.latitude * 10_000) / 10_000;
      const longitude = Math.round(h.longitude * 10_000) / 10_000;
      const label = [h.name, h.admin1 ?? h.country].filter(Boolean).join(', ').slice(0, 100);
      return {
        label,
        detail: [h.admin2, `${latitude.toFixed(2)}, ${longitude.toFixed(2)}`]
          .filter(Boolean)
          .join(' · '),
        value: { place: label, latitude, longitude },
      };
    });
}

/** The coordinates of a place that was typed but not picked (kept for 30 days). */
export async function locate(sdk: Sdk, place: string): Promise<Point> {
  const key = `geo:${place.toLowerCase().slice(0, 100)}`;
  const known = await sdk.kv.get<Point>(key);
  if (known) return known;
  const hit = (await searchPlaces(sdk, place))[0];
  if (!hit)
    throw new Error(
      `There's no "${place}" in the United States. Try "City, State" or a ZIP code in the module's settings.`,
    );
  const at = { latitude: Number(hit.value.latitude), longitude: Number(hit.value.longitude) };
  await sdk.kv.set(key, at as unknown as Json, { ttlSec: 30 * 86_400 });
  return at;
}
