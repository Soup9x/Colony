import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ICON_LIMITS, ICON_REF, IconService } from './icons.js';

const CDN = 'https://cdn.test';
const FILES: Record<string, string> = {
  '/gh/homarr-labs/dashboard-icons@main/tree.json': JSON.stringify({
    png: ['plex.png', 'plexamp.png', 'jellyfin.png', 'complex-thing.png'],
    svg: ['plex.svg', 'jellyfin.svg'],
    webp: ['plexamp.webp'],
  }),
  '/gh/homarr-labs/dashboard-icons@main/svg/plex.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
  '/gh/selfhst/icons@main/index.json': JSON.stringify([
    { Name: 'Plex', Reference: 'plex', SVG: 'Yes', PNG: 'Yes', WebP: 'Yes' },
  ]),
  '/npm/simple-icons@latest/data/simple-icons.json': JSON.stringify([
    { title: 'Plex', slug: 'plex', hex: 'EBAF00' },
  ]),
  '/npm/simple-icons@latest/icons/plex.svg':
    '<svg role="img" viewBox="0 0 24 24"><path d="M0 0"/></svg>',
};

describe('icon library', () => {
  let dir: string;
  let online = true;
  let now = 1_000_000;
  const calls: string[] = [];
  const fakeFetch = (async (url: string) => {
    calls.push(url);
    if (!online) throw new TypeError('fetch failed');
    const body = FILES[url.slice(CDN.length)];
    return body === undefined
      ? new Response('nope', { status: 404 })
      : new Response(body, { status: 200 });
  }) as unknown as typeof fetch;
  const make = () => new IconService({ dataDir: dir, cdn: CDN, fetch: fakeFetch, now: () => now });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'colony-icons-'));
    online = true;
    calls.length = 0;
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it('searches every set, best match first, preferring SVG', async () => {
    const hits = await make().search('plex');
    expect(
      hits
        .slice(0, 3)
        .map((h) => h.ref)
        .sort(),
    ).toEqual(['di:plex.svg', 'sh:plex.svg', 'si:plex.svg']);
    expect(hits.map((h) => h.ref)).toContain('di:plexamp.webp');
    expect(hits.at(-1)!.ref).toBe('di:complex-thing.png');
    expect(hits[0]).toMatchObject({
      url: expect.stringMatching(/^\/icons\/(di|sh|si)\/plex\.svg$/),
    });
    expect(await make().search('plex', ['si'])).toEqual([
      { ref: 'si:plex.svg', set: 'si', name: 'plex', url: '/icons/si/plex.svg' },
    ]);
  });

  it('works offline once the index and the icons used are cached', async () => {
    const icons = make();
    await icons.search('plex', ['di']);
    const svg = await icons.file('di', 'plex.svg');
    expect(svg.type).toBe('image/svg+xml');

    // A restart without internet: index and file come from <data>/icons.
    online = false;
    const offline = make();
    expect((await offline.search('jelly', ['di'])).map((h) => h.ref)).toEqual(['di:jellyfin.svg']);
    expect((await offline.file('di', 'plex.svg')).body.equals(svg.body)).toBe(true);
    // Never fetched while online: not available, and says why.
    await expect(offline.file('di', 'jellyfin.svg')).rejects.toThrow();
    await expect(make().search('plex', ['sh'])).rejects.toMatchObject({ code: 'offline' });
  });

  it('refreshes an old index in the background and keeps the cached one meanwhile', async () => {
    const icons = make();
    await icons.search('plex', ['di']);
    const before = calls.length;
    now += ICON_LIMITS.indexMaxAgeMs + 1;
    online = false;
    expect((await icons.search('plex', ['di'])).length).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 10));
    expect(calls.length).toBe(before + 1); // tried once, failed quietly
  });

  it('only serves icons listed in the index, and colors Simple Icons', async () => {
    const icons = make();
    await expect(icons.file('di', 'not-there.svg')).rejects.toMatchObject({ code: 'not_found' });
    await expect(icons.file('di', '../../etc/passwd')).rejects.toMatchObject({ code: 'not_found' });
    await expect(icons.file('zz', 'plex.svg')).rejects.toMatchObject({ code: 'not_found' });
    const si = await icons.file('si', 'plex.svg');
    expect(si.body.toString()).toMatch(/^<svg fill="#EBAF00" role="img"/);
  });

  it('fetches nothing when asked for cached icons only', async () => {
    const icons = make();
    await expect(icons.file('di', 'plex.svg', { cachedOnly: true })).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(calls).toEqual([]);
    // Fetched by two requests at once, then served from disk.
    const [a, b] = await Promise.all([icons.file('di', 'plex.svg'), icons.file('di', 'plex.svg')]);
    expect(a.body.equals(b.body)).toBe(true);
    const cached = await icons.file('di', 'plex.svg', { cachedOnly: true });
    expect(cached.body.equals(a.body)).toBe(true);
  });

  it('recognises icon references', () => {
    for (const ok of [
      'di:plex.svg',
      'si:home-assistant.svg',
      `/uploads/${'a'.repeat(64)}.png`,
      'https://example.com/logo.png',
    ])
      expect(ICON_REF.test(ok), ok).toBe(true);
    for (const bad of [
      'javascript:alert(1)',
      'di:../x.svg',
      'xx:plex.svg',
      '/etc/passwd',
      'di:plex.exe',
    ])
      expect(ICON_REF.test(bad), bad).toBe(false);
  });
});
