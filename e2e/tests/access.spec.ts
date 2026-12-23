import { expect, test, type Browser, type Page } from '@playwright/test';
import { apiOf, AUTH_FILE, buttonOf, ensureHello } from './helpers.js';

/**
 * Phase 3.8: viewer accounts, public kiosk boards and board options. A kiosk board loads
 * signed out, read-only; a viewer sees boards but can't change them, unless an admin lets
 * them edit one, and doesn't see one restricted to others.
 */
test.describe.configure({ mode: 'serial' });

let admin: Page;
const VIEWER_PASSWORD = 'viewer passphrase 42';

const signedOut = async (browser: Browser) =>
  (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();

async function boardSettings() {
  await admin.goto(`/b/${BOARD}`);
  await buttonOf(admin)('Edit').click();
  await admin.getByRole('button', { name: 'Board settings' }).click();
  return admin.locator('colony-modal', { hasText: 'Kiosk' });
}

// Its own board, so the specs after this one find Home as they expect.
const BOARD = 'hallway';

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext({ storageState: AUTH_FILE })).newPage();
  await admin.goto('/');
  await ensureHello(admin);
  const api = await apiOf(admin);
  const got = await admin.request.get(`/api/v1/boards/${BOARD}`);
  const board = (
    got.ok() ? await got.json() : await api('POST', '/boards', { name: 'Hallway', slug: BOARD })
  ) as { id: number; revision: number };
  await api('PUT', `/boards/${board.id}/content`, {
    revision: board.revision,
    items: [
      {
        id: 'kiosk-greeting',
        kind: 'widget',
        widget: 'hello.greeting',
        options: {},
        layout: { lg: { x: 0, y: 0, w: 2, h: 2 } },
      },
    ],
  });
});

test.afterAll(async () => {
  const api = await apiOf(admin);
  const board = (await api('GET', `/boards/${BOARD}`)) as { id: number };
  await api('DELETE', `/boards/${board.id}`, {});
});

test('board options: tab title, clock and a public kiosk link', async () => {
  const dialog = await boardSettings();
  await dialog.getByLabel('Tab title').fill('Wall display');
  await dialog.getByLabel('Tab title').press('Enter');
  await dialog.getByLabel('Show a clock').check();
  await expect(dialog.getByLabel('Show a clock')).toBeChecked();
  // The link shows at once, before the board is saved as public; the next test opens it.
  const saved = admin.waitForResponse(
    (r) => r.request().method() === 'PATCH' && r.request().postDataJSON()?.public === true,
  );
  await dialog.getByLabel(/Public kiosk board/).check();
  expect((await saved).ok()).toBe(true);
  await expect(dialog.locator('.kiosk-link code')).toHaveText(/\/k\/hallway$/);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await buttonOf(admin)('Done').click();
  await expect(admin).toHaveTitle('Wall display · Colony');
  await expect(admin.locator('.board-clock')).toBeVisible();
});

