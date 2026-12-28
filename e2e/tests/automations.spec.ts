import { expect, test } from '@playwright/test';
import { apiOf, AUTH_FILE, buttonOf } from './helpers.js';

/** An automation made in the browser changes what a full screen board shows when it runs. */
test('an automation switches a full screen board', async ({ page, browser, baseURL }) => {
  await page.goto('/');
  const api = await apiOf(page);
  const button = buttonOf(page);
  const stamp = Date.now();
  const board = async (name: string, slug: string) =>
    (await api('POST', '/boards', { name, slug: `${slug}-${stamp}` })) as { id: number };
  const [everyday, race] = [
    await board('E2E Everyday', 'everyday'),
    await board('E2E Race', 'race'),
  ];
  const context = await browser.newContext({ baseURL, storageState: AUTH_FILE });
  const screen = await context.newPage();
  const row = page.locator('li[data-automation="E2E Race night"]');
  try {
    await screen.goto(`/b/everyday-${stamp}`);
    await buttonOf(screen)('Full screen').click();
    await expect(screen.locator('.topbar')).toBeHidden();

    await page.goto('/admin/automations');
    await button('Add an automation').click();
    const dialog = page.locator('colony-modal[open]');
    await dialog.getByLabel('What happens').selectOption('time');
    await dialog.getByLabel('Time', { exact: true }).fill('04:30');
    for (const day of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'])
      await dialog.getByLabel(day).uncheck();
    await button('Change a screen').click();
    await button('Remove step 1').click();
    // Nothing chosen yet: said at the step, and nothing is saved.
    await button('Save').click();
    await expect(dialog.getByText('Choose something here.')).toBeVisible();
    await dialog.getByLabel('Show', { exact: true }).selectOption({ label: 'E2E Race' });
    await dialog.getByLabel('Name', { exact: true }).fill('E2E Race night');
    await button('Save').click();

    await expect(row).toContainText('At 04:30, Sat, Sun');
    await expect(row).toContainText('Show E2E Race on every screen');
    await expect(row).toContainText("Hasn't run yet.");
    await row.getByRole('button', { name: 'Run now' }).click();
    await page.locator('colony-modal[open]').getByRole('button', { name: 'Run now' }).click();
    await expect(screen.getByRole('heading', { name: 'E2E Race', level: 1 })).toBeVisible();
    await expect(screen.locator('.topbar')).toBeHidden();
    await expect(row).toContainText('Done');
    await row.locator('summary').click();
    await expect(row.getByRole('list', { name: 'Runs' }).getByRole('listitem')).toHaveCount(1);

    // Off, and off after a reload.
    await row.getByLabel('E2E Race night is on').click();
    await expect(row.getByLabel('E2E Race night is on')).not.toBeChecked();
    await page.reload();
    await expect(row.getByLabel('E2E Race night is on')).not.toBeChecked();

    await row.getByRole('button', { name: 'Delete E2E Race night' }).click();
    await page.locator('colony-modal[open]').getByRole('button', { name: 'Delete' }).click();
    await expect(row).toHaveCount(0);
  } finally {
    await context.close();
    const { items } = (await api('GET', '/automations')) as {
      items: { id: number; name: string }[];
    };
    for (const a of items.filter((i) => i.name.startsWith('E2E ')))
      await api('DELETE', `/automations/${a.id}`);
    for (const b of [everyday, race]) await api('DELETE', `/boards/${b.id}`, {});
  }
});
