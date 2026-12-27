import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n/index.js';
import type { WidgetType } from '../api.js';
import { ICONS } from '../../design-system/components/icon.js';
import { groupWidgets, WidgetPicker } from './WidgetPicker.js';
import { moduleIcon, widgetIcon } from './widgetIcons.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const widget = (moduleId: string, id: string, over: Partial<WidgetType> = {}): WidgetType => ({
  key: `${moduleId}.${id}`,
  moduleId,
  moduleName: moduleId.toUpperCase(),
  id,
  name: id,
  element: `colony-${moduleId}-${id}`,
  sizes: ['2x1', '2x2'],
  script: '',
  ...over,
});
const many = [
  widget('zed', 'last'),
  widget('media', 'queue', { description: 'What Sonarr is downloading.' }),
  widget('media', 'streams'),
  widget('ups', 'status'),
  widget('docker', 'host'),
];

let root: Root | null = null;
beforeAll(() => i18n.changeLanguage('en'));
beforeEach(() => localStorage.clear());
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});

function show(widgets: WidgetType[]) {
  const onPick = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root!.render(<WidgetPicker widgets={widgets} onPick={onPick} onClose={() => {}} />));
  const heads = () => [...host.querySelectorAll<HTMLButtonElement>('button.picker-head')];
  const cards = () => [...host.querySelectorAll('.picker-grid strong')].map((x) => x.textContent);
  return { host, onPick, heads, cards };
}
function type(host: Element, text: string) {
  const input = host.querySelector<HTMLInputElement>('input[type=search]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('starts folded with many modules, and remembers what was unfolded', () => {
  const first = show(many);
  expect(first.heads().map((h) => h.querySelector('strong')!.textContent)).toEqual([
    'DOCKER',
    'UPS',
    'MEDIA',
    'ZED',
  ]);
  expect(
    [...first.host.querySelectorAll('.picker-category > h3')].map((h) => h.textContent),
  ).toEqual(['Servers', 'Media and games', 'Other']);
  expect(first.cards()).toEqual([]);
  act(() => first.heads()[2]!.click());
  expect(first.heads()[2]!.getAttribute('aria-expanded')).toBe('true');
  expect(first.cards()).toEqual(['queue', 'streams']);
  act(() => root!.unmount());
  expect(show(many).cards()).toEqual(['queue', 'streams']);
});

it('starts unfolded with only a few modules', () => {
  expect(show([widget('ups', 'status')]).cards()).toEqual(['status']);
});

it('a search shows matches from folded modules and leaves the folding alone', () => {
  const { host, cards } = show(many);
  type(host, 'sonarr');
  expect(cards()).toEqual(['queue']);
  type(host, '');
  expect(cards()).toEqual([]);
  type(host, 'nothing like it');
  expect(host.textContent).toContain('No widgets match.');
});

it('adds a widget at the chosen size', () => {
  const { host, onPick } = show([widget('ups', 'status')]);
  const select = host.querySelector('select')!;
  act(() => {
    select.value = '1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  act(() => host.querySelector<HTMLElement>('colony-button[label="Add status at 2×2"]')!.click());
  expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ key: 'ups.status' }), {
    w: 2,
    h: 2,
  });
});

it('finds a module by its name and falls back to its id', () => {
  expect(groupWidgets(many, 'MEDIA')[0]!.widgets).toHaveLength(2);
  const { moduleName: _, ...unnamed } = widget('x', 'y');
  expect(groupWidgets([unnamed], '')[0]!.name).toBe('x');
});

it('every official module and widget has a glyph that exists', async () => {
  const manifests = import.meta.glob<{ id: string; widgets?: { id: string }[] }>(
    '../../../../modules/*/manifest.json',
    { eager: true, import: 'default' },
  );
  const official = Object.values(manifests).filter((m) => m.id !== 'hello');
  expect(official.length).toBeGreaterThan(5);
  for (const m of official) {
    expect(ICONS, m.id).toHaveProperty(moduleIcon(m.id));
    for (const w of m.widgets ?? [])
      expect(ICONS, `${m.id}.${w.id}`).toHaveProperty(
        widgetIcon({ key: `${m.id}.${w.id}`, moduleId: m.id }),
      );
  }
});
