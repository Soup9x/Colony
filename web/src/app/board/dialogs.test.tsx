import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n from '../../i18n/index.js';
import type { BoardItem, WidgetType } from '../api.js';
import { ItemSettingsDialog } from './dialogs.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item: BoardItem = {
  id: 'a',
  parentId: null,
  kind: 'widget',
  widget: 'x.w',
  title: 'Mine',
  options: { name: 'Seer' },
  appearance: {},
  layout: { lg: { x: 0, y: 0, w: 2, h: 1 } },
  collapsed: false,
};
const type: WidgetType = {
  key: 'x.w',
  moduleId: 'x',
  moduleName: 'X',
  id: 'w',
  name: 'Widget',
  element: 'colony-x-w',
  sizes: ['2x1'],
  script: '',
};
const withOptions: WidgetType = {
  ...type,
  optionsSchema: { type: 'object', properties: { name: { type: 'string', title: 'Name' } } },
};

let root: Root | null = null;
beforeAll(() => i18n.changeLanguage('en'));
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});

function show(it: BoardItem, w: WidgetType | undefined) {
  const onSave = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() =>
    root!.render(
      <QueryClientProvider client={new QueryClient()}>
        <ItemSettingsDialog item={it} type={w} onSave={onSave} onClose={() => {}} />
      </QueryClientProvider>,
    ),
  );
  const save = () =>
    act(() => {
      host
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
  return { host, onSave, save };
}
const legends = (host: Element) => [...host.querySelectorAll('legend')].map((x) => x.textContent);

it("shows a widget's look beside its own settings, and saves both", () => {
  const { host, onSave, save } = show(item, withOptions);
  expect(legends(host)).toEqual(['Appearance', 'Options']);
  expect(host.querySelector('colony-modal')!.getAttribute('width')).toBe('760px');
  save();
  expect(onSave).toHaveBeenCalledWith({
    title: 'Mine',
    appearance: {},
    options: { name: 'Seer' },
  });
});

it('keeps one narrow column when there is only the look to set', () => {
  const section = show({ ...item, kind: 'section', widget: null, options: {} }, undefined);
  expect(legends(section.host)).toEqual([]);
  expect(section.host.querySelector('colony-modal')!.hasAttribute('width')).toBe(false);
  section.save();
  expect(section.onSave).toHaveBeenCalledWith({ title: 'Mine', appearance: {}, collapsed: false });
});