test('the kiosk board loads signed out, read-only', async ({ browser }) => {
  const kiosk = await signedOut(browser);
  await kiosk.goto(`/k/${BOARD}`);
  await expect(kiosk).toHaveTitle('Wall display');
  await expect(kiosk.getByRole('heading', { name: 'Hallway', level: 1 })).toBeVisible();
  await expect(kiosk.locator('.board-clock')).toBeVisible();
  // Widgets get live data over the guest socket.
  await expect(kiosk.locator('colony-hello-greeting').first()).toBeVisible();
  await expect(kiosk.locator('.widget-host[data-status="ok"]').first()).toBeVisible();
  // No app chrome, no editing.
  await expect(kiosk.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  await expect(kiosk.getByRole('button', { name: 'Edit' })).toHaveCount(0);

  // A private board isn't there.
  const other = await signedOut(browser);
  await other.goto('/k/no-such-board');
  await expect(other.getByRole('heading', { name: "This board isn't available" })).toBeVisible();

  // Made private while open: the kiosk notices.
  const dialog = await boardSettings();
  await dialog.getByLabel(/Public kiosk board/).uncheck();
  await expect(dialog.locator('.kiosk-link')).toHaveCount(0);
  await expect(kiosk.getByRole('heading', { name: "This board isn't available" })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await buttonOf(admin)('Done').click();
});

test('a viewer gets a one-time password, picks their own, and can only look until let in', async ({
  browser,
}) => {
  await admin.goto('/admin/users');
  await buttonOf(admin)('Add user').click();
  const add = admin.locator('colony-modal', { hasText: 'Add a user' });
  await add.getByLabel('Username').fill('wall');
  await add.getByRole('button', { name: 'Create user' }).click();
  const temp = (await admin.getByTestId('one-time-password').textContent())!.trim();
  expect(temp).toMatch(/^[a-z2-9]{4}(-[a-z2-9]{4}){3}$/);
  await buttonOf(admin)('Done').click();
  await expect(admin.locator('tr[data-user="wall"]')).toContainText('Viewer');

  const viewer = await signedOut(browser);
  await viewer.goto('/login');
  await viewer.getByLabel('Username').fill('wall');
  await viewer.getByLabel('Password', { exact: true }).fill(temp);
  await viewer.getByRole('button', { name: 'Sign in' }).click();
  await expect(viewer.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await viewer.getByLabel('Current password').fill(temp);
  await viewer.getByLabel('New password', { exact: true }).fill(VIEWER_PASSWORD);
  await viewer.getByLabel('Repeat new password').fill(VIEWER_PASSWORD);
  await viewer.getByRole('button', { name: 'Change password' }).click();

  await expect(viewer.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expect(viewer.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  await expect(viewer.getByRole('link', { name: 'Admin' })).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  // The server refuses writes, whatever the UI shows.
  const csrf = (
    (await (await viewer.request.get('/api/v1/auth/me')).json()) as { csrfToken: string }
  ).csrfToken;
  const res = await viewer.request.patch('/api/v1/boards/1', {
    headers: { 'x-colony-csrf': csrf, origin: new URL(viewer.url()).origin },
    data: { name: 'Mine now' },
  });
  expect(res.status()).toBe(403);

  // Restricted: gone for the viewer at once. Then let in as an editor.
  const lab = (await (await admin.request.get('/api/v1/auth/me')).json()) as { csrfToken: string };
  const made = await admin.request.post('/api/v1/boards', {
    headers: { 'x-colony-csrf': lab.csrfToken, origin: new URL(admin.url()).origin },
    data: { name: 'Shared lab' },
  });
  expect(made.ok()).toBe(true);
  await viewer.goto('/b/shared-lab');
  await expect(viewer.getByRole('heading', { name: 'Shared lab', level: 1 })).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Edit' })).toHaveCount(0);

  await admin.goto('/boards');
  await admin.getByRole('button', { name: 'More for Shared lab' }).click();
  await admin.getByRole('menuitem', { name: 'Access' }).click();
  const access = admin.locator('colony-modal', { hasText: 'Who can see this board' });
  await access.getByRole('radio', { name: /Only people I pick/ }).check();
  await access.getByRole('button', { name: 'Save' }).click();
  await expect(access.getByText('Saved')).toBeVisible();
  await expect(viewer.getByText("That board doesn't exist.")).toBeVisible();

  await access.getByLabel('wall').selectOption('edit');
  await access.getByRole('button', { name: 'Save' }).click();
  await expect(access.getByText('Saved')).toBeVisible();
  await viewer.goto('/b/shared-lab');
  await viewer.getByRole('button', { name: 'Edit' }).click();
  await viewer.getByRole('button', { name: 'Board settings' }).click();
  const settings = viewer.locator('colony-modal', { hasText: 'Shared lab settings' });
  await expect(settings.getByRole('tab', { name: 'Appearance' })).toBeVisible();
  await expect(settings.getByRole('tab', { name: 'Access' })).toHaveCount(0);
  await expect(settings.getByText('Public kiosk board')).toHaveCount(0);

  const boards = (await (await admin.request.get('/api/v1/boards')).json()) as {
    items: { id: number; slug: string }[];
  };
  await admin.request.delete(
    `/api/v1/boards/${boards.items.find((b) => b.slug === 'shared-lab')!.id}`,
    { headers: { 'x-colony-csrf': lab.csrfToken, origin: new URL(admin.url()).origin } },
  );
  await admin.goto('/admin/users');

  // Removed: signed out at once.
  await admin.locator('tr[data-user="wall"]').getByRole('button', { name: 'Remove' }).click();
  await admin
    .locator('colony-modal', { hasText: 'Remove wall?' })
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(admin.locator('tr[data-user="wall"]')).toHaveCount(0);
  expect((await viewer.request.get('/api/v1/boards')).status()).toBe(401);
});
