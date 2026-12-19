import { expect, test, type Page } from '@playwright/test';
import { apiOf, AUTH_FILE, ensureModule } from './helpers.js';

/**
 * Phase 4.1: the Apps module. Bulk add puts tiles on a board, the status dot comes from the
 * core's check, and a Homarr configuration imports into sections.
 */
test.describe.configure({ mode: 'serial' });

let admin: Page;
// Its own board, so the specs after this one find Home as they expect.
const BOARD = 'apps-e2e';
// An address the Colony server itself can reach (the check runs in the core).
const SELF = process.env.COLONY_E2E_SELF_URL || 'http://localhost:8080/readyz';

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext({ storageState: AUTH_FILE })).newPage();
  await admin.goto('/');
  await ensureModule(admin, 'apps');
  const api = await apiOf(admin);
  const got = await admin.request.get(`/api/v1/boards/${BOARD}`);
  const board = (
    got.ok() ? await got.json() : await api('POST', '/boards', { name: 'Apps test', slug: BOARD })
  ) as { id: number; revision: number };
  await api('PUT', `/boards/${board.id}/content`, { revision: board.revision, items: [] });
});

test.afterAll(async () => {
  const api = await apiOf(admin);
  const got = await admin.request.get(`/api/v1/boards/${BOARD}`);
  if (got.ok()) await api('DELETE', `/boards/${((await got.json()) as { id: number }).id}`, {});
  await admin.close();
});

test('bulk add puts tiles on a board with a live status dot', async () => {
  await admin.goto('/');
  // An admin tool: not in the top bar, but under Admin.
  await expect(
    admin.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Add apps' }),
  ).toHaveCount(0);
  await admin
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Admin' })
    .click();
  await admin
    .getByRole('navigation', { name: 'Admin' })
    .getByRole('link', { name: 'Add apps' })
    .click();
  await expect(admin).toHaveURL(/\/admin\/m\/apps\/add$/);
  await expect(admin.getByRole('heading', { name: 'Add apps', level: 1 })).toBeVisible();
  await admin.getByLabel('Apps', { exact: true }).fill(`Colony itself | ${SELF}\n\nnot an app`);
  await admin.getByLabel('In a new section (optional)').fill('Services');
  await admin.locator('#apps-board').selectOption({ label: 'Apps test' });
  await admin.getByRole('button', { name: 'Add apps' }).click();
  const result = admin.getByRole('status').filter({ hasText: 'Added' });
  await expect(result).toContainText('Added 1 app, 1 section (2 items).');
  await expect(result).toContainText('Line 3: no address');

  await result.getByRole('button', { name: 'Open the board' }).click();
  await expect(admin).toHaveURL(new RegExp(`/b/${BOARD}$`));
  await expect(admin.getByText('Services')).toBeVisible();
  const tile = admin.getByRole('link', { name: /^Colony itself/ });
  await expect(tile).toHaveAttribute('href', SELF);
  await expect(tile).toHaveAttribute('target', '_blank');
  // The core checks the address; the dot turns up within a refresh or two.
  await expect(tile).toHaveAttribute('aria-label', /Colony itself, Up/, { timeout: 45_000 });
});

test('imports a Homarr configuration into sections', async () => {
  await admin.goto('/m/apps/add');
  const config = {
    schemaVersion: 2,
    categories: [{ id: 'c1', name: 'Downloads', position: 1 }],
    apps: [
      {
        name: 'Sonarr',
        url: 'http://192.0.2.10:8989',
        behaviour: { externalUrl: 'https://sonarr.example.com', isOpeningNewTab: false },
        network: { enabledStatusChecker: false },
        area: { type: 'category', properties: { id: 'c1' } },
      },
    ],
    widgets: [{ type: 'dns-hole-summary', properties: {}, area: { type: 'wrapper' } }],
  };
  await admin.getByLabel('Homarr configuration').setInputFiles({
    name: 'default.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(config)),
  });
  await admin.locator('#homarr-board').selectOption({ label: 'Apps test' });
  await admin.getByRole('button', { name: 'Import' }).click();
  const result = admin.getByRole('status').filter({ hasText: 'Added' });
  await expect(result).toContainText('Added 1 app, 1 section');
  await expect(result).toContainText('dns-hole-summary');

  await admin.goto(`/b/${BOARD}`);
  await expect(admin.getByText('Downloads')).toBeVisible();
  const tile = admin.getByRole('link', { name: /^Sonarr/ });
  await expect(tile).toHaveAttribute('href', 'https://sonarr.example.com/');
  await expect(tile).not.toHaveAttribute('target', '_blank');
});
