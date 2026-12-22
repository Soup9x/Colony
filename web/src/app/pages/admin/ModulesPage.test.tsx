import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n from '../../../i18n/index.js';
import type { ModuleView } from '../../api.js';
import { ModulesPage } from './ModulesPage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mod = (id: string, over: Partial<ModuleView> = {}) =>
  ({
    id,
    name: id,
    version: '1.0.0',
    pendingVersion: null,
    state: 'enabled',
    manifest: { id, name: id, description: '' },
    pendingPermissions: [],
    run: { state: 'running', reason: null, recentCrashes: 0 },
    warnings: [],
    ...over,
  }) as unknown as ModuleView;

let root: Root | null = null;
beforeAll(() => i18n.changeLanguage('en'));
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('groups the installed modules, and a collapsed group says what it hides', async () => {
  const run = (state: string) => ({ state, reason: null, recentCrashes: 1 }) as ModuleView['run'];
  const items = [
    mod('fine'),
    mod('restarting', { run: run('backoff') }),
    mod('broken', { run: run('failed') }),
    mod('waiting', { state: 'pending_approval' }),
    mod('off', { state: 'disabled', run: run('stopped') }),
  ];
  vi.stubGlobal('fetch', async (url: string) =>
    Response.json(
      String(url).includes('/catalog')
        ? { items: [], marketplace: { state: 'ok', detail: null, checkedAt: null } }
        : { items },
    ),
  );
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() =>
    root!.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ModulesPage />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(() => expect(host.querySelector('.module-list li')).not.toBeNull());

  const groups = [...host.querySelectorAll('.module-groups section')].map((s) => [
    s.querySelector('h3')!.textContent,
    [...s.querySelectorAll('.module-name')].map((n) => n.textContent),
  ]);
  expect(groups).toEqual([
    ['Needs your attention (2)', ['broken', 'waiting']],
    ['Enabled (2)', ['fine', 'restarting']],
    ['Disabled (1)', ['off']],
  ]);

  const enabled = host.querySelectorAll('.module-groups section')[1]!;
  expect(enabled.textContent).not.toContain('1 with a problem');
  act(() => enabled.querySelector<HTMLButtonElement>('h3 button')!.click());
  expect(enabled.querySelector('.module-list')!.hasAttribute('hidden')).toBe(true);
  expect(enabled.textContent).toContain('1 with a problem');
});
