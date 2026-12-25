import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Link, MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../i18n/index.js';
import { BAR_MS, FullScreenBar, useFullScreen } from './fullScreen.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no Fullscreen API: a small stand-in for the browser's.
let element: Element | null = null;
const change = (to: Element | null) => {
  element = to;
  document.dispatchEvent(new Event('fullscreenchange'));
};
const request = vi.fn(async () => change(document.documentElement));
const exit = vi.fn(async () => change(null));

let root: Root;
let address = '';
beforeAll(async () => {
  await i18n.changeLanguage('en');
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => element });
  document.documentElement.requestFullscreen = request;
  document.exitFullscreen = exit;
});
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  element = null;
  vi.clearAllMocks();
  vi.useRealTimers();
});

function Page() {
  const { full, enter } = useFullScreen();
  const { pathname, search } = useLocation();
  address = pathname + search;
  return (
    <>
      {full ? null : <button onClick={enter}>enter</button>}
      <Link to="/devices">devices</Link>
      <FullScreenBar />
    </>
  );
}
function show(at: string) {
  root = createRoot(document.body.appendChild(document.createElement('div')));
  act(() =>
    root.render(
      <MemoryRouter initialEntries={[at]}>
        <Page />
      </MemoryRouter>,
    ),
  );
}
const bar = () => document.querySelector('.full-screen-bar');
const click = (sel: string) => act(async () => document.querySelector<HTMLElement>(sel)!.click());
const esc = () =>
  act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));

it('fills the screen, and leaves when the browser does (Esc)', async () => {
  show('/b/home?x=1');
  expect(bar()).toBeNull();
  await click('button');
  expect(request).toHaveBeenCalledOnce();
  expect(address).toBe('/b/home?x=1&full=1');
  expect(bar()!.textContent).toBe('Leave full screen');
  await act(async () => change(null));
  expect(address).toBe('/b/home?x=1');
  expect(bar()).toBeNull();
});

it('gives the browser its bars back when going to another page', async () => {
  show('/');
  await click('button');
  await click('a');
  expect(address).toBe('/devices');
  expect(exit).toHaveBeenCalledOnce();
});

it('stays on after a reload and offers to hide the browser bars again', async () => {
  show('/?full=1');
  expect(request).not.toHaveBeenCalled();
  expect(bar()!.textContent).toContain("Hide the browser's bars");
  await click('.full-screen-bar colony-button');
  expect(bar()!.textContent).toBe('Leave full screen');
});

it('Esc leaves without the browser full screen too, but closes a dialog first', async () => {
  show('/?full=1');
  const modal = document.body.appendChild(document.createElement('colony-modal'));
  modal.setAttribute('open', '');
  await esc();
  expect(address).toBe('/?full=1');
  modal.remove();
  await esc();
  expect(address).toBe('/');
});

it("a widget's own full screen video doesn't end it", async () => {
  show('/?full=1');
  await act(async () => change(document.body));
  await act(async () => change(null));
  expect(address).toBe('/?full=1');
  expect(exit).not.toHaveBeenCalled();
});

it('hides the bar and the pointer until the mouse moves', async () => {
  show('/?full=1');
  const idle = () => document.documentElement.hasAttribute('data-pointer-idle');
  expect(bar()!.classList.contains('is-awake')).toBe(true);
  act(() => void vi.advanceTimersByTime(BAR_MS));
  expect([bar()!.classList.contains('is-awake'), idle()]).toEqual([false, true]);
  act(() => void window.dispatchEvent(new Event('pointermove')));
  expect([bar()!.classList.contains('is-awake'), idle()]).toEqual([true, false]);
});
