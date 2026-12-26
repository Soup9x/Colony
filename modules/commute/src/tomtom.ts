import type { HttpResponse, LookupResult, Sdk } from '@colony/sdk';

/**
 * TomTom's Routing, Search and Geocoding APIs (version 1 and 2, "TomTom Maps").
 * https://docs.tomtom.com/routing-api/documentation/routing/calculate-route
 * https://docs.tomtom.com/search-api/documentation/search-service/fuzzy-search
 * https://docs.tomtom.com/geocoding-api/documentation/geocode
 *
 * The key can only be sent in the address, so an address never goes into an error or a log.
 */

const HOST = 'https://api.tomtom.com';
const TIMEOUT_MS = 9_000;
/** Two of these fit in the time the core gives a search. */
const SEARCH_TIMEOUT_MS = 4_500;

/** An error whose message is meant for the person looking at the widget. */
export class TomTomError extends Error {
  constructor(
    message: string,
    /** `key`: TomTom doesn't take the key. `limit`: too many requests. */
    readonly kind: 'key' | 'limit' | 'other' = 'other',
  ) {
    super(message);
  }
}

export interface Point {
  lat: number;
  lon: number;
}

export interface SlowSpot {
  kind: 'jam' | 'roadwork' | 'closure' | 'other';
  road: string | null;
  delaySec: number;
  /** TomTom's own judgement: moderate or worse. */
  bad: boolean;
  /** Where along the way, 0 to 1; null when that can't be told. */
  from: number | null;
  to: number | null;
}

