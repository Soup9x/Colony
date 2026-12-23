import {
  defineModule,
  type Json,
  type Status,
  type WidgetContext,
  type WidgetIntegration,
} from '@colony/sdk';
import {
  MediaError,
  SERVICE_NAMES,
  alerts,
  connFor,
  connOf,
  identify,
  indexers,
  library,
  missing,
  plays,
  popular,
  queue,
  recentlyAdded,
  releases,
  requests,
  serviceList,
  streams,
  testIndexers,
  today,
  torrents,
  upcoming,
  withArt,
  withPosters,
  type Alert,
  type Count,
  type Download,
  type Conn,
  type Indexer,
  type IndexerTest,
  type Missing,
  type Play,
  type Popular,
  type Ranked,
  type Recent,
  type Release,
  type Requests,
  type Service,
  type Stream,
  type Today,
  type Torrents,
  type Upcoming,
} from './clients.ts';

/**
 * Media: the media stack on the dashboard. Nine integration types (Plex, Jellyfin, Tautulli,
 * Tracearr, Sonarr, Radarr, Prowlarr, Seerr, qBittorrent); a widget asks its integration when the shell
 * refreshes it, and a few combine all they can use when none is chosen. Nothing is started,
 * approved or deleted from here; the one action has Prowlarr test its indexers. Nothing is
 * stored either, apart from short-lived caches in memory.
 */

export interface StreamsData {
  server: string;
  service: Service;
  streams: Stream[];
  transcoding: number;
}
export interface HistoryData {
  /** null when it is switched off or Tracearr didn't say. */
  today: Today | null;
  items: Play[];
  failures: Failure[];
}
export type PopularKind = 'movies' | 'shows' | 'people' | 'devices';
export interface PopularData {
  server: string;
  days: number;
  /** Only the lists that are shown. */
  lists: { kind: PopularKind; items: Ranked[] }[];
  only: number | null;
}
export interface AlertsData {
  /** Not acknowledged, among the latest 100 per Tracearr. */
  open: number;
  items: Alert[];
  failures: Failure[];
}
export interface LibraryData {
  server: string;
  counts: Count[];
  /** Newest first; empty when switched off or the server didn't say. */
  recent: Recent[];
}
export interface UpcomingData {
  server: string;
  service: Service;
  days: number;
  items: Upcoming[];
}
export interface QueueData {
  server: string;
  total: number;
  problems: number;
  items: Download[];
}
export interface RequestsData extends Requests {
  server: string;
}
/** A service a combining widget couldn't ask; the others are still shown. */
export interface Failure {
  server: string;
  message: string;
}
export interface WantedItem extends Missing {
  /** Queued ones only. */
  download?: { progress: number | null; problem: string | null; status: string };
}
export interface WantedData {
  missing: { total: number; items: WantedItem[] };
  queued: { total: number; items: WantedItem[] };
  failures: Failure[];
}
export interface CalendarData {
  /** The first and last month there is data for, "2026-11". */
  from: string;
  to: string;
  items: Release[];
  failures: Failure[];
}
export interface TorrentsData extends Torrents {
  servers: string[];
  /** Bytes per second over the last minutes, oldest first, while someone was looking. */
  history: { down: number[]; up: number[] };
  items: (Torrents['items'][number] & { server: string })[];
  failures: Failure[];
}
export interface IndexersData {
  server: string;
  integrationId: number;
  failing: number;
  /** The last "Test all" from Colony, for an hour. */
  test: { at: string; results: IndexerTest[] } | null;
  items: Indexer[];
}

/** Counting a Plex library takes a few requests per section, and it changes slowly. */
const libraryCache = new Map<
  number,
  { at: number; counts: Promise<Count[]>; recent: Promise<Recent[]> | null }
>();
const LIBRARY_TTL_MS = 10 * 60_000;

/** Now playing loads the pictures of this many streams. */
const STREAMS_WITH_ART = 6;

/** The speeds "Download client" saw, per set of clients, for the lines behind its numbers. */
const speeds = new Map<string, { at: number; down: number; up: number }[]>();
const SPEEDS_MS = 15 * 60_000;
const SPEEDS_KEPT = 60;

function speedHistory(key: string, down: number, up: number): TorrentsData['history'] {
  const now = Date.now();
  const seen = (speeds.get(key) ?? []).filter((s) => now - s.at < SPEEDS_MS);
  // Several boards with the same widget: one of them is enough.
  if (now - (seen.at(-1)?.at ?? 0) >= 4000) seen.push({ at: now, down, up });
  if (speeds.size > 50) speeds.clear();
  speeds.set(key, seen.slice(-SPEEDS_KEPT));
  const kept = speeds.get(key)!;
  return { down: kept.map((s) => s.down), up: kept.map((s) => s.up) };
}

