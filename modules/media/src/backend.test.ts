import { readFileSync } from 'node:fs';
import type { Json, Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpRequest } from '@colony/sdk/testing';
import { describe, expect, it } from 'vitest';
import module, {
  type AlertsData,
  type CalendarData,
  type HistoryData,
  type IndexersData,
  type LibraryData,
  type PopularData,
  type QueueData,
  type RequestsData,
  type StreamsData,
  type TorrentsData,
  type UpcomingData,
  type WantedData,
} from './backend.ts';
import type { Service } from './clients.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const HOSTS: Record<Service, string> = {
  plex: 'plex.lan:32400',
  jellyfin: 'jelly.lan:8096',
  tautulli: 'tautulli.lan:8181',
  tracearr: 'tracearr.lan:3000',
  sonarr: 'sonarr.lan:8989',
  radarr: 'radarr.lan:7878',
  prowlarr: 'prowlarr.lan:9696',
  overseerr: 'seerr.lan:5055',
  qbittorrent: 'qb.lan:8080',
};
const KEY = 'k3y-s3cret';

let nextId = 1;
const integration = (
  service: Service,
  over: Partial<WidgetIntegration> = {},
): WidgetIntegration => ({
  id: nextId++,
  type: `media.${service}`,
  name: `My ${service}`,
  // A trailing slash and a URL base, as people type them.
  config: {
    url: `http://${HOSTS[service]}/base/`,
    ...(service === 'qbittorrent' ? { username: 'admin' } : {}),
  },
  secrets: { apiKey: KEY },
  ...over,
});

const soon = (hours: number) => new Date(Date.now() + hours * 3600_000).toISOString();
const images = (name: string) => [
  { coverType: 'fanart', remoteUrl: `https://image.tmdb.org/t/p/original/${name}-wide.jpg` },
  {
    coverType: 'poster',
    url: `/MediaCover/1/${name}.jpg`,
    remoteUrl: `https://image.tmdb.org/t/p/original/${name}.jpg`,
  },
];

