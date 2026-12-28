import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type * as Api from '../api.js';
import i18n from '../../i18n/index.js';
import { getPlayer } from '../player.js';
import { PlaylistPage, QUIET_MS } from './PlaylistPage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const boards = ['Home', 'Media', 'Network'].map((name, i) => ({
  id: i + 1,
  name,
  slug: name.toLowerCase(),
  isDefault: i === 0,
}));
let items: { boardId: number; seconds: number }[] = [];
const asked: string[] = [];

vi.mock('../api.js', async (original) => ({
  ...(await original<typeof Api>()),
  get: async (path: string) => {
    asked.push(path);
    if (path === '/boards') return { items: boards };
    if (path === '/playlists') return { items: [{ id: 7, name: 'Evening', items }] };
    return {};
  },
}));
vi.mock('./BoardPage.js', () => ({
  ShowBoard: ({ boardRef }: { boardRef: string }) => <main data-ref={boardRef} />,
}));

let root: Root;
let router: ReturnType<typeof createMemoryRouter>;
beforeAll(async () => {
  await i18n.changeLanguage('en');
  // As newer browsers do.
  window.scrollTo = (() => Promise.resolve()) as unknown as typeof window.scrollTo;
});
beforeEach(() => {
  vi.useFakeTimers();
  asked.length = 0;
  items = [
    { boardId: 1, seconds: 30 },
    { boardId: 2, seconds: 60 },
    { boardId: 3, seconds: 5 },
  ];
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  sessionStorage.clear();
  vi.useRealTimers();
});

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
async function open(at = '/play/7?full=1') {
  router = createMemoryRouter(
    [
      { path: '/play/:id', Component: PlaylistPage },
      { path: '*', element: <p>elsewhere</p> },
    ],
    { initialEntries: [at] },
  );
  root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  await wait(10);
}
const shown = () => document.querySelector('main')?.getAttribute('data-ref');
const address = () => router.state.location.pathname + router.state.location.search;
const press = (key: string) =>
  act(() => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));

it('shows each board for its time, then starts again', async () => {
  await open();
  expect(shown()).toBe('default');
  await wait(29_000);
  expect(shown()).toBe('default');
  expect(asked).toContain('/boards/media'); // loaded before its turn
  expect(asked).not.toContain('/boards/network');
  await wait(1500);
  expect(shown()).toBe('media');
  await wait(58_000);
  expect(shown()).toBe('media');
  await wait(2000);
  expect(shown()).toBe('network');
  await wait(5500);
  expect(shown()).toBe('default');
});

it('stays while someone uses the board, and goes on when they stop', async () => {
  await open();
  await wait(29_000);
  await act(async () => void window.dispatchEvent(new Event('pointermove')));
  await wait(QUIET_MS - 1000);
  expect(shown()).toBe('default');
  const modal = document.body.appendChild(document.createElement('colony-modal'));
  modal.setAttribute('open', '');
  await wait(60_000);
  expect(shown()).toBe('default');
  modal.remove();
  await wait(500);
  expect(shown()).toBe('media');
});

it('pauses, and changes boards by hand from the keyboard and from outside', async () => {
  await open();
  await press(' ');
  await wait(120_000);
  expect(shown()).toBe('default');
  expect(getPlayer()).toMatchObject({ playlistId: 7, boardId: 1, count: 3, paused: true });
  await press('ArrowLeft');
  expect(shown()).toBe('network');
  await press('ArrowRight');
  await act(async () => getPlayer()!.next());
  expect(shown()).toBe('media');
  expect(getPlayer()).toMatchObject({ boardId: 2, position: 1, paused: true });
  await act(async () => getPlayer()!.resume());
  await wait(61_000 + QUIET_MS);
  expect(shown()).toBe('network');
});

it('takes a change to the playlist without stopping', async () => {
  await open();
  await press('ArrowLeft');
  expect(shown()).toBe('network');
  await press(' ');
  items = items.slice(0, 2);
  await wait(61_000);
  expect(shown()).toBe('default');
});

it('goes on where it was after a reload, and from the start when opened again', async () => {
  sessionStorage.setItem('colony-playlist-7', '1');
  await open();
  expect(shown()).toBe('media');
  await act(async () => router.navigate('/devices'));
  expect(sessionStorage.length).toBe(0);
  expect(getPlayer()).toBeNull();
});

it('goes full screen by itself, and leaving that shows the board that was up', async () => {
  await open('/play/7');
  expect(address()).toBe('/play/7?full=1');
  await press('ArrowRight');
  await act(async () => router.navigate('/play/7', { replace: true }));
  expect(address()).toBe('/b/media');
});

it('says so when there is nothing to play', async () => {
  await open('/play/8?full=1');
  expect(document.querySelector('h1')?.textContent).toBe('Nothing to play');
});
