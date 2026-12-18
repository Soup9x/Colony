import { expect, test, type Page } from '@playwright/test';
import { apiOf, AUTH_FILE, buttonOf } from './helpers.js';

/**
 * Phase 8: backups and Colony's own health. (The restore from the UI is restore.spec.ts.)
 */
test.describe.configure({ mode: 'serial' });

let admin: Page;
/** The installed container calls itself (it listens on 8080 inside). */
const SELF = process.env.COLONY_E2E_SELF_URL || 'http://localhost:8080/readyz';

const shot = async (name: string) => {
  const dir = process.env.COLONY_SCREENSHOTS;
  if (dir) await admin.screenshot({ path: `${dir}/${name}.png`, fullPage: true });
};

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext({ storageState: AUTH_FILE })).newPage();
  await admin.goto('/');
});

test.afterAll(async () => {
  const api = await apiOf(admin).catch(() => null);
  await api?.('PATCH', '/system/heartbeat', { url: null }).catch(() => {});
  await admin.close();
});

test('back up now, from Admin → Backups', async () => {
  const button = buttonOf(admin);
  await admin.goto('/admin/backups');
  await expect(admin.getByLabel('Scheduled backups', { exact: true })).toHaveValue('daily');
  const rows = admin.locator('tr[data-backup]');
  const before = await rows.count();
  await button('Back up now').click();
  await expect(rows).toHaveCount(before + 1, { timeout: 60_000 });
  await expect(rows.first()).toContainText('Manual');
  await expect(admin.getByText('The last backup worked.')).toBeVisible();
  await shot('backups');
});

test('Admin → System shows Colony health and pings the heartbeat', async () => {
  const button = buttonOf(admin);
  await admin.goto('/admin/system');
  await expect(admin.locator('colony-stat[label="Modules running"]')).toBeVisible();
  await admin.getByLabel('Heartbeat URL').fill(SELF);
  await button('Save').click();
  await expect(admin.getByText(/Last ping/)).toBeVisible({ timeout: 15_000 });
  await expect(admin.getByLabel('Heartbeat URL')).toHaveValue('');
  await shot('system');
});
