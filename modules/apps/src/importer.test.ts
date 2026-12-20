import { describe, expect, it } from 'vitest';
import { iconRef, looksLikeUrl, parseHomarr, parseList } from './importer.ts';

describe('bulk list', () => {
  it('reads name | address | icon | description, bare addresses and comments', () => {
    const plan = parseList(
      [
        '# my apps',
        'Sonarr | http://192.168.1.10:8989 | di:sonarr.svg | TV',
        'jellyfin.example.com',
        '',
        'Nothing here',
      ].join('\n'),
      'Media',
    );
    expect(plan).toMatchObject({ apps: 2, sections: 1 });
    expect(plan.items[0]).toMatchObject({ ref: 'section', kind: 'section', title: 'Media' });
    expect(plan.items[1]).toMatchObject({
      parent: 'section',
      widget: 'apps.tile',
      options: {
        name: 'Sonarr',
        url: 'http://192.168.1.10:8989/',
        icon: 'di:sonarr.svg',
        description: 'TV',
      },
    });
    expect(plan.items[2]).toMatchObject({
      options: { name: 'Jellyfin', url: 'http://jellyfin.example.com/' },
    });
    expect(plan.skipped).toEqual(['Line 5: no address in "Nothing here".']);
  });

  it('keeps a name that looks like a domain as the name', () => {
    const plan = parseList(
      [
        'Draw.io | https://draw.example.com',
        'Draw.io | draw.lan:8080 | https://example.com/draw.png | Diagrams',
        'Node.js | nodejs.example.com',
        'https://a.example.com | https://example.com/a.png | First',
        'CI/CD | ci.example.com/pipelines',
        'Notes v2.0 | someone@example.com',
        'draw.io',
      ].join('\n'),
    );
    expect(plan.items.map((i) => i.options)).toEqual([
      { name: 'Draw.io', url: 'https://draw.example.com/' },
      {
        name: 'Draw.io',
        url: 'http://draw.lan:8080/',
        icon: 'https://example.com/draw.png',
        description: 'Diagrams',
      },
      { name: 'Node.js', url: 'http://nodejs.example.com/' },
      {
        name: 'A',
        url: 'https://a.example.com/',
        icon: 'https://example.com/a.png',
        description: 'First',
      },
      { name: 'CI/CD', url: 'http://ci.example.com/pipelines' },
      { name: 'Draw', url: 'http://draw.io/' },
    ]);
    expect(plan.skipped).toEqual(['Line 6: no address in "Notes v2.0 | someone@example.com".']);
  });

  it('tells addresses from names and descriptions', () => {
    for (const yes of [
      'https://example.com',
      'http://nas:5000/x',
      'example.com',
      'sub.example.co.uk/path?q=1',
      'nas:8080',
      'localhost',
      '192.168.1.10',
      '[fd00::1]:8080',
    ])
      expect(looksLikeUrl(yes), yes).toBe(true);
    for (const no of [
      'Sonarr',
      'Version 2.0',
      'v2.0',
      'TV/Movies',
      'di:sonarr.svg',
      'ftp://example.com',
      'me@example.com',
      'http://',
      'a.b',
      '',
    ])
      expect(looksLikeUrl(no), no).toBe(false);
  });

  it('maps dashboard-icons CDN URLs to the library and keeps other URLs', () => {
    expect(iconRef('https://cdn.jsdelivr.net/gh/walkxcode/dashboard-icons/png/sonarr.png')).toBe(
      'di:sonarr.png',
    );
    expect(iconRef('https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg/Plex.svg')).toBe(
      'di:plex.svg',
    );
    expect(iconRef('https://example.com/x.png')).toBe('https://example.com/x.png');
    expect(iconRef('/icons/local.png')).toBeUndefined();
  });
});

describe('Homarr import', () => {
  const config = {
    schemaVersion: 2,
    categories: [{ id: 'c1', name: 'Media', position: 1 }],
    wrappers: [{ id: 'default', position: 0 }],
    apps: [
      {
        name: 'Sonarr',
        url: 'http://192.168.1.10:8989',
        appearance: {
          iconUrl: 'https://cdn.jsdelivr.net/gh/walkxcode/dashboard-icons/png/sonarr.png',
        },
        network: { enabledStatusChecker: true },
        behaviour: { externalUrl: 'https://sonarr.example.com', isOpeningNewTab: true },
        area: { type: 'category', properties: { id: 'c1' } },
        shape: { lg: { location: { x: 1, y: 0 }, size: { width: 1, height: 1 } } },
      },
      {
        name: 'Router',
        url: 'http://192.168.1.1',
        behaviour: { isOpeningNewTab: false },
        area: { type: 'wrapper', properties: { id: 'default' } },
        shape: { lg: { location: { x: 0, y: 0 }, size: { width: 2, height: 1 } } },
      },
      {
        name: 'Side',
        url: 'http://side.lan',
        area: { type: 'sidebar', properties: { location: 'left' } },
      },
    ],
    widgets: [
      {
        type: 'weather',
        properties: {
          displayInFahrenheit: true,
          location: { name: 'Paris', latitude: 48.85, longitude: 2.35 },
        },
        area: { type: 'wrapper', properties: { id: 'default' } },
        shape: { lg: { location: { x: 2, y: 0 }, size: { width: 2, height: 2 } } },
      },
      {
        type: 'dns-hole-summary',
        properties: {},
        area: { type: 'wrapper', properties: { id: 'default' } },
      },
      {
        type: 'rss',
        properties: { rssFeedUrl: ['https://news.example.com/feed'] },
        area: { type: 'category', properties: { id: 'c1' } },
      },
    ],
  };

  it('brings categories, apps and the widgets Colony has, and says what it skipped', () => {
    const plan = parseHomarr(config, new Set(['apps.tile', 'essentials.weather']));
    expect(plan).toMatchObject({ apps: 2, sections: 1, widgets: 1 });
    expect(plan.items.map((i) => [i.kind, i.widget ?? i.title, i.parent ?? null])).toEqual([
      ['widget', 'apps.tile', null], // Router (x 0) before the weather (x 2)
      ['widget', 'essentials.weather', null],
      ['section', 'Media', null],
      ['widget', 'apps.tile', 'cat:c1'],
    ]);
    expect(plan.items[0]).toMatchObject({ options: { name: 'Router', open: 'same' }, w: 2 });
    expect(plan.items[1]).toMatchObject({
      options: { place: 'Paris', latitude: 48.85, longitude: 2.35, unit: 'F' },
    });
    expect(plan.items[3]).toMatchObject({
      options: {
        name: 'Sonarr',
        url: 'https://sonarr.example.com/',
        checkUrl: 'http://192.168.1.10:8989/',
        icon: 'di:sonarr.png',
        status: true,
      },
    });
    expect(plan.skipped).toEqual([
      'Widget "dns-hole-summary": Colony has no equivalent yet.',
      'Widget "rss": install the module that provides essentials.rss.',
      "1 item(s) in Homarr's sidebars: add them by hand.",
    ]);
  });

  it('refuses things that are not Homarr configurations', () => {
    expect(() => parseHomarr([], new Set())).toThrow('no apps or widgets');
    expect(() => parseHomarr('x', new Set())).toThrow('JSON object');
  });
});
