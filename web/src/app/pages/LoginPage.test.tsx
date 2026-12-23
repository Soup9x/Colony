import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import i18n from '../../i18n/index.js';
import type { SignInOptions } from '../api.js';
import { LoginPage } from './LoginPage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

async function show(options: SignInOptions | 'broken') {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push({ url: String(url), body: JSON.parse(String(init.body)) });
      return Response.json({ error: 'invalid_credentials', message: 'No.' }, { status: 401 });
    }
    if (String(url).endsWith('/auth/methods') && options !== 'broken')
      return Response.json(options);
    return Response.json({ error: 'internal', message: 'No.' }, { status: 500 });
  });
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root!.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <LoginPage />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await act(() => new Promise((r) => setTimeout(r, 20)));
  return host;
}
const type = (el: HTMLInputElement | HTMLSelectElement, value: string) =>
  act(() => {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(
      new Event(proto === HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    );
  });
const submit = async (host: Element) => {
  const [username, password] = [...host.querySelectorAll('input')];
  type(username!, 'nolan');
  type(password!, 'secret');
  await act(async () => {
    host
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
};

it('stays the plain password form when nothing else is set up, or asking fails', async () => {
  for (const options of [{ access: null, ldap: false, radius: false }, 'broken'] as const) {
    const host = await show(options);
    expect(host.querySelector('select')).toBeNull();
    await submit(host);
    expect(posts.at(-1)).toMatchObject({ url: expect.stringMatching(/\/auth\/login$/) });
    act(() => root!.unmount());
  }
});

it('sends the password only to the account type that was picked', async () => {
  const host = await show({ access: null, ldap: true, radius: false });
  const select = host.querySelector('select')!;
  expect([...select.options].map((o) => o.value)).toEqual(['colony', 'ldap']);
  type(select, 'ldap');
  await submit(host);
  expect(posts).toEqual([
    {
      url: expect.stringMatching(/\/auth\/directory$/),
      body: { method: 'ldap', username: 'nolan', password: 'secret' },
    },
  ]);
});

it('offers to continue as the person Cloudflare Access let in', async () => {
  const host = await show({ access: { email: 'nolan@example.com' }, ldap: false, radius: false });
  const button = [...host.querySelectorAll('colony-button')].find((b) =>
    b.textContent?.includes('nolan@example.com'),
  ) as HTMLElement;
  await act(async () => button.click());
  expect(posts).toEqual([{ url: expect.stringMatching(/\/auth\/access$/), body: {} }]);
});