/** Several of these widgets on a board count one history, once. */
const popularCache = new Map<string, { at: number; answer: Promise<Popular> }>();
const POPULAR_TTL_MS = 14 * 60_000;
const POPULAR_KINDS: PopularKind[] = ['movies', 'shows', 'people', 'devices'];

const indexerTests = new Map<number, { at: number; results: IndexerTest[] }>();
const TEST_TTL_MS = 60 * 60_000;

/** The calendar covers last month to three months ahead. */
const MONTHS_BACK = 1;
const MONTHS_AHEAD = 3;
const MAX_RELEASES = 1000;
/** In "Watch history" and "Rule alerts". */
const TRACEARR_ROWS = 30;
/** Per service, in "Missing and queued". */
const WANTED_ITEMS = 20;

/**
 * Ask every service of a combining widget. One that fails is named in `failures`; when all
 * fail, so does the widget.
 */
async function each<T>(
  ctx: WidgetContext,
  allowed: Service[],
  ask: (c: Conn, integration: WidgetIntegration) => Promise<T>,
): Promise<{ results: T[]; failures: Failure[] }> {
  const list = ctx.integration ? [ctx.integration] : (ctx.integrations ?? []);
  if (!list.length)
    throw new MediaError(`Add a ${serviceList(allowed)} integration under Admin → Integrations.`);
  const settled = await Promise.allSettled(list.map(async (i) => ask(connFor(i, allowed), i)));
  const results: T[] = [];
  const failures: Failure[] = [];
  settled.forEach((s, n) => {
    if (s.status === 'fulfilled') results.push(s.value);
    else failures.push({ server: list[n]!.name, message: (s.reason as Error).message });
  });
  if (!results.length) throw (settled[0] as PromiseRejectedResult).reason;
  return { results, failures };
}

/** One of each in turn, so that the first service doesn't push the others off the screen. */
function interleave<T>(lists: T[][]): T[] {
  const longest = Math.max(0, ...lists.map((l) => l.length));
  return Array.from({ length: longest }, (_, n) => lists.flatMap((l) => l.slice(n, n + 1))).flat();
}

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
const withoutPosters = <T extends { poster: string | null; backdrop?: string | null }>(
  items: T[],
  options: Record<string, Json>,
) =>
  options.showPosters === false
    ? items.map((i) => ({ ...i, poster: null, ...('backdrop' in i ? { backdrop: null } : {}) }))
    : items;

const latestFirst = (a: { at: string }, b: { at: string }) => Date.parse(b.at) - Date.parse(a.at);

const daysOf = (v: Json | undefined) =>
  typeof v === 'number' && Number.isInteger(v) ? Math.min(60, Math.max(1, v)) : 7;

const serviceOf = (ctx: WidgetContext) => ctx.integration!.type.split('.').pop() as Service;

function integrationTest(service: Service) {
  return {
    async test(
      config: Record<string, Json>,
      secrets: Record<string, string>,
      { sdk }: { sdk: WidgetContext['sdk'] },
    ): Promise<Status> {
      try {
        const what = await identify(sdk, connOf(service, config, secrets));
        return { state: 'up', reason: what };
      } catch (err) {
        if (err instanceof MediaError) return { state: 'down', reason: err.message };
        return {
          state: 'down',
          reason: `${SERVICE_NAMES[service]}: ${(err as Error).message}`.slice(0, 300),
        };
      }
    },
  };
}