export interface Route {
  /** With the traffic of right now. */
  seconds: number;
  /** What this drive takes at this time of the week, as a rule. */
  usualSeconds: number | null;
  /** On empty roads. */
  clearSeconds: number | null;
  meters: number;
  /** The numbered road most of the way goes over, such as I-96. */
  via: string | null;
  /** In the order they are met. */
  slow: SlowSpot[];
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function bodyOf(r: HttpResponse): Obj {
  try {
    return obj(JSON.parse(r.body));
  } catch {
    // Some refusals come as XML.
    return {};
  }
}

async function call(
  sdk: Sdk,
  path: string,
  params: Record<string, string>,
  key: string,
  { timeoutMs, badRequest }: { timeoutMs: number; badRequest: string },
) {
  let r: HttpResponse;
  try {
    r = await sdk.http.fetch(`${HOST}${path}?${new URLSearchParams({ ...params, key })}`, {
      timeoutMs,
    });
  } catch (err) {
    sdk.log.warn('TomTom could not be reached', { code: (err as { code?: string }).code ?? '' });
    throw new TomTomError("Colony couldn't reach TomTom.");
  }
  if (r.ok) return bodyOf(r);
  const said = str(obj(bodyOf(r).detailedError).code);
  sdk.log.warn('TomTom refused a request', { status: r.status, code: said });
  if (r.status === 429)
    throw new TomTomError("TomTom's free limit is used up for now. Colony tries again.", 'limit');
  if (r.status === 401 || r.status === 403)
    throw new TomTomError(
      "TomTom doesn't accept the API key. At my.tomtom.com, turn off the key's domain whitelist, then copy the key again into the Commute module's settings.",
      'key',
    );
  if (r.status === 400) throw new TomTomError(badRequest);
  throw new TomTomError(`TomTom has a problem (HTTP ${r.status}).`);
}

const at = (p: Point) => `${p.lat},${p.lon}`;

export async function drive(
  sdk: Sdk,
  key: string,
  from: Point,
  to: Point,
  avoidTolls: boolean,
): Promise<Route> {
  const body = await call(
    sdk,
    `/routing/1/calculateRoute/${at(from)}:${at(to)}/json`,
    {
      traffic: 'true',
      travelMode: 'car',
      routeType: 'fastest',
      computeTravelTimeFor: 'all',
      sectionType: 'traffic',
      // Not the line on the map: it isn't needed, and it's by far the largest part.
      routeRepresentation: 'summaryOnly',
      instructionsType: 'coded',
      ...(avoidTolls ? { avoid: 'tollRoads' } : {}),
    },
    key,
    {
      timeoutMs: TIMEOUT_MS,
      badRequest: 'TomTom finds no way to drive between these two places.',
    },
  );
  const route = routeOf(body);
  if (!route) throw new TomTomError('TomTom sent an answer Colony does not understand.');
  return route;
}

/** What Colony keeps of a calculated route; null when it isn't one. */
export function routeOf(body: unknown): Route | null {
  const r = list(obj(body).routes)[0];
  const s = obj(r?.summary);
  const seconds = num(s.travelTimeInSeconds);
  const meters = num(s.lengthInMeters);
  if (!r || seconds === null || meters === null) return null;

  // Each instruction says which road follows it, how far along that is, and at which point of the
  // line; traffic only names points of the line.
  const steps = list(obj(r.guidance).instructions)
    .flatMap((i) => {
      const offset = num(i.routeOffsetInMeters);
      const point = num(i.pointIndex);
      const roads = Array.isArray(i.roadNumbers) ? i.roadNumbers : [];
      return offset === null || point === null
        ? []
        : [{ offset, point, road: str(roads[0]) || null }];
    })
    .sort((a, b) => a.point - b.point || a.offset - b.offset);

  const along = (point: number | null): number | null => {
    const next = steps.findIndex((x) => point !== null && x.point >= point);
    if (point === null || next < 0 || !meters) return null;
    const b = steps[next]!;
    const a = steps[next - 1];
    if (!a && b.point !== point) return null;
    const offset =
      !a || b.point === a.point
        ? b.offset
        : a.offset + ((point - a.point) / (b.point - a.point)) * (b.offset - a.offset);
    return Math.min(1, Math.max(0, offset / meters));
  };
  const roadAt = (point: number | null) =>
    point === null ? null : (steps.findLast((x) => x.point <= point)?.road ?? null);

  // Only numbered roads: a street name could give away where home is.
  const lengths = new Map<string, number>();
  steps.forEach((x, i) => {
    const length = (steps[i + 1]?.offset ?? meters) - x.offset;
    if (x.road) lengths.set(x.road, (lengths.get(x.road) ?? 0) + length);
  });
  const via = [...lengths].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  const kinds: Record<string, SlowSpot['kind']> = {
    JAM: 'jam',
    ROAD_WORK: 'roadwork',
    ROAD_CLOSURE: 'closure',
  };
  const slow = list(r.sections)
    .filter((x) => x.sectionType === 'TRAFFIC')
    .map((x): SlowSpot => {
      const start = num(x.startPointIndex);
      return {
        kind: kinds[str(x.simpleCategory)] ?? 'other',
        road: roadAt(start),
        delaySec: num(x.delayInSeconds) ?? 0,
        bad: (num(x.magnitudeOfDelay) ?? 0) >= 2,
        from: along(start),
        to: along(num(x.endPointIndex)),
      };
    });
  return {
    seconds,
    meters,
    usualSeconds: num(s.historicTrafficTravelTimeInSeconds),
    clearSeconds: num(s.noTrafficTravelTimeInSeconds),
    via,
    slow,
  };
}

/** Search an address or a business by its name; choosing an answer fills in `home`, `homeLat` and `homeLon`, or `work`… */
export async function findAddress(
  sdk: Sdk,
  key: string,
  query: string,
  field: 'home' | 'work',
): Promise<LookupResult[]> {
  const ask = (service: 'search' | 'geocode', params: Record<string, string>) =>
    call(sdk, `/search/2/${service}/${encodeURIComponent(query)}.json`, params, key, {
      timeoutMs: SEARCH_TIMEOUT_MS,
      badRequest: "TomTom can't search for this. Try the street, the number and the city.",
    });
  let body: Obj;
  try {
    body = await ask('search', { limit: '8', typeahead: 'true' });
  } catch (err) {
    if (!(err instanceof TomTomError) || err.kind === 'other') throw err;
    // Geocoding knows addresses only, but it is a product of its own with a larger free limit.
    body = await ask('geocode', { limit: '8' });
  }
  return list(body.results).flatMap((r) => {
    const address = obj(r.address);
    const where = str(address.freeformAddress);
    const label = [str(obj(r.poi).name), where].filter(Boolean).join(', ').slice(0, 300);
    const lat = num(obj(r.position).lat);
    const lon = num(obj(r.position).lon);
    if (!where || lat === null || lon === null) return [];
    const detail = [str(address.countrySubdivision), str(address.country)]
      .filter(Boolean)
      .join(', ');
    return [
      {
        label,
        ...(detail ? { detail } : {}),
        value: { [field]: label, [`${field}Lat`]: lat, [`${field}Lon`]: lon },
      },
    ];
  });
}