/** What each service answers, by path (after the URL base, without the query). */
const ANSWERS: Record<string, unknown> = {
  // Plex
  'plex /': {
    MediaContainer: {
      friendlyName: 'Attic',
      version: '1.41.0.8994-f2c27da23',
      machineIdentifier: 'x',
    },
  },
  'plex /status/sessions': {
    MediaContainer: {
      size: 2,
      Metadata: [
        {
          type: 'episode',
          title: 'Thaw',
          thumb: '/library/metadata/3/thumb/1',
          grandparentThumb: '/library/metadata/1/thumb/1',
          art: '/library/metadata/1/art/1',
          grandparentTitle: 'The Long Winter',
          parentIndex: 2,
          index: 5,
          viewOffset: 600_000,
          duration: 2_400_000,
          User: { title: 'alex' },
          Player: { title: 'Living room', state: 'playing' },
          TranscodeSession: { videoDecision: 'transcode' },
        },
        {
          type: 'movie',
          title: 'Night Train',
          year: 2019,
          viewOffset: 0,
          duration: 0,
          User: { title: 'sam' },
          Player: { product: 'Plex Web', state: 'paused' },
          TranscodeSession: { videoDecision: 'copy' },
        },
      ],
    },
  },
  'plex /library/sections': {
    MediaContainer: {
      Directory: [
        { key: '1', type: 'movie', title: 'Movies' },
        { key: '2', type: 'show', title: 'TV' },
        { key: '3', type: 'photo', title: 'Photos' },
      ],
    },
  },
  'plex /library/sections/1/all': { MediaContainer: { size: 0, totalSize: 812 } },
  'plex /library/sections/2/all': { MediaContainer: { size: 0, totalSize: 96 } },
  'plex /library/sections/2/all type=4': { MediaContainer: { size: 0, totalSize: 4310 } },
  // Jellyfin
  'jellyfin /System/Info': { ServerName: 'Cellar', Version: '10.10.3' },
  'jellyfin /Sessions': [
    { UserName: 'idle', DeviceName: 'Tablet' },
    {
      UserName: 'kim',
      DeviceName: 'Bedroom',
      NowPlayingItem: {
        Type: 'Movie',
        Name: 'Paper Boats',
        ProductionYear: 2021,
        RunTimeTicks: 1000,
      },
      PlayState: { PositionTicks: 250, IsPaused: true, PlayMethod: 'DirectPlay' },
    },
  ],
  'jellyfin /Items/Counts': { MovieCount: 10, SeriesCount: 2, EpisodeCount: 40, SongCount: 0 },
  // Tautulli
  'tautulli /api/v2 get_tautulli_info': {
    response: { result: 'success', data: { tautulli_version: 'v2.15.1' } },
  },
  'tautulli /api/v2 get_home_stats': {
    response: {
      result: 'success',
      data: [
        {
          stat_id: 'top_movies',
          rows: [
            {
              title: 'Paper Boats',
              year: 2021,
              rating_key: 5,
              total_plays: 6,
              total_duration: 7200,
              users_watched: '',
            },
          ],
        },
        { stat_id: 'popular_movies', rows: [{ rating_key: 5, users_watched: 3 }] },
        { stat_id: 'top_users', rows: [{ friendly_name: 'Jo', user: 'jo', total_plays: 9 }] },
        { stat_id: 'top_platforms', rows: [{ platform: 'Roku', total_plays: 9 }] },
      ],
    },
  },
  'tautulli /api/v2 get_activity': {
    response: {
      result: 'success',
      data: {
        stream_count: '1',
        sessions: [
          {
            media_type: 'episode',
            title: 'Low Tide',
            grandparent_title: 'Harbour',
            parent_media_index: '1',
            media_index: '3',
            friendly_name: 'Jo',
            player: 'Chromecast',
            state: 'buffering',
            progress_percent: '37',
            transcode_decision: 'direct play',
          },
        ],
      },
    },
  },
  // Tracearr
  'tracearr /api/v1/public/health': {
    status: 'ok',
    version: '3.3.3',
    servers: [
      { id: 'a', name: 'Attic', type: 'plex', online: true, activeStreams: 1 },
      { id: 'b', name: 'Cellar', type: 'jellyfin', online: false, activeStreams: 0 },
    ],
  },
  'tracearr /api/v1/public/streams': {
    data: [
      {
        serverId: 'a',
        serverName: 'Attic',
        username: 'alex',
        mediaTitle: 'Thaw',
        mediaType: 'episode',
        showTitle: 'The Long Winter',
        seasonNumber: 2,
        episodeNumber: 5,
        state: 'playing',
        progressMs: 600_000,
        durationMs: 2_400_000,
        isTranscode: true,
        videoDecision: 'transcode',
        player: 'Living room',
      },
      {
        serverId: 'b',
        serverName: 'Cellar',
        username: 'kim',
        mediaTitle: 'Slow Song',
        mediaType: 'track',
        artistName: 'The Band',
        state: 'paused',
        progressMs: 0,
        durationMs: null,
        isTranscode: true,
        videoDecision: null,
        player: null,
        device: 'Phone',
      },
    ],
    summary: { total: 2 },
  },
  'tracearr /api/v1/public/stats/today': {
    activeStreams: 2,
    todayPlays: 14,
    watchTimeHours: 9.5,
    alertsLast24h: 1,
    activeUsersToday: 4,
  },
  'tracearr /api/v1/public/history': {
    data: [
      {
        serverName: 'Attic',
        state: 'stopped',
        mediaTitle: 'Night Train',
        mediaType: 'movie',
        year: 2019,
        progressMs: 900,
        totalDurationMs: 1000,
        startedAt: soon(-3),
        stoppedAt: soon(-1),
        watched: true,
        player: 'Plex Web',
        user: { username: 'sam' },
      },
      {
        serverName: 'Attic',
        state: 'playing',
        mediaTitle: 'Thaw',
        mediaType: 'episode',
        showTitle: 'The Long Winter',
        seasonNumber: 2,
        episodeNumber: 5,
        progressMs: 250,
        totalDurationMs: 1000,
        startedAt: soon(-2),
        stoppedAt: null,
        watched: false,
        player: 'Living room',
        user: { username: 'alex' },
      },
    ],
    meta: { total: 2, page: 1, pageSize: 20 },
  },
  'tracearr /api/v1/public/violations': {
    data: [
      {
        serverName: 'Attic',
        severity: 'low',
        acknowledged: true,
        data: { ip: '203.0.113.9' },
        createdAt: soon(-1),
        rule: { type: 'geo_restriction', name: 'Abroad' },
        user: { username: 'kim' },
      },
      {
        serverName: 'Attic',
        severity: 'high',
        acknowledged: false,
        data: { ip: '203.0.113.7' },
        createdAt: soon(-5),
        rule: { type: 'concurrent_streams', name: '' },
        user: { username: 'sam' },
      },
    ],
    meta: { total: 2, page: 1, pageSize: 100 },
  },
  // Sonarr
  'sonarr /api/v3/system/status': { appName: 'Sonarr', version: '4.0.11' },
  'sonarr /api/v3/calendar': [
    {
      series: { title: 'Signal' },
      seasonNumber: 4,
      episodeNumber: 10,
      title: 'Static',
      airDateUtc: soon(30),
      hasFile: false,
    },
    {
      series: { title: 'Harbour' },
      seasonNumber: 1,
      episodeNumber: 3,
      title: 'Low Tide',
      airDateUtc: soon(2),
      hasFile: true,
    },
    { series: { title: 'No date' }, seasonNumber: 1, episodeNumber: 1, title: 'TBA' },
  ],
  'sonarr /api/v3/queue': {
    totalRecords: 2,
    records: [
      {
        series: { title: 'Signal' },
        episode: { seasonNumber: 4, episodeNumber: 9, title: 'Noise' },
        size: 1000,
        sizeleft: 250,
        timeleft: '00:05:00',
        status: 'downloading',
        trackedDownloadStatus: 'ok',
      },
      {
        title: 'Harbour.S01E02.1080p',
        size: 500,
        sizeleft: 0,
        status: 'completed',
        trackedDownloadStatus: 'warning',
        statusMessages: [{ title: 'x', messages: ['No files found are eligible for import'] }],
      },
    ],
  },
  'sonarr /api/v3/wanted/missing': {
    totalRecords: 40,
    records: [
      {
        series: { title: 'Harbour', images: images('harbour') },
        seasonNumber: 1,
        episodeNumber: 2,
        title: 'Spring Tide',
      },
    ],
  },
  // Radarr
  'radarr /api/v3/wanted/missing': {
    totalRecords: 2,
    records: [
      { title: 'Night Train', year: 2019, images: images('train') },
      { title: 'Zero', year: 0, images: [{ coverType: 'poster', remoteUrl: 'http://x/y.jpg' }] },
    ],
  },
  'radarr /api/v3/system/status': { appName: 'Radarr', version: '5.14.0' },
  'radarr /api/v3/calendar': [
    {
      title: 'Paper Boats',
      year: 2021,
      inCinemas: '2021-03-01T00:00:00Z',
      digitalRelease: soon(50),
      hasFile: false,
    },
    { title: 'Old One', year: 1999, inCinemas: '1999-01-01T00:00:00Z' },
  ],
  'radarr /api/v3/queue': { totalRecords: 0, records: [] },
  // Prowlarr
  'prowlarr /api/v1/system/status': { appName: 'Prowlarr', version: '1.28.2' },
  'prowlarr /api/v1/indexer': [
    { id: 1, name: 'Alpha', enable: true },
    { id: 2, name: 'Beta', enable: true },
    { id: 3, name: 'Gamma', enable: false },
  ],
  'prowlarr /api/v1/indexerstatus': [
    { indexerId: 2, disabledTill: soon(1) },
    { indexerId: 1, disabledTill: soon(-5) },
  ],
  'prowlarr /api/v1/indexerstats': {
    indexers: [
      { indexerId: 1, numberOfQueries: 980, numberOfGrabs: 41, averageResponseTime: 310.4 },
    ],
  },
  'prowlarr /api/v1/indexer/testall': [
    { id: 1, isValid: true, validationFailures: [] },
    { id: 2, isValid: false, validationFailures: [{ errorMessage: 'Unable to connect.' }] },
  ],
  // qBittorrent
  'qbittorrent /api/v2/app/version': 'v5.3.1',
  'qbittorrent /api/v2/torrents/info': [
    {
      name: 'done.iso',
      state: 'stalledUP',
      progress: 1,
      eta: 8640000,
      ratio: 2.5,
      size: 100,
      dlspeed: 0,
      upspeed: 7,
    },
    {
      name: 'half.iso',
      state: 'downloading',
      progress: 0.5,
      eta: 60,
      ratio: 0,
      size: 100,
      dlspeed: 5,
      upspeed: 0,
    },
    { name: 'stuck.iso', state: 'stalledDL', progress: 0.1, eta: 8640000, ratio: -1 },
    { name: 'old.iso', state: 'pausedUP', progress: 1, eta: 0 },
  ],
  'qbittorrent /api/v2/sync/maindata': {
    rid: 1,
    full_update: true,
    server_state: { dl_info_speed: 11, up_info_speed: 12, global_ratio: '1.26' },
  },
  // Seerr
  'overseerr /api/v1/status': { version: '1.33.2' },
  'overseerr /api/v1/request/count': { total: 43, pending: 2, processing: 1, available: 40 },
  'overseerr /api/v1/request': {
    results: [
      {
        id: 2,
        type: 'tv',
        status: 1,
        createdAt: soon(-1),
        media: { tmdbId: 7, mediaType: 'tv', status: 2 },
        requestedBy: { displayName: 'sam', avatar: '/avatarproxy/1' },
      },
      {
        id: 1,
        type: 'movie',
        status: 5,
        createdAt: soon(-20),
        media: { tmdbId: 9, status: 5 },
        requestedBy: { email: 'a@example.com', avatar: 'https://plex.tv/users/1/avatar' },
      },
    ],
  },
  'overseerr /api/v1/tv/7': { name: 'Harbour', posterPath: '/../evil' },
  'overseerr /api/v1/movie/9': {
    title: 'Paper Boats',
    releaseDate: '2021-03-01',
    posterPath: '/boats.jpg',
    backdropPath: '/sea.jpg',
  },
};

