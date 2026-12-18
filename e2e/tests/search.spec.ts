import { expect, test, type Page } from '@playwright/test';
import { ensureHello } from './helpers.js';

/**
 * Phase 3.7 done-when: search with Ctrl/Cmd+K and run a hello action from it. Also: an
 * action that needs confirmation, a module's own result (with its params), a board, and a
 * `!bang` web shortcut.
 */
test.describe.configure({ mode: 'serial' });

let page: Page;

const palette = () => page.locator('colony-modal').filter({ has: page.getByRole('combobox') });
const search = async (q: string) => {
  if (!(await palette().count())) {
    // The shortcut listens once the app shell is up.
    await expect(page.getByRole('button', { name: 'Search (Ctrl+K)' })).toBeVisible();
    await page.keyboard.press('Control+k');
  }
  const box = page.getByRole('combobox', { name: 'Search Colony' });
  await box.fill(q);
  return box;
};

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: '.auth/admin.json' });
  // Bang shortcuts open the web; answer them locally.
  await context.route('https://www.google.com/**', (r) =>
    r.fulfill({ status: 200, contentType: 'text/html', body: '<title>stub</title>' }),
  );
  page = await context.newPage();
  await page.goto('/');
  await ensureHello(page);
});

test('Ctrl+K finds a hello action, asks for its params and runs it', async () => {
  await page.goto('/');
  const box = await search('say hello');
  await expect(page.getByRole('option', { name: /Say hello/ })).toBeVisible();
  await box.press('Enter');
  const form = page.locator('colony-modal', { hasText: 'Say hello' });
  await form.getByLabel('name').fill('Searcher');
  await form.getByRole('button', { name: 'Run' }).click();
  await expect(page.getByRole('status')).toContainText('Said hello to Searcher');
});

test("a module's own result runs with the params it carries", async () => {
  const box = await search('searcher');
  const option = page.getByRole('option', { name: /Greet Searcher again/ });
  await expect(option).toBeVisible();
  await box.press('ArrowDown');
  await option.click();
  await expect(page.getByRole('status')).toContainText('Said hello to Searcher (greeting #');
});

test('an action that needs confirmation asks first', async () => {
  await search('reset greetings');
  await page.getByRole('option', { name: /Reset greetings/ }).click();
  await expect(page.getByRole('dialog', { name: 'Are you sure?' })).toBeVisible();
  // Slotted content belongs to the <colony-modal> host, not the dialog in its shadow root.
  const confirm = page.locator('colony-modal', { hasText: 'Are you sure?' });
  await confirm.getByRole('button', { name: 'Run it' }).click();
  await expect(page.getByRole('status')).toContainText(/Removed \d+ greetings/);
});

test('boards and pages are found and opened', async () => {
  await page.keyboard.press('Escape');
  await page.goto('/admin/modules');
  await search('home');
  await expect(page.getByRole('option', { name: 'Home' })).toBeVisible();
  await page.getByRole('option', { name: 'Home' }).click();
  await expect(page).toHaveURL(/\/$/);
  await search('appearance');
  await page.getByRole('option', { name: 'Appearance' }).click();
  await expect(page).toHaveURL(/\/admin\/appearance$/);
});

test('!g searches the web in a new tab', async () => {
  const box = await search('!g colony dashboard');
  await expect(page.getByRole('option', { name: /Search Google for/ })).toBeVisible();
  const [popup] = await Promise.all([page.waitForEvent('popup'), box.press('Enter')]);
  expect(popup.url()).toBe('https://www.google.com/search?q=colony%20dashboard');
  await popup.close();
});
