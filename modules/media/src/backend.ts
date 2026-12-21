import { defineModule, type Json, type Status, type WidgetContext } from '@colony/sdk';
import {
  MediaError,
  SERVICE_NAMES,
  connFor,
  connOf,
  identify,
  indexers,
  library,
  queue,
  requests,
  streams,
  upcoming,
  type Count,
  type Download,
  type Indexer,
  type Requests,
  type Service,
  type Stream,
  type Upcoming,
} from './clients.ts';

/**
 * Media: the media stack on the dashboard. Seven integration types (Plex, Jellyfin, Tautulli,
 * Sonarr, Radarr, Prowlarr, Overseerr); a widget is bound to one integration and asks that
 * service when the shell refreshes it. Read-only: nothing is started, approved or deleted
 * from here. Nothing is stored either, apart from two short-lived caches in memory.
 */

export interface StreamsData {
  server: string;
  service: Service;
  streams: Stream[];
  transcoding: number;
}
export interface LibraryData {
  server: string;
  counts: Count[];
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
export interface IndexersData {
  server: string;
  failing: number;
  items: Indexer[];
}

/** Counting a Plex library takes a few requests per section, and it changes slowly. */
const libraryCache = new Map<number, { at: number; counts: Count[] }>();
const LIBRARY_TTL_MS = 10 * 60_000;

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
      const c = connFor(ctx.integration, ['plex', 'jellyfin', 'tautulli']);
      let list = await streams(ctx.sdk, c);
      // Left out here, not in the browser: a public board must not receive the names at all.
      if (options.showUsers === false) list = list.map((s) => ({ ...s, user: '' }));
      return {
        server: ctx.integration!.name,
        service: serviceOf(ctx),
        streams: list,
        transcoding: list.filter((s) => s.transcoding).length,
      };
    },

    async library(_options, ctx): Promise<LibraryData> {
      const c = connFor(ctx.integration, ['plex', 'jellyfin']);
      const id = ctx.integration!.id;
      const hit = libraryCache.get(id);
      if (hit && Date.now() - hit.at < LIBRARY_TTL_MS)
        return { server: ctx.integration!.name, counts: hit.counts };
      const counts = await library(ctx.sdk, c);
      libraryCache.set(id, { at: Date.now(), counts });
      return { server: ctx.integration!.name, counts };
    },

    async upcoming(options, ctx): Promise<UpcomingData> {
      const c = connFor(ctx.integration, ['sonarr', 'radarr']);
      const days = daysOf(options.days);
      return {
        server: ctx.integration!.name,
        service: serviceOf(ctx),
        days,
        items: await upcoming(ctx.sdk, c, days),
      };
    },

    async queue(_options, ctx): Promise<QueueData> {
      const c = connFor(ctx.integration, ['sonarr', 'radarr']);
      const q = await queue(ctx.sdk, c);
      return {
        server: ctx.integration!.name,
        total: q.total,
        problems: q.items.filter((i) => i.problem).length,
        items: q.items,
      };
    },

    async requests(_options, ctx): Promise<RequestsData> {
      const c = connFor(ctx.integration, ['overseerr']);
      return { server: ctx.integration!.name, ...(await requests(ctx.sdk, c)) };
    },

    async indexers(_options, ctx): Promise<IndexersData> {
      const c = connFor(ctx.integration, ['prowlarr']);
      const items = await indexers(ctx.sdk, c);
      return {
        server: ctx.integration!.name,
        failing: items.filter((i) => i.state === 'failing').length,
        items,
      };
    },
  },

  integrations: {
    plex: integrationTest('plex'),
    jellyfin: integrationTest('jellyfin'),
    tautulli: integrationTest('tautulli'),
    sonarr: integrationTest('sonarr'),
    radarr: integrationTest('radarr'),
    prowlarr: integrationTest('prowlarr'),
    overseerr: integrationTest('overseerr'),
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
            user: 'alex',
            player: 'Living room TV',
            state: 'playing',
            progress: 0.42,
            transcoding: false,
          },
          {
            title: 'Night Train',
            subtitle: '2019',
            user: 'sam',
            player: 'Phone',
            state: 'paused',
            progress: 0.8,
            transcoding: true,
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
      }),
      upcoming: (): UpcomingData => {
        const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString();
        return {
          server: 'Sonarr',
          service: 'sonarr',
          days: 7,
          items: [
            { title: 'The Long Winter', subtitle: 'S02E06 · Flood', at: day(0.2), have: false },
            { title: 'Harbour', subtitle: 'S01E03 · Low Tide', at: day(1), have: false },
            { title: 'Signal', subtitle: 'S04E10 · Static', at: day(3), have: false },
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
          },
          {
            title: 'Paper Boats',
            subtitle: '2021',
            progress: 1,
            timeLeft: '00:00:00',
            status: 'completed',
            problem: 'No files found are eligible for import',
          },
        ],
      }),
      requests: (): RequestsData => ({
        server: 'Overseerr',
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
          },
          {
            title: 'Paper Boats',
            kind: 'movie',
            by: 'alex',
            at: new Date(Date.now() - 86400e3).toISOString(),
          },
        ],
      }),
      indexers: (): IndexersData => ({
        server: 'Prowlarr',
        failing: 1,
        items: [
          {
            name: 'Indexer B',
            state: 'failing',
            until: new Date(Date.now() + 1800e3).toISOString(),
            queries: 120,
            grabs: 3,
            responseMs: 2400,
          },
          { name: 'Indexer A', state: 'ok', until: null, queries: 980, grabs: 41, responseMs: 310 },
        ],
      }),
    },
  },
});