interface Answer {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
}

/** qBittorrent signs in with a form and a cookie; `sid` changes when a session ends. */
const qb = { sid: 'one' };

function setup(
  over: (req: FakeHttpRequest, service: Service) => Answer | undefined = () => undefined,
) {
  const core = createFakeCore(module, {
    manifest,
    integrationHosts: Object.values(HOSTS),
    http: (req) => {
      const u = new URL(req.url);
      const service = (Object.keys(HOSTS) as Service[]).find((s) => HOSTS[s] === u.host)!;
      const custom = over(req, service);
      if (custom) return custom;
      // Every service must get its key the way it wants it.
      const h = req.headers ?? {};
      if (service === 'qbittorrent' && u.pathname.endsWith('/auth/login')) {
        const form = new URLSearchParams(req.body);
        if (req.method !== 'POST' || form.get('username') !== 'admin') return { status: 404 };
        return form.get('password') === KEY
          ? {
              status: 204,
              headers: { 'set-cookie': `QBT_SID_8080=${qb.sid}+/=; HttpOnly; path=/` },
            }
          : { status: 401, body: 'Unauthorized' };
      }
      if (service === 'qbittorrent') {
        const ok =
          h.cookie === `QBT_SID_8080=${qb.sid}+/=` || h.authorization === 'Bearer qbt_goodkey';
        if (!ok) return { status: h.authorization ? 401 : 403, body: 'Forbidden' };
      }
      const authed =
        service === 'qbittorrent' // checked above
          ? true
          : service === 'plex'
            ? h['x-plex-token'] === KEY
            : service === 'jellyfin'
              ? h.authorization === `MediaBrowser Token="${KEY}"`
              : service === 'tracearr'
                ? h.authorization === `Bearer ${KEY}`
                : service === 'tautulli'
                  ? u.searchParams.get('apikey') === KEY
                  : h['x-api-key'] === KEY;
      if (!authed) return { status: 401 };
      if (!u.pathname.startsWith('/base')) return { status: 404 };
      const path = u.pathname.slice('/base'.length) || '/';
      const extra =
        u.searchParams.get('cmd') ??
        (u.searchParams.get('type') ? `type=${u.searchParams.get('type')}` : '');
      const answer = ANSWERS[`${service} ${path}${extra ? ` ${extra}` : ''}`];
      if (answer === undefined) return { status: 404 };
      return { body: typeof answer === 'string' ? answer : JSON.stringify(answer) };
    },
  });
  return core;
}

