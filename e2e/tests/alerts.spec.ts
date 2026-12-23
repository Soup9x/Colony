import { expect, test, type Page } from '@playwright/test';
import { apiOf, AUTH_FILE, buttonOf } from './helpers.js';

/**
 * Phase 8: notification channels, maintenance windows and alert rules, set up from the
 * admin pages. Delivery and the rule engine are covered by core integration tests (CI has
 * no Discord or mail server to send to).
 */
test.describe.configure({ mode: 'serial' });

let admin: Page;
const HOOK = 'https://discord.com/api/webhooks/1234567890/e2e-not-a-real-token';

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
  for (const [path, key] of [
    ['/alert-rules', 'alert-rules'],
    ['/maintenance-windows', 'maintenance-windows'],
    ['/notification-channels', 'notification-channels'],
  ] as const) {
    const list = (await api('GET', path)) as { items: { id: number; name: string }[] };
    for (const item of list.items.filter((i) => i.name.startsWith('E2E ')))
      await api('DELETE', `/${key}/${item.id}`).catch(() => {});
  }
  await admin.close();
});

test('a Discord channel keeps its webhook URL to itself', async () => {
  const button = buttonOf(admin);
  await admin.goto('/admin/notifications');
  await button('Add a channel').click();
  const dialog = admin.locator('colony-modal[open]');
  await dialog.getByLabel('Name').fill('E2E Discord');
  await dialog.getByLabel('Webhook URL').fill('https://example.com/hook');
  await button('Save').click();
  await expect(dialog.getByRole('alert')).toContainText('webhook URL Discord shows');
  await dialog.getByLabel('Webhook URL').fill(HOOK);
  await dialog.getByLabel('Minimum severity').selectOption('warning');
  await button('Save').click();
  const row = admin.locator('tr[data-channel="E2E Discord"]');
  await expect(row).toContainText('Discord webhook');
  await expect(row).toContainText('Warning and critical alerts');
  await expect(admin.locator('body')).not.toContainText('e2e-not-a-real-token');

  await row.getByRole('button', { name: 'Edit', exact: true }).click();
  const url = admin.locator('colony-modal[open]').getByLabel('Webhook URL');
  await expect(url).toHaveValue('');
  await expect(url).toHaveAttribute('placeholder', /.+/);
  await shot('notifications-edit');
  await button('Cancel').click();
});

test("an ntfy channel can carry one person's reminders only", async () => {
  const button = buttonOf(admin);
  await admin.goto('/admin/notifications');
  await button('Add a channel').click();
  const dialog = admin.locator('colony-modal[open]');
  await dialog.getByLabel('Type').selectOption('ntfy');
  await dialog.getByLabel('Name').fill('E2E Phone');
  await expect(dialog.getByLabel('Topic')).toHaveValue(/^colony-\w{20}$/);
  await dialog.getByLabel('Server').fill('http://127.0.0.1:9');
  await dialog.getByLabel('Send alerts and module notifications here').uncheck();
  await expect(dialog.getByLabel('Minimum severity')).toHaveCount(0);
  await dialog.getByLabel('Reminders for').selectOption({ index: 1 });
  await shot('notifications-ntfy');
  await button('Save').click();
  const row = admin.locator('tr[data-channel="E2E Phone"]');
  await expect(row).toContainText('Reminders for');
  await expect(row).not.toContainText('Alerts');
  // Nothing listens there: the test says so instead of claiming success.
  await row.getByRole('button', { name: 'Send a test' }).click();
  await expect(row).toContainText("Couldn't reach ntfy");
});

test('maintenance covering everything is shown as active', async () => {
  const button = buttonOf(admin);
  await button('Plan maintenance').first().click();
  const dialog = admin.locator('colony-modal[open]');
  await dialog.getByLabel('Name').fill('E2E Upgrade');
  await button('Save').click();
  const row = admin.locator('tr[data-window="E2E Upgrade"]');
  await expect(row).toContainText('Active now');
  await expect(row).toContainText('Everything');
  await shot('notifications');
});

test('an alert rule is added and described', async () => {
  const button = buttonOf(admin);
  await admin.goto('/admin/alerts');
  await expect(admin.getByText('All clear')).toBeVisible();
  await button('Add a rule').click();
  const dialog = admin.locator('colony-modal[open]');
  await dialog.getByLabel('Name', { exact: true }).fill('E2E Hot CPU');
  await dialog.getByLabel('Watch').selectOption('metric');
  await dialog.getByLabel('Metric').fill('cpu.percent');
  await dialog.getByLabel('Value').fill('90');
  await dialog.getByLabel('For (minutes)').fill('5');
  await dialog.getByLabel('Severity').selectOption('critical');
  await dialog.getByLabel('E2E Discord').check();
  await shot('alerts-rule');
  await button('Save').click();
  const row = admin.locator('tr[data-rule="E2E Hot CPU"]');
  await expect(row).toContainText('cpu.percent above 90 for 5 min');
  await expect(row).toContainText('All devices');
  await expect(row).toContainText('Critical');

  await button('Add a rule').click();
  await dialog.getByLabel('Name', { exact: true }).fill('E2E Samples');
  await dialog.getByLabel('Watch').selectOption('event');
  await dialog.getByLabel('Event type').fill('agent.sample');
  await button('Save').click();
  await expect(dialog.getByRole('alert')).toContainText('too often');
  await button('Cancel').click();
  await shot('alerts');
});
