import { expect, test } from '@playwright/test';
import { buttonOf } from './helpers.js';

/** The sign-in log, signed-in browsers, and the way to 2FA from the user name. */
const PASSWORD = 'sign-ins passphrase 42';

test('sign-ins are logged with their address, and a browser can be signed out from afar', async ({
  page,
  browser,
}) => {
  const button = buttonOf(page);
  await page.goto('/admin/users');
  await button('Add viewer').click();
  const add = page.locator('colony-modal', { hasText: 'Add a viewer' });
  await add.getByLabel('Username').fill('visitor');
  await add.getByRole('button', { name: 'Create viewer' }).click();
  const temp = (await page.getByTestId('one-time-password').textContent())!.trim();
  await button('Done').click();

  const other = await (
    await browser.newContext({ storageState: { cookies: [], origins: [] } })
  ).newPage();
  await other.goto('/login');
  for (const password of [PASSWORD, temp]) {
    await other.getByLabel('Username').fill('visitor');
    await other.getByLabel('Password', { exact: true }).fill(password);
    await other.getByRole('button', { name: 'Sign in' }).click();
    if (password !== temp)
      await expect(other.getByText('Wrong username or password')).toBeVisible();
  }
  await expect(other.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();

  await page.goto('/admin/sign-ins');
  await page.getByLabel('Search by address, user or browser').fill('visitor');
  const rows = page.locator('.data-table tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('Signed in');
  await expect(rows.nth(0)).toContainText(/\d+\.\d+\.\d+\.\d+/);
  await expect(rows.nth(0)).toContainText('Chrome');
  await expect(rows.nth(1)).toContainText('Sign-in refused');

  const session = page.locator('[data-session="other"]', { hasText: 'visitor' });
  await session.getByRole('button', { name: 'Sign out' }).click();
  await expect(session).toHaveCount(0);
  await expect(rows.nth(0)).toContainText('Signed out remotely');
  await other.reload();
  await expect(other.getByRole('heading', { name: 'Sign in' })).toBeVisible();

  await page.goto('/admin/users');
  await page.locator('tr[data-user="visitor"]').getByRole('button', { name: 'Remove' }).click();
  await page
    .locator('colony-modal', { hasText: 'Remove visitor?' })
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(page.locator('tr[data-user="visitor"]')).toHaveCount(0);
});

test('the user name in the top bar leads to 2FA and the session limits', async ({ page }) => {
  await page.goto('/');
  await page.locator('a.user-chip').click();
  await expect(page).toHaveURL(/\/settings\/security$/);
  await expect(page.getByRole('heading', { name: 'Two-factor authentication' })).toBeVisible();
  await expect(page.getByText('This browser')).toBeVisible();
  await expect(page.getByLabel('Sign out when not used for')).toHaveValue(String(30 * 24 * 60));
});