describe('media', () => {
  it('shows what is playing on Plex, Jellyfin and Tautulli in one shape', async () => {
    const core = setup();
    const plex = (await core.widget('streams', {}, integration('plex'))) as StreamsData;
    expect(plex).toMatchObject({ server: 'My plex', service: 'plex', transcoding: 1 });
    expect(plex.streams).toMatchObject([
      {
        title: 'The Long Winter',
        subtitle: 'S02E05 · Thaw',
        user: 'alex',
        player: 'Living room',
        state: 'playing',
        progress: 0.25,
        left: 1800,
        kind: 'video',
        transcoding: true,
      },
      {
        title: 'Night Train',
        subtitle: '2019',
        user: 'sam',
        player: 'Plex Web',
        state: 'paused',
        progress: null,
        transcoding: false,
      },
    ]);

    const jelly = (await core.widget('streams', {}, integration('jellyfin'))) as StreamsData;
    expect(jelly.streams).toMatchObject([
      {
        title: 'Paper Boats',
        subtitle: '2021',
        user: 'kim',
        player: 'Bedroom',
        state: 'paused',
        progress: 0.25,
        transcoding: false,
      },
    ]);

    const tautulli = (await core.widget('streams', {}, integration('tautulli'))) as StreamsData;
    expect(tautulli.streams[0]).toMatchObject({
      title: 'Harbour',
      subtitle: 'S01E03 · Low Tide',
      user: 'Jo',
      state: 'buffering',
      progress: 0.37,
      transcoding: false,
    });
  });

  it("lists the streams of all of Tracearr's servers", async () => {
    const core = setup();
    const d = (await core.widget('streams', {}, integration('tracearr'))) as StreamsData;
    expect(d.transcoding).toBe(1);
    expect(d.streams).toMatchObject([
      {
        title: 'The Long Winter',
        subtitle: 'S02E05 · Thaw',
        user: 'alex',
        player: 'Living room',
        state: 'playing',
        progress: 0.25,
        transcoding: true,
        from: 'Attic',
      },
      {
        title: 'Slow Song',
        kind: 'music',
        left: null,
        subtitle: 'The Band',
        user: 'kim',
        player: 'Phone',
        state: 'paused',
        progress: null,
        transcoding: false, // only the sound is converted
        from: 'Cellar',
      },
    ]);
  });

  describe('pictures of the media server', () => {
    const PNG = Buffer.from('a picture').toString('base64');
    const pictures = (type = 'image/jpeg', body = PNG) =>
      setup((req) =>
        req.encoding === 'base64' ? { headers: { 'content-type': type }, body } : undefined,
      );
    const asked = (core: ReturnType<typeof setup>) =>
      core.httpCalls.filter((c) => c.encoding === 'base64').map((c) => new URL(c.url));
    /** Another address each time: pictures are remembered per server. */
    let n = 0;
    const fresh = (service: Service) =>
      integration(service, { secrets: { apiKey: KEY }, config: { url: at(service, ++n) } });
    const at = (service: Service, id: number) => `http://${HOSTS[service]}/base/${id}/..`;

    it("puts small ones in the data, once asked for and without the server's key", async () => {
      const core = pictures();
      const plex = fresh('plex');
      const d = (await core.widget('streams', {}, plex)) as StreamsData;
      expect(d.streams[0]).toMatchObject({
        poster: `data:image/jpeg;base64,${PNG}`,
        backdrop: `data:image/jpeg;base64,${PNG}`,
      });
      // It has none.
      expect(d.streams[1]).toMatchObject({ poster: null, backdrop: null });
      const urls = asked(core);
      // The series' poster, not the episode's still.
      expect(urls.map((u) => u.searchParams.get('url'))).toEqual([
        '/library/metadata/1/thumb/1',
        '/library/metadata/1/art/1',
      ]);
      expect(urls[0]!.pathname).toContain('/photo/:/transcode');
      expect(JSON.stringify(d) + urls.join()).not.toContain(KEY);
      await core.widget('streams', {}, plex);
      expect(asked(core)).toHaveLength(2);
    });

    it('leaves out what is not a small picture, and all of them when asked to', async () => {
      for (const core of [
        pictures('image/svg+xml'),
        pictures('text/html'),
        pictures('image/png', 'A'.repeat(200_000)),
      ]) {
        const d = (await core.widget('streams', {}, fresh('plex'))) as StreamsData;
        expect(d.streams[0]).toMatchObject({ title: 'The Long Winter', poster: null });
      }
      const core = pictures();
      await core.widget('streams', { showPosters: false }, fresh('plex'));
      expect(asked(core)).toHaveLength(0);
    });

    it("asks Tracearr's own server only", async () => {
      const from = async (posterUrl: string) => {
        const core = setup((req) => {
          if (req.encoding === 'base64')
            return { headers: { 'content-type': 'image/webp' }, body: PNG };
          if (!req.url.includes('/streams')) return undefined;
          const s = { serverId: 'a', mediaTitle: 'X', mediaType: 'movie', posterUrl };
          return { body: JSON.stringify({ data: [s] }) };
        });
        const tracearr = integration('tracearr');
        const d = (await core.widget('streams', {}, tracearr)) as StreamsData;
        return [d.streams[0]!.poster, asked(core).map(String)] as const;
      };
      const own = `http://${HOSTS.tracearr}/base/api/v1/images/proxy?server=a&url=y`;
      const data = `data:image/webp;base64,${PNG}`;
      expect(await from('/api/v1/images/proxy?server=a&url=y')).toEqual([data, [own]]);
      expect(await from('https://elsewhere.example/x.jpg')).toEqual([null, []]);
      expect(await from('javascript:alert(1)')).toEqual([null, []]);
    });

    it('shows what was added last, a series once', async () => {
      const added = (title: string, k: number, show = '') => ({
        title,
        type: show ? 'episode' : 'movie',
        ...(show ? { grandparentTitle: show } : {}),
        thumb: `/library/metadata/${k}/thumb/1`,
      });
      const core = setup((req) =>
        req.encoding === 'base64'
          ? { headers: { 'content-type': 'image/jpeg' }, body: PNG }
          : req.url.includes('/recentlyAdded')
            ? {
                body: JSON.stringify({
                  MediaContainer: {
                    Metadata: [
                      added('E2', 71, 'Harbour'),
                      added('E1', 72, 'Harbour'),
                      added('Zero', 73),
                    ],
                  },
                }),
              }
            : undefined,
      );
      const plex = fresh('plex');
      const d = (await core.widget('library', {}, plex)) as LibraryData;
      expect(d.recent.map((r) => [r.title, r.poster?.slice(0, 15)])).toEqual([
        ['Harbour', 'data:image/jpeg'],
        ['Zero', 'data:image/jpeg'],
      ]);
      const bare = (await core.widget('library', { showRecent: false }, plex)) as LibraryData;
      expect(bare).toMatchObject({ counts: d.counts, recent: [] });
    });
  });

  it("shows Tracearr's history, what is on now first, with today's numbers", async () => {
    const core = setup();
    const d = (await core.widget('history', {}, [integration('tracearr')])) as HistoryData;
    expect(d.today).toEqual({ plays: 14, hours: 9.5, users: 4 });
    expect(d.items.map((i) => [i.title, i.user, i.playing, i.watched, i.progress])).toEqual([
      ['The Long Winter', 'alex', true, false, 0.25],
      ['Night Train', 'sam', false, true, 0.9],
    ]);
    const asked = core.httpCalls.find((c) => c.url.includes('/stats/today'))!;
    expect(new URL(asked.url).searchParams.get('timezone')).toBe('UTC');

    const calls = core.httpCalls.length;
    const bare = (await core.widget(
      'history',
      { showToday: false, showUsers: false },
      integration('tracearr'),
    )) as HistoryData;
    expect(bare.today).toBeNull();
    expect(bare.items.map((i) => i.user)).toEqual(['', '']);
    expect(core.httpCalls.length).toBe(calls + 1);
  });

  it('shows the posters of the history, unless they are switched off', async () => {
    const core = setup((req) => {
      if (req.encoding) return { headers: { 'content-type': 'image/png' }, body: 'cG9zdGVy' };
      if (!req.url.includes('/history')) return undefined;
      const p = { mediaType: 'movie', mediaTitle: 'Night Train', stoppedAt: soon(-1) };
      const own = { ...p, posterUrl: '/api/v1/images/proxy?url=history' };
      const other = { ...p, posterUrl: 'https://elsewhere.example/x.jpg' };
      return { body: JSON.stringify({ data: [own, other] }) };
    });
    const posters = async (options: Record<string, Json>) =>
      ((await core.widget('history', options, integration('tracearr'))) as HistoryData).items.map(
        (i) => i.poster,
      );
    expect(await posters({ showPosters: false })).toEqual([null, null]);
    expect(core.httpCalls.filter((c) => c.encoding)).toHaveLength(0);
    expect(await posters({})).toEqual(['data:image/png;base64,cG9zdGVy', null]);
  });

  it("still shows the history without today's numbers", async () => {
    const core = setup((req) => (req.url.includes('/stats/') ? { status: 500 } : undefined));
    const d = (await core.widget('history', {}, integration('tracearr'))) as HistoryData;
    expect(d).toMatchObject({ today: null, failures: [] });
    expect(d.items).toHaveLength(2);
  });

  describe('most watched', () => {
    const play = (id: number, over: Record<string, unknown> = {}) => ({
      id: String(id),
      mediaType: 'movie',
      mediaTitle: 'Night Train',
      year: 2019,
      durationMs: 3600_000,
      posterUrl: '/api/v1/images/proxy?server=a&url=x',
      platform: 'Android',
      user: { id: 'u1', username: 'sam' },
      ...over,
    });
    const show = { mediaType: 'episode', mediaTitle: 'Thaw', showTitle: 'Harbour', year: null };
    const kim = { user: { id: 'u2', username: 'kim' } };
    const history = (total: number, page: (n: number) => unknown[]) =>
      setup((req, s) => {
        const u = new URL(req.url);
        if (s !== 'tracearr') return undefined;
        if (req.encoding) return { headers: { 'content-type': 'image/png' }, body: 'cG9zdGVy' };
        const n = Number(u.searchParams.get('page'));
        return { body: JSON.stringify({ data: page(n), meta: { total, page: n } }) };
      });
    const pages = (core: ReturnType<typeof setup>) => core.httpCalls.filter((c) => !c.encoding);
    const names = (d: PopularData, kind: string) =>
      d.lists.find((l) => l.kind === kind)!.items.map((i) => [i.name, i.plays, i.people]);

    it("counts Tracearr's history, once for several widgets", async () => {
      const core = history(105, (n) =>
        n === 1
          ? [
              play(1),
              play(2, { ...kim, platform: 'Apple TV' }),
              play(3, { ...show, posterUrl: 'javascript:alert(1)' }),
              play(4, { durationMs: 60_000 }), // too short to count
            ]
          : [play(3, show), play(5, { ...show, ...kim }), play(6, show)],
      );
      const tracearr = integration('tracearr');
      const [d, people] = (await Promise.all([
        core.widget('popular', {}, tracearr),
        core.widget('popular', { show: 'people' }, tracearr),
      ])) as [PopularData, PopularData];
      expect(pages(core)).toHaveLength(2);
      expect(names(d, 'movies')).toEqual([['Night Train', 2, 2]]);
      expect(names(d, 'shows')).toEqual([['Harbour', 3, 2]]);
      expect(names(d, 'devices')).toEqual([
        ['Android', 4, 2],
        ['Apple TV', 1, 1],
      ]);
      expect(people.lists.map((l) => l.kind)).toEqual(['people']);
      expect(names(people, 'people')).toEqual([
        ['sam', 3, null],
        ['kim', 2, null],
      ]);
      expect(d).toMatchObject({ days: 30, only: null });
      expect(d.lists[0]!.items[0]).toMatchObject({
        detail: '2019',
        hours: 2,
        poster: 'data:image/png;base64,cG9zdGVy',
      });
      expect(d.lists[1]!.items[0]!.poster).toBeNull();
      const asked = new URL(core.httpCalls[0]!.url).searchParams;
      const from = Date.now() - Date.parse(asked.get('startDate')!);
      expect(Math.round(from / 86400_000)).toBe(30);
    });

    it('stops at the latest 1,000 plays, and says so', async () => {
      const core = history(5000, (n) => [play(n)]);
      const d = (await core.widget(
        'popular',
        { period: '90' },
        integration('tracearr', {
          name: 'Busy',
          config: { url: `http://${HOSTS.tracearr}/base/busy` },
        }),
      )) as PopularData;
      expect(pages(core)).toHaveLength(10);
      expect(d).toMatchObject({ server: 'Busy', days: 90, only: 1000 });
    });

    it("takes Tautulli's rankings, and leaves the names out when asked to", async () => {
      const core = setup();
      const d = (await core.widget(
        'popular',
        { period: '7', showUsers: false },
        integration('tautulli'),
      )) as PopularData;
      expect(d.lists.map((l) => l.kind)).toEqual(['movies', 'shows', 'devices']);
      expect(names(d, 'movies')).toEqual([['Paper Boats', 6, 3]]);
      expect(names(d, 'devices')).toEqual([['Roku', 9, null]]);
      expect(JSON.stringify(d)).not.toContain('Jo');
      const url = new URL(core.httpCalls[0]!.url);
      expect(url.searchParams.get('time_range')).toBe('7');
    });

    it('tries again after a failure', async () => {
      let down = true;
      const core = setup(() => (down ? { status: 502 } : undefined));
      const t = integration('tautulli');
      await expect(core.widget('popular', {}, t)).rejects.toThrow('HTTP 502');
      down = false;
      expect(await core.widget('popular', {}, t)).toBeTruthy();
    });
  });

  it('shows broken rules, by default those nobody acknowledged', async () => {
    const core = setup();
    const tracearr = integration('tracearr');
    const open = (await core.widget('alerts', {}, tracearr)) as AlertsData;
    expect(open.open).toBe(1);
    expect(open.items).toMatchObject([
      { rule: 'concurrent streams', user: 'sam', severity: 'high', acknowledged: false },
    ]);
    const all = (await core.widget(
      'alerts',
      { show: 'all', showUsers: false },
      tracearr,
    )) as AlertsData;
    expect(all.items.map((a) => [a.rule, a.user])).toEqual([
      ['concurrent streams', ''],
      ['Abroad', ''],
    ]);
    // Addresses and the like stay in Tracearr.
    expect(JSON.stringify(all)).not.toContain('203.0.113');
  });

  it('leaves the names out when asked to', async () => {
    const core = setup();
    const d = (await core.widget(
      'streams',
      { showUsers: false },
      integration('plex'),
    )) as StreamsData;
    expect(d.streams.map((s) => s.user)).toEqual(['', '']);
  });

  it('counts libraries, and asks Plex only now and then', async () => {
    const core = setup();
    const plex = integration('plex');
    expect(((await core.widget('library', {}, plex)) as LibraryData).counts).toEqual([
      { label: 'Movies', count: 812 },
      { label: 'Series', count: 96 },
      { label: 'Episodes', count: 4310 },
    ]);
    const calls = core.httpCalls.length;
    await core.widget('library', {}, plex);
    expect(core.httpCalls.length).toBe(calls);
    expect(
      ((await core.widget('library', {}, integration('jellyfin'))) as LibraryData).counts,
    ).toEqual([
      { label: 'Movies', count: 10 },
      { label: 'Series', count: 2 },
      { label: 'Episodes', count: 40 },
    ]);
  });

  it('lists upcoming episodes and movies in order', async () => {
    const core = setup();
    const tv = (await core.widget('upcoming', { days: 3 }, integration('sonarr'))) as UpcomingData;
    expect(tv.days).toBe(3);
    expect(tv.items.map((i) => [i.title, i.subtitle, i.have])).toEqual([
      ['Harbour', 'S01E03 · Low Tide', true],
      ['Signal', 'S04E10 · Static', false],
    ]);
    const call = new URL(core.httpCalls.at(-1)!.url);
    expect(call.searchParams.get('includeSeries')).toBe('true');
    const span =
      Date.parse(call.searchParams.get('end')!) - Date.parse(call.searchParams.get('start')!);
    expect(span).toBe(4 * 86400_000);

    const movies = (await core.widget('upcoming', {}, integration('radarr'))) as UpcomingData;
    expect(movies.items.map((i) => [i.title, i.subtitle])).toEqual([
      ['Paper Boats', 'Digital · 2021'],
    ]);
  });

  it('shows downloads and the ones that are stuck', async () => {
    const core = setup();
    const q = (await core.widget('queue', {}, integration('sonarr'))) as QueueData;
    expect(q).toMatchObject({ total: 2, problems: 1 });
    expect(q.items).toEqual([
      {
        title: 'Signal',
        subtitle: 'S04E09 · Noise',
        progress: 0.75,
        timeLeft: '00:05:00',
        status: 'downloading',
        problem: null,
        poster: null,
        backdrop: null,
      },
      {
        title: 'Harbour.S01E02.1080p',
        subtitle: '',
        progress: 1,
        timeLeft: '',
        status: 'completed',
        problem: 'No files found are eligible for import',
        poster: null,
        backdrop: null,
      },
    ]);
    expect(await core.widget('queue', {}, integration('radarr'))).toMatchObject({
      total: 0,
      items: [],
    });
  });

  it('shows requests with what became of them, looked up once', async () => {
    const core = setup();
    const seerr = integration('overseerr');
    const r = (await core.widget('requests', {}, seerr)) as RequestsData;
    expect(r).toMatchObject({ pending: 2, processing: 1, available: 40, total: 43 });
    expect(r.items.map((i) => [i.title, i.kind, i.by])).toEqual([
      ['Harbour', 'tv', 'sam'],
      ['Paper Boats', 'movie', 'a@example.com'],
    ]);
    // A path that isn't a picture's, and a picture only Seerr itself can serve, are left out.
    expect(r.items[0]).toMatchObject({
      status: 'pending',
      media: 'requested',
      year: '',
      poster: null,
      avatar: null,
    });
    expect(r.items[1]).toMatchObject({
      status: 'completed',
      media: 'available',
      year: '2021',
      poster: 'https://image.tmdb.org/t/p/w185/boats.jpg',
      backdrop: 'https://image.tmdb.org/t/p/w780/sea.jpg',
      avatar: 'https://plex.tv/users/1/avatar',
    });
    const before = core.httpCalls.length;
    await core.widget('requests', {}, seerr);
    expect(core.httpCalls.length - before).toBe(3); // the count and two lists; titles are remembered
  });

  it('leaves names and pictures out of requests when asked to', async () => {
    const core = setup();
    const seerr = integration('overseerr');
    const r = (await core.widget(
      'requests',
      { showUsers: false, showPosters: false },
      seerr,
    )) as RequestsData;
    expect(JSON.stringify(r)).not.toMatch(/sam|example\.com|https:/);
    await core.widget('requests', { show: 'pending' }, seerr);
    expect(core.httpCalls.at(-1)!.url).toContain('filter=pending');
  });

  it('combines what Sonarr and Radarr miss and download', async () => {
    const core = setup();
    const both = [integration('radarr'), integration('sonarr')];
    const d = (await core.widget('wanted', {}, both)) as WantedData;
    expect(d.failures).toEqual([]);
    expect(d.missing.total).toBe(42);
    expect(d.missing.items).toEqual([
      {
        title: 'Night Train',
        subtitle: '2019',
        kind: 'movie',
        poster: 'https://image.tmdb.org/t/p/w185/train.jpg',
      },
      {
        title: 'Harbour',
        subtitle: 'S01E02 · Spring Tide',
        kind: 'episode',
        poster: 'https://image.tmdb.org/t/p/w185/harbour.jpg',
      },
      { title: 'Zero', subtitle: '', kind: 'movie', poster: null }, // not https
    ]);
    expect(d.queued.total).toBe(2);
    expect(d.queued.items[0]).toMatchObject({
      title: 'Signal',
      kind: 'episode',
      download: { progress: 0.75, problem: null },
    });

    const bare = (await core.widget('wanted', { showPosters: false }, both[1])) as WantedData;
    expect(bare.missing).toMatchObject({ total: 40, items: [{ poster: null }] });
  });

  it('shows the others when one service is down, and fails when all are', async () => {
    const core = setup((_req, s) => (s === 'radarr' ? { status: 502 } : undefined));
    const radarr = integration('radarr');
    const d = (await core.widget('wanted', {}, [radarr, integration('sonarr')])) as WantedData;
    expect(d.missing.items).toHaveLength(1);
    expect(d.failures).toEqual([
      { server: 'My radarr', message: expect.stringContaining('Radarr answered HTTP 502') },
    ]);
    await expect(core.widget('wanted', {}, [radarr])).rejects.toThrow('Radarr answered HTTP 502');
    await expect(core.widget('wanted', {}, [])).rejects.toThrow(
      'Add a Sonarr or Radarr integration under Admin → Integrations.',
    );
  });

  it('puts releases of the months around today on one calendar', async () => {
    const core = setup();
    const d = (await core.widget('calendar', {}, [
      integration('sonarr'),
      integration('radarr'),
    ])) as CalendarData;
    // In order of time; the movie's cinema date is years outside the period.
    expect(d.items.map((i) => [i.title, i.subtitle, i.kind, i.have])).toEqual([
      ['Harbour', 'S01E03 · Low Tide', 'episode', true],
      ['Signal', 'S04E10 · Static', 'episode', false],
      ['Paper Boats', 'Digital', 'movie', false],
    ]);
    const thisMonth = new Date().toISOString().slice(0, 7);
    expect(d.from < thisMonth && thisMonth < d.to).toBe(true);
    const asked = new URL(core.httpCalls[0]!.url).searchParams;
    expect(asked.get('start')! < `${d.from}-01`).toBe(true);
    expect(asked.get('end')!.slice(0, 7) > d.to).toBe(true);
  });

  it('has Prowlarr test its indexers, and shows the result with them', async () => {
    // Prowlarr answers 400 when one fails, with the results all the same.
    const core = setup((req) =>
      req.url.endsWith('/testall')
        ? { status: 400, body: JSON.stringify(ANSWERS['prowlarr /api/v1/indexer/testall']) }
        : undefined,
    );
    const prowlarr = integration('prowlarr');
    const before = (await core.widget('indexers', {}, prowlarr)) as IndexersData;
    expect(before).toMatchObject({ integrationId: prowlarr.id, test: null });
    expect(await core.action('test-indexers', null, {}, prowlarr)).toEqual({
      ok: true,
      message: '1 of 2 failed the test.',
    });
    expect(core.httpCalls.at(-1)).toMatchObject({ method: 'POST' });
    const after = (await core.widget('indexers', {}, prowlarr)) as IndexersData;
    expect(after.test!.results).toEqual([
      { id: 1, ok: true, message: '' },
      { id: 2, ok: false, message: 'Unable to connect.' },
    ]);
    await expect(
      setup(() => ({ status: 401 })).action('test-indexers', null, {}, prowlarr),
    ).rejects.toThrow('Prowlarr refused the API key.');
  });

  describe('qBittorrent', () => {
    const signIns = (core: ReturnType<typeof setup>) =>
      core.httpCalls.filter((c) => c.url.endsWith('/auth/login')).length;

    it('lists downloads, unfinished first, with the totals', async () => {
      const core = setup();
      const client = integration('qbittorrent');
      const d = (await core.widget('torrents', {}, client)) as TorrentsData;
      expect(d).toMatchObject({ total: 4, down: 11, up: 12, ratio: 1.26, failures: [] });
      expect(d.items.map((t) => [t.name, t.state, t.eta, t.ratio])).toEqual([
        ['half.iso', 'downloading', 60, 0],
        ['stuck.iso', 'stalled', null, null],
        ['done.iso', 'seeding', null, 2.5],
        ['old.iso', 'paused', 0, null],
      ]);
      // Later it asks only for what changed, on the same session.
      await core.widget('torrents', {}, client);
      expect(core.httpCalls.at(-1)!.url).toMatch(/maindata\?rid=1$/);
      expect(signIns(core)).toBe(1);
      // Several clients: no global ratio to speak of.
      const two = (await core.widget('torrents', {}, [
        client,
        integration('qbittorrent', { name: 'Other' }),
      ])) as TorrentsData;
      expect(two).toMatchObject({
        total: 8,
        down: 22,
        ratio: null,
        servers: ['My qbittorrent', 'Other'],
      });
    });

    it('still lists downloads when the totals are too much to ask for', async () => {
      const core = setup((req) => {
        if (req.url.includes('maindata')) throw new Error('Response is larger than 5120 KB.');
        return undefined;
      });
      const client = integration('qbittorrent', {
        config: { url: `http://${HOSTS.qbittorrent}/base`, username: 'admin ' },
        secrets: { apiKey: 'qbt_goodkey' },
      });
      const d = (await core.widget('torrents', {}, client)) as TorrentsData;
      expect(d).toMatchObject({ total: 4, down: 5, up: 7, ratio: null });
      await core.widget('torrents', {}, client);
      expect(core.httpCalls.filter((c) => c.url.includes('maindata'))).toHaveLength(1);
      expect(signIns(core)).toBe(0); // an API key needs no session
    });

    it('signs in again when the session ran out', async () => {
      const core = setup();
      const client = integration('qbittorrent');
      await core.widget('torrents', {}, client);
      qb.sid = 'two';
      const n = signIns(core);
      expect(await core.widget('torrents', {}, client)).toMatchObject({ total: 4 });
      expect(signIns(core)).toBe(n + 1);
    });

    it('does not repeat a refused sign-in, which would get Colony blocked', async () => {
      const core = setup();
      const client = integration('qbittorrent', { secrets: { apiKey: 'wrong' } });
      for (let i = 0; i < 5; i++)
        await expect(core.widget('torrents', {}, client)).rejects.toThrow(
          /refused the user name or password/,
        );
      expect(signIns(core)).toBe(1);
    });
  });

  it('sorts indexers: failing first, switched off last', async () => {
    const core = setup();
    const d = (await core.widget('indexers', {}, integration('prowlarr'))) as IndexersData;
    expect(d.failing).toBe(1);
    expect(d.items.map((i) => [i.name, i.state])).toEqual([
      ['Beta', 'failing'],
      ['Alpha', 'ok'], // its block has run out
      ['Gamma', 'off'],
    ]);
    expect(d.items[1]).toMatchObject({ queries: 980, grabs: 41, responseMs: 310 });
    expect(d.items[0]!.until).not.toBeNull();
  });

  it('still lists indexers when Prowlarr has no statistics to give', async () => {
    const core = setup((req) => (req.url.includes('indexerstats') ? { status: 500 } : undefined));
    const d = (await core.widget('indexers', {}, integration('prowlarr'))) as IndexersData;
    expect(d.items).toHaveLength(3);
    expect(d.items[1]!.queries).toBeNull();
  });

  it('tests a connection by asking the server who it is', async () => {
    const core = setup();
    const test = (s: Service, config: Record<string, Json> = {}, key = KEY) =>
      core.integrationTest(s, { url: `http://${HOSTS[s]}/base`, ...config }, { apiKey: key });
    expect(await test('plex')).toEqual({ state: 'up', reason: 'Attic 1.41.0.8994' });
    expect(await test('jellyfin')).toEqual({ state: 'up', reason: 'Cellar 10.10.3' });
    expect(await test('tautulli')).toEqual({ state: 'up', reason: 'Tautulli v2.15.1' });
    expect(await test('tracearr')).toEqual({
      state: 'up',
      reason: "Tracearr 3.3.3; it can't reach Cellar",
    });
    expect(await test('tracearr', {}, 'wrong')).toEqual({
      state: 'down',
      reason: 'Tracearr refused the API key.',
    });
    expect(await test('sonarr')).toEqual({ state: 'up', reason: 'Sonarr 4.0.11' });
    expect(await test('radarr')).toEqual({ state: 'up', reason: 'Radarr 5.14.0' });
    expect(await test('prowlarr')).toEqual({ state: 'up', reason: 'Prowlarr 1.28.2' });
    expect(await test('overseerr')).toEqual({ state: 'up', reason: 'Seerr 1.33.2' });
    expect(await test('qbittorrent', { username: 'admin' })).toEqual({
      state: 'up',
      reason: 'qBittorrent v5.3.1',
    });

    expect(await test('sonarr', {}, 'wrong')).toEqual({
      state: 'down',
      reason: 'Sonarr refused the API key.',
    });
    expect(await test('plex', {}, 'wrong')).toEqual({
      state: 'down',
      reason: 'Plex refused the token.',
    });
    // Radarr's address given as Sonarr.
    expect(await test('sonarr', { url: `http://${HOSTS.radarr}/base` })).toEqual({
      state: 'down',
      reason: 'That address is Radarr, not Sonarr.',
    });
    expect(await test('radarr', { url: 'radarr.lan' })).toMatchObject({ state: 'down' });
    expect(await test('radarr', {}, '')).toEqual({
      state: 'down',
      reason: 'The API key is missing.',
    });
  });

  it('says what is wrong without giving the key away', async () => {
    const core = setup((req, service) =>
      service === 'tautulli'
        ? { status: 200, body: '<html>login</html>' }
        : service === 'radarr'
          ? { status: 502 }
          : undefined,
    );
    await expect(core.widget('streams', {}, integration('tautulli'))).rejects.toThrow(
      'Tautulli did not answer with JSON. Is the address right?',
    );
    await expect(core.widget('queue', {}, integration('radarr'))).rejects.toThrow(
      'Radarr answered HTTP 502 for /api/v3/queue.',
    );
    await expect(core.widget('queue', {})).rejects.toThrow(
      'Choose a Sonarr or Radarr integration in the widget settings.',
    );
    await expect(core.widget('queue', {}, integration('plex'))).rejects.toThrow(
      'This widget needs Sonarr or Radarr.',
    );
    // A host that isn't an integration's: the core refuses, and the key isn't in the message.
    const err = await core
      .widget('queue', {}, integration('sonarr', { config: { url: 'http://elsewhere.lan' } }))
      .catch((e: Error) => e);
    expect((err as Error).message).not.toContain(KEY);
    expect(core.httpCalls.every((c) => !c.url.includes('elsewhere'))).toBe(true);
  });

  it('stays below the number of requests Colony allows a module', async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      id: 100 + i,
      type: 'movie',
      status: 2,
      media: { tmdbId: 5000 + i, status: 3 },
    }));
    const at: number[] = [];
    let busy = 0;
    let most = 0;
    const core = setup((req, s) => {
      at.push(Date.now());
      most = Math.max(most, ++busy);
      queueMicrotask(() => busy--);
      if (s === 'overseerr' && req.url.includes('filter=all'))
        return { body: JSON.stringify({ results: many }) };
      return undefined;
    });
    await core.widget('requests', {}, integration('overseerr'));
    expect(at).toHaveLength(3 + 18); // two titles were looked up by a test before
    // The core's own count: 20 at once, then 5 per second.
    let tokens = 20;
    at.forEach((t, i) => {
      tokens = Math.min(20, tokens + ((t - (at[i - 1] ?? t)) / 1000) * 5) - 1;
      expect(tokens).toBeGreaterThanOrEqual(0);
    });
    expect(at.at(-1)! - at[0]!).toBeGreaterThan(1000);
    expect(most).toBeLessThanOrEqual(8);
  });

  it('has a fixture for every widget in mock mode', async () => {
    const core = createFakeCore(module, { manifest, mock: true });
    for (const w of manifest.widgets ?? []) {
      expect(await core.widget(w.data!.provider), w.id).toBeTruthy();
    }
  });

  describe('certificates', () => {
    const PEM = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----';
    const services = Object.keys(HOSTS) as Service[];
    const url = (s: Service) => `https://${HOSTS[s]}/base`;

    it('passes on the certificate to trust and never skips the check, also with the old setting', async () => {
      for (const s of services) {
        const seen: FakeHttpRequest[] = [];
        const core = setup((req) => void seen.push(req));
        // `insecureTls` is what 1.0.0 saved.
        const saved: Record<string, Json>[] = [{ caCert: PEM }, { insecureTls: true }];
        for (const extra of saved) {
          seen.length = 0;
          const user: Record<string, Json> = s === 'qbittorrent' ? { username: 'admin' } : {};
          const r = await core.integrationTest(
            s,
            { url: url(s), ...user, ...extra },
            { apiKey: KEY },
          );
          expect(r.state, s).toBe('up');
          expect(seen.length).toBeGreaterThan(0);
          for (const req of seen) {
            expect(req).not.toHaveProperty('insecureTls');
            expect(req.caCert).toBe('caCert' in extra ? PEM : undefined);
          }
        }
      }
    });

    it('offers no setting that skips the check', () => {
      for (const t of manifest.integrationTypes!) {
        const keys = Object.keys(t.configSchema.properties ?? {});
        expect(
          keys.filter((k) => k !== 'username'),
          t.id,
        ).toEqual(['url', 'apiKey', 'caCert']);
      }
    });

    it('says what to do about a refused certificate', async () => {
      const test = (code: string, extra: Record<string, Json> = {}) =>
        setup(() => {
          throw Object.assign(new Error(`Request to x failed: ${code}`), { code: 'ERR_HTTP' });
        }).integrationTest('plex', { url: url('plex'), ...extra }, { apiKey: KEY });
      expect((await test('DEPTH_ZERO_SELF_SIGNED_CERT')).reason).toMatch(
        /doesn't trust Plex's certificate.*Certificate to trust/,
      );
      expect((await test('DEPTH_ZERO_SELF_SIGNED_CERT', { caCert: PEM })).reason).toMatch(
        /isn't the one you gave/,
      );
      expect((await test('ERR_TLS_CERT_ALTNAME_INVALID')).reason).toMatch(/another name/);
      expect((await test('CERT_HAS_EXPIRED')).reason).toMatch(/expired/);
      expect((await test('ECONNREFUSED')).reason).toMatch(/did not answer/);
    });
  });
});
