import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n from '../../../i18n/index.js';
import type { Integration, IntegrationType, StatusState, WidgetType } from '../../api.js';
import { iconSrc } from '../../icons/icons.js';
import { integrationCards, IntegrationPicker, LOGOS } from './IntegrationPicker.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const type = (key: string, name: string): IntegrationType => ({
  key,
  moduleId: key.split('.')[0]!,
  id: key.split('.')[1]!,
  name,
  icon: 'monitor',
  configSchema: { type: 'object' },
});
const widget = (moduleId: string, name: string, integrationTypes?: string[]): WidgetType => ({
  key: `${moduleId}.${name}`,
  moduleId,
  id: name,
  name,
  element: 'x-y',
  sizes: [],
  script: '',
  ...(integrationTypes ? { integrationTypes } : {}),
});
const saved = (typeKey: string, state: StatusState) =>
  ({ type: typeKey, status: { state, reason: null, checkedAt: null } }) as Integration;

const types = [type('media.sonarr', 'Sonarr'), type('media.plex', 'Plex'), type('x.y', 'Other')];
const widgets = [
  widget('apps', 'App', ['*']),
  widget('media', 'Upcoming', ['sonarr']),
  widget('elsewhere', 'Streams', ['media.plex']),
  widget('essentials', 'Clock'),
];

let root: Root | null = null;
beforeAll(() => i18n.changeLanguage('en'));
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});

it('lists each service with the widgets that can use it, general ones last', () => {
  const cards = integrationCards(types, widgets, [], '');
  expect(cards.map((c) => [c.type.name, c.widgets.map((w) => w.name)])).toEqual([
    ['Other', ['App']],
    ['Plex', ['Streams', 'App']],
    ['Sonarr', ['Upcoming', 'App']],
  ]);
});

it('counts a service that is down or not checked yet apart from the connected ones', () => {
  const list = [
    saved('media.plex', 'up'),
    saved('media.plex', 'degraded'),
    saved('media.plex', 'down'),
    saved('media.plex', 'unknown'),
    saved('media.sonarr', 'up'),
  ];
  const plex = integrationCards(types, widgets, list, 'plex')[0]!;
  expect(plex).toMatchObject({ connected: 2, down: 1, unchecked: 1 });
});

it('searches by service and by widget, and picks the clicked card', () => {
  const onPick = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() =>
    root!.render(
      <IntegrationPicker
        types={types}
        widgets={widgets}
        integrations={[saved('media.sonarr', 'up')]}
        onPick={onPick}
        onClose={() => {}}
      />,
    ),
  );
  const search = (text: string) => {
    const input = host.querySelector<HTMLInputElement>('input[type=search]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    return [...host.querySelectorAll<HTMLButtonElement>('.integration-card')];
  };
  expect(search('PLEX').map((c) => c.dataset.type)).toEqual(['media.plex']);
  const found = search('upcoming');
  expect(found.map((c) => c.dataset.type)).toEqual(['media.sonarr']);
  expect(found[0]!.textContent).toContain('1 connected');
  act(() => found[0]!.click());
  expect(onPick).toHaveBeenCalledWith(types[0]);
  expect(search('nothing like it')).toEqual([]);
  expect(host.textContent).toContain('No integrations match.');
});

it('every logo is a library icon of a type an official module has', () => {
  const manifests = import.meta.glob<{ id: string; integrationTypes?: { id: string }[] }>(
    '../../../../../modules/*/manifest.json',
    { eager: true, import: 'default' },
  );
  const known = Object.values(manifests).flatMap((m) =>
    (m.integrationTypes ?? []).map((t) => `${m.id}.${t.id}`),
  );
  for (const [key, ref] of Object.entries(LOGOS)) {
    expect(known).toContain(key);
    expect(iconSrc(ref)).toMatch(/^\/icons\/di\//);
  }
});
