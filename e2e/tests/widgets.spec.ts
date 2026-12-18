import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { buttonOf } from './helpers.js';

/**
 * Phase 3.3 done-when: the Hello widget on a board updates live, with no polling.
 * Installs the hello module packed from source (e2e/first-run.sh packs it), adds its Greeting
 * widget with the picker and the options form, then greets through the API: the widget's
 * count changes well before its 30 s data interval, pushed over the live socket, while the
 * page makes no widget requests.
 *
 * Phase 3.4 done-when: a Hello endpoint integration is created and tested in the admin UI and
 * bound to the widget. The endpoint is the core's own /readyz, as the core sees it
 * (COLONY_E2E_SELF_URL; the installed container listens on 8080).
 */
test.describe.configure({ mode: 'serial' });

const HELLO_DIR = new URL('../../modules/hello/', import.meta.url);
const version = (
  JSON.parse(readFileSync(new URL('manifest.json', HELLO_DIR), 'utf8')) as {
    version: string;
  }
).version;
const ZIP = new URL(`hello-${version}.zip`, HELLO_DIR);
const SELF_URL = process.env.COLONY_E2E_SELF_URL || 'http://localhost:8080/readyz';

let page: Page;
let button: ReturnType<typeof buttonOf>;
let csrf = '';

/** Same-origin API call with the session's CSRF token, like the web app makes. */
async function api(
  method: 'POST' | 'GET',
  path: string,
  data?: unknown,
  type = 'application/json',
) {
  const origin = new URL(page.url()).origin;
  const res = await page.request.fetch(`/api/v1${path}`, {
    method,
    headers: { 'x-colony-csrf': csrf, origin, 'content-type': type },
    ...(data === undefined ? {} : { data: data as string }),
  });
  expect(res.ok(), `${method} ${path}: ${res.status()} ${await res.text()}`).toBe(true);
  return res.json() as Promise<Record<string, unknown>>;
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  button = buttonOf(page);
  await page.goto('/');
  csrf = ((await (await page.request.get('/api/v1/auth/me')).json()) as { csrfToken: string })
    .csrfToken;
});

test('the hello module installs from its package', async () => {
  const zip = readFileSync(ZIP);
  const m = await api('POST', '/modules/upload?approve=1', zip, 'application/zip');
  if (m.state !== 'enabled') await api('POST', '/modules/hello/enable', {});
  await expect
    .poll(async () => ((await api('GET', '/modules/hello')).run as { state: string }).state)
    .toBe('running');
});

test('the picker adds the Greeting widget and its options form sets the name', async () => {
  await page.goto('/');
  await button(/Edit/).click();
  await button(/Add/).click();
  const modal = page.locator('colony-modal');
  await modal.getByLabel('Search widgets').fill('greet');
  await modal.getByRole('button', { name: 'Add Greeting at 2×2' }).click();

  const card = page.locator('.board-item', { has: page.locator('colony-hello-greeting') });
  await expect(card).toHaveCount(1);
  await card.getByRole('button', { name: 'Settings' }).click();
  await page.locator('colony-modal').getByLabel('Name').fill('Ada');
  await page.locator('colony-modal').getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.save-status')).toHaveText('Saved');
  await button(/Done/).click();

  await expect(card.locator('colony-hello-greeting .text')).toHaveText('Hello, Ada!');
});

test('the widget updates live when the module acts, without polling', async () => {
  const stat = page.locator('colony-hello-greeting colony-stat');
  await expect(stat).toHaveAttribute('value', /^\d+$/);
  const before = Number(await stat.getAttribute('value'));

  const widgetRequests: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/widgets')) widgetRequests.push(r.url());
  });

  const started = Date.now();
  await api('POST', '/actions/hello.greet/run', { params: { name: 'Grace' } });
  await expect(stat).toHaveAttribute('value', String(before + 1), { timeout: 10_000 });
  // The data interval is 30 s: anything this fast was pushed after the action.
  expect(Date.now() - started).toBeLessThan(10_000);
  expect(widgetRequests).toEqual([]);
  await expect(page.locator('.widget-badge')).toHaveCount(0);
});

test('the widget survives a reload and keeps its options', async () => {
  await page.reload();
  await expect(page.locator('colony-hello-greeting .text')).toHaveText('Hello, Ada!');
});

test('an admin adds a Hello endpoint integration and tests it before saving', async () => {
  await page.goto('/admin/integrations');
  await button(/Add integration/).click();
  const modal = page.locator('colony-modal');
  await modal.getByLabel('Name', { exact: true }).fill('Self');
  // Unreachable first: the test result says so and nothing is saved.
  await modal.getByLabel('URL').fill('http://localhost:1/');
  await modal.getByRole('button', { name: 'Test connection' }).click();
  await expect(modal.locator('.integration-result colony-status')).toHaveAttribute('state', 'down');
  await modal.getByLabel('URL').fill(SELF_URL);
  await modal.getByLabel('Token').fill('e2e-s3cret');
  await modal.getByRole('button', { name: 'Test connection' }).click();
  await expect(modal.locator('.integration-result colony-status')).toHaveAttribute('state', 'up');
  await modal.getByRole('button', { name: 'Save' }).click();
  await expect(modal).toHaveCount(0);

  const row = page.locator('tr[data-integration="Self"]');
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: 'Test', exact: true }).click();
  await expect(row.locator('colony-status')).toHaveAttribute('state', 'up');
  // The token is write-only: never in what the API returns.
  const list = JSON.stringify(await api('GET', '/integrations'));
  expect(list).not.toContain('e2e-s3cret');
  expect(list).toContain('"token":true');
});

test('the Greeting widget binds to the endpoint and shows it', async () => {
  await page.goto('/');
  await button(/Edit/).click();
  const card = page.locator('.board-item', { has: page.locator('colony-hello-greeting') });
  await card.getByRole('button', { name: 'Settings' }).click();
  const modal = page.locator('colony-modal');
  await modal.getByLabel('Integration').selectOption({ label: 'Self' });
  await modal.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.save-status')).toHaveText('Saved');
  await button(/Done/).click();
  await expect(card.locator('colony-hello-greeting')).toContainText('Endpoint: Self');
  await page.reload();
  await expect(page.locator('colony-hello-greeting')).toContainText('Endpoint: Self');
});
