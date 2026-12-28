import { expect, test } from '@playwright/test';
import { apiOf, buttonOf, openTab } from './helpers.js';

/** A playlist: made on the Boards page, played in full screen, left at the board it was on. */
test('boards take turns in full screen', async ({ page }) => {
  await page.goto('/');
  const api = await apiOf(page);
  const at = Date.now();
  const ids: number[] = [];
  for (const name of ['First', 'Second']) {
    const b = await api('POST', '/boards', { name, slug: `${name.toLowerCase()}-${at}` });
    ids.push(b.id as number);
  }
  const name = `Evening ${at}`;
  const button = buttonOf(page);
  const title = (of: string) => page.getByRole('heading', { name: of, level: 1 });
  const bar = page.locator('.playlist-bar');
  try {
    await openTab(page, 'Boards');
    await button('New playlist').click();
    const dialog = page.locator('colony-modal[open]');
    await dialog.getByLabel('Name').fill(name);
    await dialog.getByLabel('Board 1', { exact: true }).selectOption({ label: 'Second' });
    await dialog.getByLabel('Board 2', { exact: true }).selectOption({ label: 'First' });
    await dialog.getByRole('button', { name: 'Move board 2 up' }).click();
    await dialog.getByLabel('Time for board 2').selectOption('1 minute');
    await dialog.getByRole('button', { name: 'Save' }).click();
    const entry = page.locator('.playlist-list > li', { hasText: name });
    await expect(entry).toContainText('First (30 seconds) · Second (1 minute)');

    // The shortest time, which only the API takes: the test shouldn't wait longer.
    const id = await entry.getAttribute('data-playlist');
    const items = ids.map((boardId) => ({ boardId, seconds: 5 }));
    await api('PUT', `/playlists/${id}`, { name, items });
    await page.reload();

    await entry.getByRole('button', { name: `Play ${name}` }).click();
    await expect(title('First')).toBeVisible();
    await expect(page.locator('.topbar')).toBeHidden();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
    // By itself, and round to the first again.
    await expect(title('Second')).toBeVisible({ timeout: 20_000 });
    await expect(bar).toHaveCSS('opacity', '0'); // the change didn't bring the controls up
    await expect(title('First')).toBeVisible({ timeout: 20_000 });

    await page.mouse.move(300, 300);
    await expect(bar).toHaveCSS('opacity', '1');
    await bar.getByRole('button', { name: /^Pause/ }).click();
    await expect(bar).toContainText('Paused');
    await page.keyboard.press('ArrowRight');
    await expect(title('Second')).toBeVisible();
    await expect(bar).toContainText('2 of 2');

    // A reload (a module update does one) goes on with the same board.
    await page.reload();
    await expect(title('Second')).toBeVisible();

    await page.mouse.move(400, 300);
    await button('Leave full screen').click();
    await expect(page.locator('.topbar')).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/b/second-${at}$`));

    await openTab(page, 'Boards');
    await entry.getByRole('button', { name: `More for ${name}` }).click();
    await page.getByRole('menuitem', { name: 'Delete playlist' }).click();
    await page.locator('colony-modal[open]').getByRole('button', { name: 'Delete' }).click();
    await expect(entry).toHaveCount(0);
  } finally {
    for (const id of ids) await api('DELETE', `/boards/${id}`, {});
  }
});
