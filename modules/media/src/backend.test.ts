import { readFileSync } from 'node:fs';
import type { Json, Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpRequest } from '@colony/sdk/testing';
import { describe, expect, it } from 'vitest';
import module, {
  type IndexersData,
  type LibraryData,
  type QueueData,
  type RequestsData,
  type StreamsData,
  type UpcomingData,
} from './backend.ts';
import type { Service } from './clients.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const HOSTS: Record<Service, string> = {
  plex: 'plex.lan:32400',
  jellyfin: 'jelly.lan:8096',
  tautulli: 'tautulli.lan:8181',
  sonarr: 'sonarr.lan:8989',
  radarr: 'radarr.lan:7878',
  prowlarr: 'prowlarr.lan:9696',
  overseerr: 'seerr.lan:5055',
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
  config: { url: `http://${HOSTS[service]}/base/` },
  secrets: { apiKey: KEY },
  ...over,
});

const soon = (hours: number) => new Date(Date.now() + hours * 3600_000).toISOString();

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
  // Radarr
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
  // Overseerr
  'overseerr /api/v1/status': { version: '1.33.2' },
  'overseerr /api/v1/request/count': { total: 43, pending: 2, processing: 1, available: 40 },
  'overseerr /api/v1/request': {
    results: [
      {
        type: 'tv',
        createdAt: soon(-1),
        media: { tmdbId: 7, mediaType: 'tv' },
        requestedBy: { displayName: 'sam' },
      },
      {
        type: 'movie',
        createdAt: soon(-20),
        media: { tmdbId: 9 },
        requestedBy: { email: 'a@example.com' },
      },
    ],
  },
  'overseerr /api/v1/tv/7': { name: 'Harbour' },
  'overseerr /api/v1/movie/9': { title: 'Paper Boats' },
};

function setup(
  over: (
    req: FakeHttpRequest,
    service: Service,
  ) => { status?: number; body?: string } | undefined = () => undefined,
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
      const authed =
        service === 'plex'
          ? h['x-plex-token'] === KEY
          : service === 'jellyfin'
            ? h.authorization === `MediaBrowser Token="${KEY}"`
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
      return answer === undefined ? { status: 404 } : { body: JSON.stringify(answer) };
    },
  });
  return core;
}

describe('media', () => {
  it('shows what is playing on Plex, Jellyfin and Tautulli in one shape', async () => {
    const core = setup();
    const plex = (await core.widget('streams', {}, integration('plex'))) as StreamsData;
    expect(plex).toMatchObject({ server: 'My plex', service: 'plex', transcoding: 1 });
    expect(plex.streams).toEqual([
      {
        title: 'The Long Winter',
        subtitle: 'S02E05 · Thaw',
        user: 'alex',
        player: 'Living room',
        state: 'playing',
        progress: 0.25,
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
    expect(jelly.streams).toEqual([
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
      },
      {
        title: 'Harbour.S01E02.1080p',
        subtitle: '',
        progress: 1,
        timeLeft: '',
        status: 'completed',
        problem: 'No files found are eligible for import',
      },
    ]);
    expect(await core.widget('queue', {}, integration('radarr'))).toMatchObject({
      total: 0,
      items: [],
    });
  });

  it('shows waiting requests with their titles, looked up once', async () => {
    const core = setup();
    const seerr = integration('overseerr');
    const r = (await core.widget('requests', {}, seerr)) as RequestsData;
    expect(r).toMatchObject({ pending: 2, processing: 1, available: 40, total: 43 });
    expect(r.items.map((i) => [i.title, i.kind, i.by])).toEqual([
      ['Harbour', 'tv', 'sam'],
      ['Paper Boats', 'movie', 'a@example.com'],
    ]);
    const before = core.httpCalls.length;
    await core.widget('requests', {}, seerr);
    expect(core.httpCalls.length - before).toBe(2); // the count and the list; titles are remembered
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
    expect(await test('sonarr')).toEqual({ state: 'up', reason: 'Sonarr 4.0.11' });
    expect(await test('radarr')).toEqual({ state: 'up', reason: 'Radarr 5.14.0' });
    expect(await test('prowlarr')).toEqual({ state: 'up', reason: 'Prowlarr 1.28.2' });
    expect(await test('overseerr')).toEqual({ state: 'up', reason: 'Overseerr 1.33.2' });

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
          const r = await core.integrationTest(s, { url: url(s), ...extra }, { apiKey: KEY });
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
        expect(keys, t.id).toEqual(['url', 'apiKey', 'caCert']);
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
