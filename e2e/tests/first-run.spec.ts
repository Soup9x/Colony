import { expect, test, type Page } from '@playwright/test';
import { generate } from 'otplib';
import { AUTH_FILE } from './helpers.js';

/**
 * The SPEC's first-run promise: from a fresh install to signed in on a dashboard.
 * Then 2FA from settings, sign out, and sign in again with a TOTP code.
 * Needs a fresh instance and its setup code (COLONY_SETUP_CODE).
 */
const SETUP_CODE = process.env.COLONY_SETUP_CODE ?? '';
const USER = 'admin';
const PASSWORD = 'correct horse battery staple';

test.describe.configure({ mode: 'serial' });

let page: Page;
let totpSecret = '';

test.beforeAll(async ({ browser }) => {
  test.skip(!SETUP_CODE, 'COLONY_SETUP_CODE is not set');
  page = await browser.newPage();
});

/** Optional screenshots for visual review: COLONY_SCREENSHOTS=dir. */
const snap = async (name: string) => {
  const dir = process.env.COLONY_SCREENSHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png`, fullPage: true });
};

/** Click a <colony-button> by its visible text (the real <button> is in its shadow root). */
const button = (name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });

test('a new visitor is sent to the setup wizard', async () => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.getByRole('heading', { name: 'Welcome to Colony' })).toBeVisible();
  await snap('01-code');
});

test('a wrong setup code is rejected', async () => {
  await page.getByLabel('Setup code').fill('AAAA-AAAA-AAAA');
  await button('Continue').click();
  await expect(page.getByRole('alert')).toContainText('setup code is not right');
  await snap('02-code-error');
});

test('the setup code and an admin account claim the instance', async () => {
  await page.getByLabel('Setup code').fill(SETUP_CODE.toLowerCase());
  await button('Continue').click();
  await expect(page.getByRole('heading', { name: 'Create your admin account' })).toBeVisible();
  await page.getByLabel('Username').fill(USER);
  await snap('03-admin');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Repeat password').fill(PASSWORD);
  await page.getByLabel('Repeat password').press('Enter'); // Enter submits too
  await expect(page.getByRole('heading', { name: 'Save your recovery kit' })).toBeVisible();
});

test('the recovery kit is shown and downloadable before continuing', async () => {
  await expect(page.getByText('Master key')).toBeVisible();
  await snap('04-recovery');
  await expect(button('Continue')).toHaveAttribute('aria-disabled', 'true');
  const download = page.waitForEvent('download');
  await button(/Download recovery kit/).click();
  expect((await download).suggestedFilename()).toBe('colony-recovery-kit.txt');
  await expect(page.getByLabel("I've saved the recovery kit somewhere safe")).toBeChecked();
  await button('Continue').click();
});

test('time zone, units, starter board and agent steps finish setup', async () => {
  await expect(page.getByRole('heading', { name: 'Time zone and units' })).toBeVisible();
  await page.getByLabel('Time zone').selectOption('Europe/Berlin');
  await page.getByLabel('Temperature').selectOption('C');
  await snap('05-prefs');
  await button('Continue').click();
  await expect(page.getByRole('heading', { name: 'Pick a starter board' })).toBeVisible();
  await snap('06-board');
  await page.getByText('Empty board').click();
  await button('Continue').click();
  await expect(page.getByRole('heading', { name: 'Connect your first host' })).toBeVisible();
  await snap('07-agent');
  await button('Finish setup').click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await snap('08-dashboard');
});

test('settings remember the wizard choices', async () => {
  await page.goto('/settings/general');
  await expect(page.getByLabel('Time zone')).toHaveValue('Europe/Berlin');
});

test('2FA can be turned on from Settings → Security', async () => {
  await page.goto('/settings/security');
  await button('Turn on 2FA').click();
  await page.getByText("Can't scan it?").click();
  totpSecret = (await page.locator('code.secret-inline').textContent())!.trim();
  await snap('09-2fa-scan');
  expect(totpSecret).toMatch(/^[A-Z2-7]{16,}$/);
  await page.getByLabel('Code from the app').fill(await generate({ secret: totpSecret }));
  await button('Turn on').click();
  await expect(page.getByText('Save these backup codes')).toBeVisible();
  await expect(page.locator('.code-list li')).toHaveCount(10);
  await snap('10-backup-codes');
  await button('Done').click();
  await expect(page.getByText('On. Signing in needs a code')).toBeVisible();
});

test('sign out, then sign in with password and TOTP', async () => {
  await button(/Sign out/).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Username').fill(USER);
  await page.getByLabel('Password').fill('wrong password here');
  await button('Sign in').click();
  await expect(page.getByRole('alert')).toContainText('Wrong username or password');
  await page.getByLabel('Password').fill(PASSWORD);
  await button('Sign in').click();
  await expect(page.getByRole('heading', { name: 'Two-factor code' })).toBeVisible();
  await snap('11-login-2fa');
  // Use the next time step so it isn't a replay of the enrollment code.
  const code = await generate({ secret: totpSecret, epoch: Math.floor(Date.now() / 1000) + 30 });
  await page.getByLabel('Code').fill(code);
  await button('Verify').click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
});

test('the dashboard shows the default board with an edit mode', async () => {
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
  await expect(page.getByText('This board is empty')).toBeVisible();
  await button(/Edit/).click();
  await expect(page.locator('.board.is-editing')).toBeVisible();
  await expect(page.getByText('Edit mode is on')).toBeVisible();
  await snap('12-board-edit');
  await button(/Done/).click();
  await expect(page.locator('.board.is-editing')).toHaveCount(0);
});

test('the app is installable: manifest and icons are served', async () => {
  const res = await page.request.get('/manifest.webmanifest');
  expect(res.ok()).toBe(true);
  expect(res.headers()['content-type']).toContain('application/manifest+json');
  const manifest = await res.json();
  for (const icon of manifest.icons) expect((await page.request.get(icon.src)).ok()).toBe(true);
});

test('the dashboard works at phone width', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await snap('13-phone');
  await page.setViewportSize({ width: 1280, height: 720 });
});

test('the admin session is kept for the other specs', async () => {
  await page.context().storageState({ path: AUTH_FILE });
});
