import type { Page } from '@playwright/test';

/** Session saved by first-run.spec.ts (signed-in admin) for the specs that run after it. */
export const AUTH_FILE = '.auth/admin.json';

/** Click a <colony-button> by its visible text (the real <button> is in its shadow root). */
export const buttonOf = (page: Page) => (name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });

/** Go to a tab (top bar, or along the bottom on phones); the ones that don't fit are under "More". */
export async function openTab(page: Page, name: string) {
  const nav = page.getByRole('navigation', { name: 'Main' });
  const tab = nav.getByRole('link', { name });
  const more = nav.getByRole('button', { name: 'More' });
  await tab.or(more).first().waitFor();
  if (!(await tab.isVisible())) await more.click();
  await tab.click();
}

/** Open the menu under the user's name in the top bar. */
export async function openAccountMenu(page: Page) {
  await page.getByRole('button', { name: /^Your account/ }).click();
  return page.locator('.account-list');
}

export async function signOut(page: Page) {
  await (await openAccountMenu(page)).getByRole('button', { name: 'Sign out' }).click();
}

/** Same-origin API calls with the session's CSRF token, as the web app makes them. */
export async function apiOf(page: Page) {
  const { expect } = await import('@playwright/test');
  const csrf = ((await (await page.request.get('/api/v1/auth/me')).json()) as { csrfToken: string })
    .csrfToken;
  return async function api(
    method: 'POST' | 'GET' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    data?: unknown,
    type = 'application/json',
  ): Promise<Record<string, unknown>> {
    const origin = new URL(page.url()).origin;
    const res = await page.request.fetch(`/api/v1${path}`, {
      method,
      // No body, no content-type: Fastify refuses an empty JSON body (e.g. on DELETE).
      headers: {
        'x-colony-csrf': csrf,
        origin,
        ...(data === undefined ? {} : { 'content-type': type }),
      },
      ...(data === undefined ? {} : { data: data as string }),
    });
    expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
    const text = await res.text();
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  };
}

/**
 * Install a module packed from source (`modules/<id>/<id>-<version>.zip`; e2e/first-run.sh
 * packs them) unless it's already there, approve its permissions, and wait until it runs.
 * Specs run in name order; any of them may be first.
 */
export async function ensureModule(page: Page, id: string) {
  const { expect } = await import('@playwright/test');
  const { readFileSync } = await import('node:fs');
  const dir = new URL(`../../modules/${id}/`, import.meta.url);
  const { version } = JSON.parse(readFileSync(new URL('manifest.json', dir), 'utf8')) as {
    version: string;
  };
  const api = await apiOf(page);
  const have = await page.request.get(`/api/v1/modules/${id}`);
  if (!have.ok()) {
    const zip = readFileSync(new URL(`${id}-${version}.zip`, dir));
    const m = await api('POST', '/modules/upload?approve=1', zip, 'application/zip');
    if (m.state !== 'enabled') await api('POST', `/modules/${id}/enable`, {});
  }
  await expect
    .poll(async () => ((await api('GET', `/modules/${id}`)).run as { state: string }).state)
    .toBe('running');
}

/** The hello reference module (see ensureModule). */
export const ensureHello = (page: Page) => ensureModule(page, 'hello');