export default defineModule({
  widgets: {
    async streams(options, ctx): Promise<StreamsData> {
      const c = connFor(ctx.integration, ['plex', 'jellyfin', 'tautulli', 'tracearr']);
      let list = await withArt(
        ctx.sdk,
        c,
        await streams(ctx.sdk, c),
        options.showPosters === false ? 0 : STREAMS_WITH_ART,
      );
      // Left out here, not in the browser: a public board must not receive the names at all.
      if (options.showUsers === false) list = list.map((s) => ({ ...s, user: '' }));
      return {
        server: ctx.integration!.name,
        service: serviceOf(ctx),
        streams: list,
        transcoding: list.filter((s) => s.transcoding).length,
      };
    },

    async history(options, ctx): Promise<HistoryData> {
      const timezone = ctx.sdk.format.prefs?.timezone ?? 'UTC';
      const { results, failures } = await each(ctx, ['tracearr'], async (c) => {
        const [items, numbers] = await Promise.all([
          plays(ctx.sdk, c),
          // A bonus: the list is still worth showing without them.
          options.showToday === false ? null : today(ctx.sdk, c, timezone).catch(() => null),
        ]);
        const take = options.showPosters === false ? 0 : items.length;
        return { items: await withPosters(ctx.sdk, c, items, take), numbers };
      });
      const numbers = results.flatMap((r) => (r.numbers ? [r.numbers] : []));
      const items = results
        .flatMap((r) => r.items)
        .sort((a, b) => Number(b.playing) - Number(a.playing) || latestFirst(a, b))
        .slice(0, TRACEARR_ROWS);
      return {
        today: numbers.length
          ? {
              plays: sum(numbers.map((n) => n.plays)),
              hours: sum(numbers.map((n) => n.hours)),
              users: sum(numbers.map((n) => n.users)),
            }
          : null,
        // Left out here, not in the browser: a public board must not receive the names at all.
        items: options.showUsers === false ? items.map((i) => ({ ...i, user: '' })) : items,
        failures,
      };
    },

    async popular(options, ctx): Promise<PopularData> {
      const c = connFor(ctx.integration, ['tracearr', 'tautulli']);
      const days = options.period === '7' ? 7 : options.period === '90' ? 90 : 30;
      const key = JSON.stringify([c, days]);
      let hit = popularCache.get(key);
      if (!hit || Date.now() - hit.at > POPULAR_TTL_MS) {
        if (popularCache.size > 50) popularCache.clear();
        const answer = popular(ctx.sdk, c, days, ctx.sdk.format.prefs?.timezone ?? 'UTC');
        popularCache.set(key, (hit = { at: Date.now(), answer }));
        answer.catch(() => popularCache.delete(key));
      }
      const all = await hit.answer;
      const only = POPULAR_KINDS.find((k) => k === options.show);
      const kinds = (only ? [only] : POPULAR_KINDS)
        // Left out here, not in the browser: a public board must not receive the names at all.
        .filter((k) => k !== 'people' || options.showUsers !== false);
      return {
        server: ctx.integration!.name,
        days,
        lists: await Promise.all(
          kinds.map(async (kind) => ({
            kind,
            items: await withPosters(
              ctx.sdk,
              c,
              all[kind],
              options.showPosters === false ? 0 : all[kind].length,
            ),
          })),
        ),
        only: all.only,
      };
    },

    async alerts(options, ctx): Promise<AlertsData> {
      const { results, failures } = await each(ctx, ['tracearr'], (c) => alerts(ctx.sdk, c));
      const all = results.flat();
      const open = all.filter((a) => !a.acknowledged);
      const items = (options.show === 'all' ? all : open)
        .sort((a, b) => Number(a.acknowledged) - Number(b.acknowledged) || latestFirst(a, b))
        .slice(0, TRACEARR_ROWS);
      return {
        open: open.length,
        items: options.showUsers === false ? items.map((i) => ({ ...i, user: '' })) : items,
        failures,
      };
    },

    async library(options, ctx): Promise<LibraryData> {
      const c = connFor(ctx.integration, ['plex', 'jellyfin']);
      const id = ctx.integration!.id;
      const wanted = options.showRecent !== false;
      // Kept as promises: several of these widgets on a board ask once.
      let hit = libraryCache.get(id);
      if (!hit || Date.now() - hit.at > LIBRARY_TTL_MS) {
        libraryCache.set(id, (hit = { at: Date.now(), counts: library(ctx.sdk, c), recent: null }));
        hit.counts.catch(() => libraryCache.delete(id));
      }
      // A bonus: the numbers are still worth showing without them.
      if (wanted) hit.recent ??= recentlyAdded(ctx.sdk, c).catch(() => []);
      const [counts, recent] = await Promise.all([hit.counts, wanted ? hit.recent! : []]);
      return { server: ctx.integration!.name, counts, recent };
    },

    async upcoming(options, ctx): Promise<UpcomingData> {
      const c = connFor(ctx.integration, ['sonarr', 'radarr']);
      const days = daysOf(options.days);
      return {
        server: ctx.integration!.name,
        service: serviceOf(ctx),
        days,
        items: withoutPosters(await upcoming(ctx.sdk, c, days), options),
      };
    },

    async queue(options, ctx): Promise<QueueData> {
      const c = connFor(ctx.integration, ['sonarr', 'radarr']);
      const q = await queue(ctx.sdk, c);
      return {
        server: ctx.integration!.name,
        total: q.total,
        problems: q.items.filter((i) => i.problem).length,
        items: withoutPosters(q.items, options),
      };
    },

    async wanted(options, ctx): Promise<WantedData> {
      const { results, failures } = await each(ctx, ['sonarr', 'radarr'], async (c) => {
        const [m, q] = await Promise.all([missing(ctx.sdk, c, WANTED_ITEMS), queue(ctx.sdk, c)]);
        const kind = c.service === 'sonarr' ? ('episode' as const) : ('movie' as const);
        return {
          missing: m,
          queued: {
            total: q.total,
            items: q.items.slice(0, WANTED_ITEMS).map((d): WantedItem => ({
              title: d.title,
              subtitle: d.subtitle,
              kind,
              poster: d.poster,
              download: { progress: d.progress, problem: d.problem, status: d.status },
            })),
          },
        };
      });
      const merge = (k: 'missing' | 'queued') => ({
        total: sum(results.map((r) => r[k].total)),
        items: withoutPosters<WantedItem>(interleave(results.map((r) => r[k].items)), options),
      });
      return { missing: merge('missing'), queued: merge('queued'), failures };
    },

    async calendar(options, ctx): Promise<CalendarData> {
      const now = new Date();
      const month = (n: number) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + n, 1);
      // A week more on both ends: a month's grid shows days of its neighbours.
      const from = month(-MONTHS_BACK) - 7 * 86400_000;
      const to = month(MONTHS_AHEAD + 1) + 14 * 86400_000;
      const { results, failures } = await each(ctx, ['sonarr', 'radarr'], (c) =>
        releases(ctx.sdk, c, from, to),
      );
      const distance = (r: Release) => Math.abs(Date.parse(r.at) - now.getTime());
      const items = results
        .flat()
        .sort((a, b) => distance(a) - distance(b))
        .slice(0, MAX_RELEASES)
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      return {
        from: new Date(month(-MONTHS_BACK)).toISOString().slice(0, 7),
        to: new Date(month(MONTHS_AHEAD)).toISOString().slice(0, 7),
        items: withoutPosters(items, options),
        failures,
      };
    },

    async torrents(_options, ctx): Promise<TorrentsData> {
      const { results, failures } = await each(ctx, ['qbittorrent'], async (c, i) => ({
        id: i.id,
        server: i.name,
        ...(await torrents(ctx.sdk, c)),
      }));
      const only = results.length === 1 ? results[0]! : null;
      const down = sum(results.map((r) => r.down));
      const up = sum(results.map((r) => r.up));
      const unfinished = (t: Torrents['items'][number]) => (t.progress < 1 ? 0 : 1);
      return {
        servers: results.map((r) => r.server),
        total: sum(results.map((r) => r.total)),
        down,
        up,
        history: speedHistory(results.map((r) => r.id).join(), down, up),
        // Ratios of several clients don't add up.
        ratio: only ? only.ratio : null,
        // Unfinished first; each client's latest first within that.
        items: interleave(
          results.map((r) => r.items.map((t) => ({ ...t, server: r.server }))),
        ).sort((a, b) => unfinished(a) - unfinished(b)),
        failures,
      };
    },

    async requests(options, ctx): Promise<RequestsData> {
      const c = connFor(ctx.integration, ['overseerr']);
      const r = await requests(ctx.sdk, c, options.show === 'pending');
      const pictures = options.showPosters !== false;
      const users = options.showUsers !== false;
      return {
        server: ctx.integration!.name,
        ...r,
        // Left out here, not in the browser: a public board must not receive the names at all.
        items: r.items.map((i) => ({
          ...i,
          ...(pictures ? {} : { poster: null, backdrop: null, avatar: null }),
          ...(users ? {} : { by: '', avatar: null }),
        })),
      };
    },

    async indexers(_options, ctx): Promise<IndexersData> {
      const c = connFor(ctx.integration, ['prowlarr']);
      const items = await indexers(ctx.sdk, c);
      const id = ctx.integration!.id;
      const test = indexerTests.get(id);
      return {
        server: ctx.integration!.name,
        integrationId: id,
        test:
          test && Date.now() - test.at < TEST_TTL_MS
            ? { at: new Date(test.at).toISOString(), results: test.results }
            : null,
        failing: items.filter((i) => i.state === 'failing').length,
        items,
      };
    },
  },

  actions: {
    async 'test-indexers'(_target, _params, ctx) {
      const c = connFor(ctx.integration, ['prowlarr']);
      const results = await testIndexers(ctx.sdk, c);
      indexerTests.set(ctx.integration!.id, { at: Date.now(), results });
      const failed = results.filter((r) => !r.ok).length;
      return {
        ok: true,
        message: !results.length
          ? 'No indexer is switched on.'
          : failed
            ? `${failed} of ${results.length} failed the test.`
            : `All ${results.length} passed the test.`,
      };
    },
  },

  integrations: {
    plex: integrationTest('plex'),
    jellyfin: integrationTest('jellyfin'),
    tautulli: integrationTest('tautulli'),
    tracearr: integrationTest('tracearr'),
    sonarr: integrationTest('sonarr'),
    radarr: integrationTest('radarr'),
    prowlarr: integrationTest('prowlarr'),
    overseerr: integrationTest('overseerr'),
    qbittorrent: integrationTest('qbittorrent'),
  },

  mock: {
    widgets: {
      streams: (): StreamsData => ({
        server: 'Plex',
        service: 'plex',
        transcoding: 1,
        streams: [
          {
            title: 'The Long Winter',
            subtitle: 'S02E05 · Thaw',
            kind: 'video',
            user: 'alex',
            player: 'Living room TV',
            state: 'playing',
            progress: 0.42,
            left: 1680,
            poster: null,
            backdrop: null,
            transcoding: false,
          },
          {
            title: 'Night Train',
            subtitle: '2019',
            user: 'sam',
            player: 'Phone',
            kind: 'video',
            state: 'paused',
            progress: 0.8,
            left: 1200,
            poster: null,
            backdrop: null,
            transcoding: true,
          },
        ],
      }),
      history: (): HistoryData => {
        const ago = (hours: number) => new Date(Date.now() - hours * 3600e3).toISOString();
        return {
          today: { plays: 14, hours: 9.5, users: 4 },
          failures: [],
          items: [
            {
              title: 'The Long Winter',
              subtitle: 'S02E05 · Thaw',
              kind: 'video',
              poster: null,
              user: 'alex',
              player: 'Living room TV',
              from: 'Plex',
              at: ago(0.4),
              playing: true,
              watched: false,
              progress: 0.42,
            },
            {
              title: 'Paper Boats',
              subtitle: '2021',
              kind: 'video',
              poster: null,
              user: 'kim',
              player: 'Bedroom',
              from: 'Jellyfin',
              at: ago(3),
              playing: false,
              watched: true,
              progress: 0.97,
            },
          ],
        };
      },
      popular: (): PopularData => {
        const row = (name: string, detail: string, plays: number, people: number | null) => ({
          name,
          detail,
          plays,
          people,
          hours: plays * 1.5,
          poster: null,
        });
        return {
          server: 'Tracearr',
          days: 30,
          only: null,
          lists: [
            {
              kind: 'movies',
              items: [row('Paper Boats', '2021', 9, 5), row('Night Train', '2019', 6, 4)],
            },
            {
              kind: 'shows',
              items: [row('The Long Winter', '', 31, 3), row('Harbour', '', 18, 4)],
            },
            { kind: 'people', items: [row('alex', '', 42, null), row('sam', '', 23, null)] },
            { kind: 'devices', items: [row('Apple TV', '', 51, 4), row('Android', '', 17, 3)] },
          ],
        };
      },
      alerts: (): AlertsData => ({
        open: 1,
        failures: [],
        items: [
          {
            rule: 'Two streams at once',
            user: 'sam',
            severity: 'warning',
            acknowledged: false,
            from: 'Plex',
            at: new Date(Date.now() - 2 * 3600e3).toISOString(),
          },
        ],
      }),
      library: (): LibraryData => ({
        server: 'Plex',
        counts: [
          { label: 'Movies', count: 812 },
          { label: 'Series', count: 96 },
          { label: 'Episodes', count: 4310 },
        ],
        recent: [
          { title: 'Harbour', poster: null },
          { title: 'Night Train', poster: null },
          { title: 'Signal', poster: null },
        ],
      }),
      upcoming: (): UpcomingData => {
        const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString();
        const art = { poster: null, backdrop: null };
        return {
          server: 'Sonarr',
          service: 'sonarr',
          days: 7,
          items: [
            {
              title: 'The Long Winter',
              subtitle: 'S02E06 · Flood',
              at: day(0.2),
              have: false,
              ...art,
            },
            { title: 'Harbour', subtitle: 'S01E03 · Low Tide', at: day(1), have: false, ...art },
            { title: 'Signal', subtitle: 'S04E10 · Static', at: day(3), have: false, ...art },
          ],
        };
      },
      queue: (): QueueData => ({
        server: 'Radarr',
        total: 2,
        problems: 1,
        items: [
          {
            title: 'Night Train',
            subtitle: '2019',
            progress: 0.63,
            timeLeft: '00:12:40',
            status: 'downloading',
            problem: null,
            poster: null,
            backdrop: null,
          },
          {
            title: 'Paper Boats',
            subtitle: '2021',
            progress: 1,
            timeLeft: '00:00:00',
            status: 'completed',
            problem: 'No files found are eligible for import',
            poster: null,
            backdrop: null,
          },
        ],
      }),
      wanted: (): WantedData => ({
        missing: {
          total: 41,
          items: [
            { title: 'Night Train', subtitle: '2019', kind: 'movie', poster: null },
            { title: 'Harbour', subtitle: 'S01E02 · Spring Tide', kind: 'episode', poster: null },
          ],
        },
        queued: {
          total: 1,
          items: [
            {
              title: 'Paper Boats',
              subtitle: '2021',
              kind: 'movie',
              poster: null,
              download: { progress: 0.63, problem: null, status: 'downloading' },
            },
          ],
        },
        failures: [],
      }),
      calendar: (): CalendarData => {
        const now = new Date();
        const month = (n: number) =>
          new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + n, 1))
            .toISOString()
            .slice(0, 7);
        const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString();
        return {
          from: month(-MONTHS_BACK),
          to: month(MONTHS_AHEAD),
          failures: [],
          items: [
            {
              title: 'Harbour',
              subtitle: 'S01E03 · Low Tide',
              kind: 'episode',
              at: day(0),
              have: false,
              poster: null,
            },
            {
              title: 'Paper Boats',
              subtitle: 'Digital',
              kind: 'movie',
              at: day(2),
              have: true,
              poster: null,
            },
          ],
        };
      },
      torrents: (): TorrentsData => ({
        servers: ['qBittorrent'],
        total: 2,
        down: 4_200_000,
        up: 310_000,
        ratio: 1.26,
        history: { down: [2.1e6, 3.4e6, 3.9e6, 3.6e6, 4.2e6], up: [1e5, 2e5, 2.6e5, 3e5, 3.1e5] },
        failures: [],
        items: [
          {
            name: 'debian-13.2.0-amd64-netinst.iso',
            state: 'downloading',
            progress: 0.37,
            eta: 640,
            ratio: 0.02,
            size: 790_000_000,
            down: 4_200_000,
            up: 10_000,
            server: 'qBittorrent',
          },
          {
            name: 'ubuntu-26.04-live-server-amd64.iso',
            state: 'seeding',
            progress: 1,
            eta: null,
            ratio: 2.4,
            size: 3_100_000_000,
            down: 0,
            up: 300_000,
            server: 'qBittorrent',
          },
        ],
      }),
      requests: (): RequestsData => ({
        server: 'Seerr',
        pending: 2,
        processing: 1,
        available: 40,
        total: 43,
        items: [
          {
            title: 'Harbour',
            kind: 'tv',
            by: 'sam',
            at: new Date(Date.now() - 3600e3).toISOString(),
            year: '2026',
            poster: null,
            backdrop: null,
            avatar: null,
            status: 'pending',
            media: 'requested',
          },
          {
            title: 'Paper Boats',
            kind: 'movie',
            by: 'alex',
            at: new Date(Date.now() - 86400e3).toISOString(),
            year: '2021',
            poster: null,
            backdrop: null,
            avatar: null,
            status: 'completed',
            media: 'available',
          },
        ],
      }),
      indexers: (): IndexersData => ({
        server: 'Prowlarr',
        integrationId: 1,
        test: null,
        failing: 1,
        items: [
          {
            id: 2,
            name: 'Indexer B',
            state: 'failing',
            until: new Date(Date.now() + 1800e3).toISOString(),
            queries: 120,
            grabs: 3,
            responseMs: 2400,
          },
          {
            id: 1,
            name: 'Indexer A',
            state: 'ok',
            until: null,
            queries: 980,
            grabs: 41,
            responseMs: 310,
          },
        ],
      }),
    },
  },
});
