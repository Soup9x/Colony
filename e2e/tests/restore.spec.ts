import { expect, test, type Page } from '@playwright/test';
import { apiOf, AUTH_FILE, buttonOf } from './helpers.js';

/**
 * Phase 8: a real restore from Admin → Backups. Colony restarts to restore, so this needs
 * Docker's restart policy (the CI install; COLONY_E2E_RESTORE=1). It runs late in the suite
 * (specs run in name order) so the restart doesn't disturb the specs that use agents.
 */
let admin: Page;
const PASSWORD = 'correct horse battery staple';

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext({ storageState: AUTH_FILE })).newPage();
  await admin.goto('/');
});
test.afterAll(async () => admin.close());

test('restore a backup from the UI: newer changes are gone, a safety backup is kept', async () => {
  test.skip(!process.env.COLONY_E2E_RESTORE, 'needs Docker to restart Colony (CI install)');
  test.setTimeout(300_000);
  const button = buttonOf(admin);
  let api = await apiOf(admin);
  await admin.goto('/admin/backups');
  const rows = admin.locator('tr[data-backup]');
  const before = await rows.count();
  await button('Back up now').click();
  await expect(rows).toHaveCount(before + 1, { timeout: 60_000 });
  const target = (await rows.first().getAttribute('data-backup'))!;
  const device = (await api('POST', '/devices', { name: 'e2e-after-backup' })) as { id: number };

  await rows.first().getByRole('button', { name: 'Restore' }).click();
  const dialog = admin.locator('colony-modal[open]');
  await dialog.getByLabel('Your password').fill('wrong password');
  await button('Restore and restart').click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByLabel('Your password').fill(PASSWORD);
  await button('Restore and restart').click();
  await expect(dialog.getByRole('status')).toContainText('restarting');

  // Colony goes away and comes back with the backup's data; the page reloads by itself.
  await expect
    .poll(
      async () => {
        const r = await admin.request.get('/api/v1/devices').catch(() => null);
        if (!r?.ok()) return 'down';
        const body = (await r.json()) as { items: { id: number }[] };
        return body.items.some((d) => d.id === device.id) ? 'old' : 'restored';
      },
      { timeout: 240_000, intervals: [2000] },
    )
    .toBe('restored');
  await expect(admin.getByText(`Before restoring ${target}`)).toBeVisible({ timeout: 60_000 });
  api = await apiOf(admin);
  const log = (await api('GET', '/activity?action=backup.restore')) as {
    items: { subject: string }[];
  };
  expect(log.items.some((e) => e.subject === target)).toBe(true);
});
