import { devices, expect, test } from '@playwright/test';
import { apiOf, AUTH_FILE, buttonOf, openTab } from './helpers.js';

/** A phone changes what a board in full screen on another monitor shows. */
test('a phone controls a full screen board', async ({ page, browser, baseURL }) => {
  await page.goto('/');
  const api = await apiOf(page);
  const stamp = Date.now();
  const make = async (name: string, slug: string) =>
    (await api('POST', '/boards', { name, slug: `${slug}-${stamp}` })) as { id: number };
  const one = await make('Vertical', 'vertical');
  const two = await make('Media wall', 'media-wall');
  const { defaultBrowserType: _, ...iPhone } = devices['iPhone 15'];
  const context = await browser.newContext({ ...iPhone, baseURL, storageState: AUTH_FILE });
  const phone = await context.newPage();
  const title = (name: string) => page.getByRole('heading', { name, level: 1 });
  try {
    await phone.goto('/');
    await openTab(phone, 'Remote');
    await expect(phone.getByRole('heading', { name: 'No screen to control yet' })).toBeVisible();

    // Going full screen is all it takes; the remote notices by itself.
    await page.goto(`/b/vertical-${stamp}`);
    await buttonOf(page)('Full screen').click();
    const showing = phone.getByRole('region', { name: 'On the screen' });
    await expect(showing.getByText('Showing Vertical')).toBeVisible();
    const tile = (name: string) => phone.getByRole('button', { name, exact: true });
    await expect(tile('Vertical')).toHaveAttribute('aria-pressed', 'true');

    await tile('Media wall').click();
    await expect(title('Media wall')).toBeVisible();
    await expect(showing.getByText('Showing Media wall')).toBeVisible();
    await expect(page.locator('.topbar')).toBeHidden();
    expect(await page.evaluate(() => document.fullscreenElement !== null)).toBe(true);

    // A name outlasts a reload, and so does being a screen.
    await buttonOf(phone)('Name this screen').click();
    await phone.getByLabel('Name', { exact: true }).fill('Vert Monitor');
    await buttonOf(phone)('Save').click();
    await expect(showing.getByRole('heading', { name: 'Vert Monitor' })).toBeVisible();
    await page.reload();
    await expect(title('Media wall')).toBeVisible();
    await expect(showing.getByRole('heading', { name: 'Vert Monitor' })).toBeVisible();
    await tile('Vertical').click();
    await expect(title('Vertical')).toBeVisible();

    await page.mouse.move(300, 300);
    await buttonOf(page)('Leave full screen').click();
    await expect(phone.getByRole('heading', { name: 'No screen to control yet' })).toBeVisible();
  } finally {
    await context.close();
    for (const b of [one, two]) await api('DELETE', `/boards/${b.id}`, {});
  }
});
