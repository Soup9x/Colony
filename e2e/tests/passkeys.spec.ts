import { generate } from 'otplib';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { apiOf, AUTH_FILE, buttonOf } from './helpers.js';

/**
 * Phase 8: a passkey as the second factor, with Chromium's virtual authenticator. Runs on a
 * viewer of its own so the shared admin session is untouched. Passkeys need a secure context:
 * this works because the e2e run opens Colony on http://localhost.
 */
test.describe.configure({ mode: 'serial' });

const USER = 'e2e-passkey';
const PASSWORD = 'a long passphrase for passkeys 42';
let userId = '';
let page: Page;
let totpSecret = '';

async function virtualAuthenticator(p: Page) {
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
}

async function adminApi(browser: Browser) {
  const admin = await (await browser.newContext({ storageState: AUTH_FILE })).newPage();
  await admin.goto('/');
  return { admin, api: await apiOf(admin) };
}

test.beforeAll(async ({ browser, baseURL }) => {
  test.skip(
    !/^http:\/\/localhost[:/]|^https:/.test(baseURL ?? ''),
    'Passkeys need https or localhost',
  );
  const { admin, api } = await adminApi(browser);
  const made = (await api('POST', '/users', { username: USER })) as {
    user: { id: string };
    password: string;
  };
  userId = made.user.id;
  await admin.close();

  page = await (await browser.newContext()).newPage();
  await virtualAuthenticator(page);
  // Sign in, set a password and turn on TOTP through the API: the UI for those has its own tests.
  await page.goto('/login');
  const login = await page.request.post('/api/v1/auth/login', {
    data: { username: USER, password: made.password },
    headers: { origin: new URL(baseURL!).origin },
  });
  const csrf = ((await login.json()) as { csrfToken: string }).csrfToken;
  const headers = { origin: new URL(baseURL!).origin, 'x-colony-csrf': csrf };
  expect(
    (
      await page.request.post('/api/v1/auth/password', {
        data: { currentPassword: made.password, newPassword: PASSWORD },
        headers,
      })
    ).ok(),
  ).toBe(true);
  const setup = await page.request.post('/api/v1/auth/2fa/setup', { headers });
  totpSecret = ((await setup.json()) as { secret: string }).secret;
  const enable = await page.request.post('/api/v1/auth/2fa/enable', {
    data: { code: await generate({ secret: totpSecret }) },
    headers,
  });
  expect(enable.ok()).toBe(true);
});

test.afterAll(async ({ browser }) => {
  await page?.close();
  if (!userId) return;
  const { admin } = await adminApi(browser);
  const csrf = (
    (await (await admin.request.get('/api/v1/auth/me')).json()) as { csrfToken: string }
  ).csrfToken;
  await admin.request.delete(`/api/v1/users/${userId}`, {
    headers: { 'x-colony-csrf': csrf, origin: new URL(admin.url()).origin },
  });
  await admin.close();
});

test('a passkey is added in Settings → Security and confirms the next sign-in', async () => {
  const button = buttonOf(page);
  await page.goto('/settings/security');
  const card = page.locator('colony-card', { hasText: 'Passkeys' });
  await card.getByLabel('Name').fill('E2E key');
  await button('Add a passkey').click();
  await expect(page.locator('li[data-passkey="E2E key"]')).toBeVisible();
  const dir = process.env.COLONY_SCREENSHOTS;
  if (dir) await page.screenshot({ path: `${dir}/passkeys.png`, fullPage: true });

  await button(/Sign out/).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Username').fill(USER);
  await page.getByLabel('Password').fill(PASSWORD);
  await button('Sign in').click();
  await expect(page.getByRole('heading', { name: 'Two-factor code' })).toBeVisible();
  await button('Use a passkey instead').click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await page.goto('/settings/security');
  await expect(page.locator('li[data-passkey="E2E key"]')).toContainText('last used');
});
