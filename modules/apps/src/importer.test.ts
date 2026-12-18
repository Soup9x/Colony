import { describe, expect, it } from 'vitest';
import { iconRef, parseHomarr, parseList } from './importer.ts';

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
