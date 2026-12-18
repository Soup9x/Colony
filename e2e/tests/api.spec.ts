import { readFile } from 'node:fs/promises';
import { expect, request, test, type Page } from '@playwright/test';
import { apiOf, AUTH_FILE, buttonOf } from './helpers.js';

/**
 * Phase 8: API keys and incoming webhooks from Admin → API, used the way a script would
 * (no cookie, no Origin), and the configuration export/import on Admin → Backups.
 */
test.describe.configure({ mode: 'serial' });

let admin: Page;

const shot = async (name: string) => {
  const dir = process.env.COLONY_SCREENSHOTS;
  if (dir) await admin.screenshot({ path: `${dir}/${name}.png`, fullPage: true });
};

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext({ storageState: AUTH_FILE })).newPage();
  await admin.goto('/');
});

test.afterAll(async () => {
  const api = await apiOf(admin);
  for (const path of ['/api-keys', '/webhooks']) {
    const list = (await api('GET', path)) as { items: { id: string; name: string }[] };
    for (const item of list.items.filter((i) => i.name.startsWith('E2E ')))
      await api('DELETE', `${path}/${item.id}`);
  }
  await admin.close();
});

test('an API key is shown once, works within its scope, and stops when revoked', async ({
  baseURL,
}) => {
  const button = buttonOf(admin);
  await admin.goto('/admin/api');
  await button('Make an API key').click();
  const dialog = admin.locator('colony-modal[open]');
  await dialog.getByLabel('Name').fill('E2E script');
  await button('Create').click();
  const secret = admin.locator('[data-secret] .secret-value');
  const token = (await secret.textContent())!.trim();
  expect(token).toMatch(/^colony_[0-9a-f]{12}_/);
  await shot('api-key-made');
  await button("I've copied it").click();
  await expect(admin.locator('body')).not.toContainText(token);
  await expect(admin.locator('tr[data-key="E2E script"]')).toContainText('Read');

  const script = await request.newContext({
    baseURL,
    extraHTTPHeaders: { authorization: `Bearer ${token}` },
  });
  expect((await script.get('/api/v1/devices')).status()).toBe(200);
  const write = await script.post('/api/v1/devices', { data: { name: 'nope' } });
  expect(write.status()).toBe(403);
  expect((await script.get('/api/v1/users')).status()).toBe(403);

  await admin.reload();
  await expect(admin.locator('tr[data-key="E2E script"]')).toContainText('from');
  await admin
    .locator('tr[data-key="E2E script"]')
    .getByRole('button', { name: 'Revoke E2E script' })
    .click();
  await admin.locator('colony-modal[open]').getByRole('button', { name: 'Revoke' }).click();
  await expect(admin.locator('tr[data-key="E2E script"]')).toHaveCount(0);
  expect((await script.get('/api/v1/devices')).status()).toBe(401);
  await script.dispose();
});

test('an incoming webhook counts its calls', async ({ baseURL }) => {
  const button = buttonOf(admin);
  await button('Add a webhook').click();
  await admin.locator('colony-modal[open]').getByLabel('Name').fill('E2E uptime');
  await button('Create').click();
  const token = (await admin.locator('[data-secret] .secret-value').textContent())!.trim();
  const row = admin.locator('tr[data-hook="E2E uptime"]');
  const path = (await row.locator('code').textContent())!.trim();
  expect(path).toMatch(/^\/api\/v1\/hooks\/[0-9a-f]{12}$/);

  const caller = await request.newContext({ baseURL });
  const ok = await caller.post(path, {
    headers: { 'x-colony-token': token },
    data: { status: 'down' },
  });
  expect(ok.status()).toBe(202);
  expect((await caller.post(path, { headers: { 'x-colony-token': 'wrong' } })).status()).toBe(401);
  await caller.dispose();
  await button("I've copied it").click();
  await admin.reload();
  await expect(admin.locator('tr[data-hook="E2E uptime"]')).toContainText('1 call');
  await shot('api-page');
});

test('the configuration exports as YAML and previews an import before applying it', async () => {
  const button = buttonOf(admin);
  await admin.goto('/admin/backups');
  const [download] = await Promise.all([
    admin.waitForEvent('download'),
    button('Export configuration').click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^colony-config-.*\.yaml$/);
  const file = await download.path();
  const yaml = await readFile(file, 'utf8');
  expect(yaml).toContain('colony: 1');
  expect(yaml).not.toContain('e2e-not-a-real-token');

  await admin.getByLabel('Import a configuration file…').setInputFiles({
    name: download.suggestedFilename(),
    mimeType: 'application/yaml',
    buffer: Buffer.from(yaml),
  });
  const table = admin.locator('table[data-import]');
  await expect(table).toContainText('Board');
  await expect(table).toContainText('Update');
  await shot('config-preview');
  await button(/^Import colony-config-.*\.yaml$/).click();
  await expect(admin.getByText('Imported', { exact: true })).toBeVisible();
  await expect(table).not.toContainText('Failed');
});
