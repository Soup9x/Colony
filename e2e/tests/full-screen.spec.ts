import { expect, test } from '@playwright/test';
import { apiOf, buttonOf } from './helpers.js';

/** Full screen: only the board on the whole screen, and every way out of it. */
test('a board fills the screen, survives a reload, and comes back', async ({ page }) => {
  await page.goto('/');
  const api = await apiOf(page);
  const slug = `screen-${Date.now()}`;
  const board = (await api('POST', '/boards', { name: 'Second monitor', slug })) as { id: number };
  const button = buttonOf(page);
  const topbar = page.locator('.topbar');
  const native = () => page.evaluate(() => document.fullscreenElement !== null);
  try {
    await page.goto(`/b/${slug}`);
    await expect(topbar).toBeVisible();

    await button('Full screen').click();
    await expect(topbar).toBeHidden();
    await expect(page.locator('.board-tabs')).toHaveCount(0);
    await expect(page.locator('.app-footer')).toBeHidden();
    await expect(button('Edit')).toHaveCount(0);
    await expect.poll(native).toBe(true);
    await expect(button("Hide the browser's bars")).toHaveCount(0);

    // The way out is there while the mouse moves, and gets out of the way after that.
    const bar = page.locator('.full-screen-bar');
    await expect(bar).toHaveCSS('opacity', '0');
    await page.mouse.move(300, 300);
    await expect(bar).toHaveCSS('opacity', '1');

    // A reload (a module update does one) ends the browser's part only.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Second monitor' })).toBeVisible();
    await expect(topbar).toBeHidden();
    if (!(await native())) await button("Hide the browser's bars").click();
    await expect.poll(native).toBe(true);

    await page.mouse.move(400, 300);
    await button('Leave full screen').click();
    await expect(topbar).toBeVisible();
    await expect.poll(native).toBe(false);
    await expect(page).toHaveURL(new RegExp(`/b/${slug}$`));
  } finally {
    await api('DELETE', `/boards/${board.id}`, {});
  }
});
