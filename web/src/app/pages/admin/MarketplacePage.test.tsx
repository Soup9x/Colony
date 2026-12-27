import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n from '../../../i18n/index.js';
import type { CatalogEntry, MarketplaceStatus } from '../../api.js';
import { MarketplacePage } from './MarketplacePage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const entry = (over: Partial<CatalogEntry>): CatalogEntry => ({
  id: 'media',
  name: 'Media',
  description: 'Your media stack.',
  official: true,
  latest: '1.0.0',
  versions: [{ version: '1.0.0', changes: '- First release.' }],
  installable: true,
  blocked: null,
  permissions: [{ key: 'network:x', label: 'Connect to x' }],
  newPermissions: [],
  notes: [],
  installedVersion: null,
  updateAvailable: false,
  ...over,
});
const ok: MarketplaceStatus = { state: 'ok', detail: null, checkedAt: new Date().toISOString() };

let root: Root | null = null;
let posts: { url: string; body: unknown }[] = [];
beforeAll(() => i18n.changeLanguage('en'));
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  localStorage.clear();
  posts = [];
});

async function show(items: CatalogEntry[], marketplace = ok, at = '/admin/marketplace') {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return Response.json({ id: 'media', state: 'enabled', pendingVersion: null });
    }
    return Response.json(String(url).includes('/catalog') ? { items, marketplace } : {});
  });
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() =>
    root!.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[at]}>
          <MarketplacePage />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(() => expect(host.querySelector('.module-list li')).not.toBeNull());
  return host;
}
const button = (host: Element, text: string) =>
  [...host.querySelectorAll('colony-button')].find((b) => b.textContent?.trim() === text) as
    HTMLElement | undefined;

it('shows permissions and changes before installing, and approves that version', async () => {
  const host = await show([entry({})], ok, '/admin/marketplace?module=media');
  const modal = host.querySelector('colony-modal')!;
  expect(modal.textContent).toContain('Connect to x');
  expect(modal.textContent).toContain('First release.');
  await act(async () => button(modal, 'Allow and install')!.click());
  await vi.waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]!.url).toContain('/modules/install');
  expect(posts[0]!.body).toEqual({ id: 'media', version: '1.0.0', approve: true });
});

it('lists updates first, with everything new since the installed version', async () => {
  const update = entry({
    id: 'zed',
    name: 'Zed',
    latest: '1.2.0',
    installedVersion: '1.0.0',
    updateAvailable: true,
    newPermissions: [{ key: 'secrets', label: 'Store passwords' }],
    versions: [
      { version: '1.2.0', changes: 'two' },
      { version: '1.1.0', changes: 'one' },
      { version: '1.0.0', changes: 'zero' },
    ],
  });
  const host = await show([entry({}), update], ok, '/admin/marketplace?module=zed');
  expect(host.querySelector('.module-list li')!.textContent).toContain('Zed');
  const modal = host.querySelector('colony-modal')!;
  expect([...modal.querySelectorAll('pre')].map((p) => p.textContent)).toEqual(['two', 'one']);
  expect(modal.textContent).toContain('New in this version: Store passwords.');
});

it("doesn't offer to install what can't run here, and says why", async () => {
  const blocked = { version: '1.0.0', reasons: ['Needs a newer Colony.'] };
  const host = await show(
    [entry({ installable: false, blocked })],
    ok,
    '/admin/marketplace?module=media',
  );
  const modal = host.querySelector('colony-modal')!;
  expect(modal.textContent).toContain('Needs a newer Colony.');
  expect(button(modal, 'Allow and install')).toBeUndefined();
});

it('says when the marketplace was refused', async () => {
  const host = await show([entry({})], {
    state: 'refused',
    detail: 'The module list was refused.',
    checkedAt: null,
  });
  expect(host.querySelector('[role=status]')!.textContent).toContain('Marketplace refused');
});

it('collapses a group, remembers it, and still shows what a search finds', async () => {
  const items = [
    entry({}),
    entry({ id: 'ups', name: 'UPS', description: 'Power.', installedVersion: '1.0.0' }),
  ];
  const visible = (host: Element) =>
    [...host.querySelectorAll('.module-list:not([hidden]) .module-open')].map((b) => b.textContent);
  let host = await show(items);
  expect(visible(host)).toEqual(['UPS', 'Media']);

  const head = host.querySelectorAll<HTMLButtonElement>('.module-group-head button')[1]!;
  act(() => head.click());
  expect(head.getAttribute('aria-expanded')).toBe('false');
  expect(head.textContent).toContain('Media and games (1)');
  expect(visible(host)).toEqual(['UPS']);

  act(() => root!.unmount());
  host = await show(items);
  expect(visible(host)).toEqual(['UPS']);

  const search = host.querySelector<HTMLInputElement>('input[type=search]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      search,
      'stack',
    );
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(visible(host)).toEqual(['Media']);
});

it('collapses and expands every group at once', async () => {
  const host = await show([entry({}), entry({ id: 'ups', name: 'UPS', installedVersion: '1' })]);
  const open = () => host.querySelectorAll('.module-list:not([hidden])').length;
  act(() => button(host, 'Collapse all')!.click());
  expect(open()).toBe(0);
  act(() => button(host, 'Expand all')!.click());
  expect(open()).toBe(2);
});

it('lists modules by category, those not installed first, and unknown ones under Other', async () => {
  const host = await show([
    entry({ installedVersion: '1.0.0' }),
    entry({ id: 'steam', name: 'Steam' }),
    entry({ id: 'my-nas', name: 'My NAS' }),
    entry({ id: 'hosts', name: 'Host stats' }),
  ]);
  const groups = [...host.querySelectorAll('.module-groups section')].map((s) => [
    s.querySelector('h3')!.textContent,
    [...s.querySelectorAll('.module-open')].map((b) => b.textContent),
  ]);
  expect(groups).toEqual([
    ['Servers (1)', ['Host stats']],
    ['Media and games (2)', ['Steam', 'Media']],
    ['Other (1)', ['My NAS']],
  ]);
});
