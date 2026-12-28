import { expect, test } from '@playwright/test';
import { openAccountMenu, openTab } from './helpers.js';

const modulePage = (id: string, title: string) => ({
  key: `nav-${id}`,
  moduleId: `nav-${id}`,
  id,
  title,
  element: `colony-nav-${id}`,
  script: '/none.js',
  nav: true,
});

/** Always the same tabs, whichever modules the other specs installed. */
const items = [
  modulePage('a', 'Containers'),
  modulePage('b', 'Calendar'),
  modulePage('c', 'Pulse'),
];

/** Every tab of the top bar can be reached, however narrow the window is. */
test('tabs that do not fit are under More', async ({ page }) => {
  await page.route('**/api/v1/pages', (r) => r.fulfill({ json: { items } }));
  await page.setViewportSize({ width: 1920, height: 800 });
  await page.goto('/boards');
  const nav = page.getByRole('navigation', { name: 'Main' });
  const tabs = nav.getByRole('link');
  const more = nav.getByRole('button', { name: 'More' });
  await expect(tabs).toHaveCount(7);
  await expect(more).toBeHidden();

  for (const width of [1067, 800, 641]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(async () => {
      if ((await more.getAttribute('aria-expanded')) === 'false') await more.click();
      await expect(tabs).toHaveCount(7, { timeout: 500 });
    }).toPass();
    // Nothing is cut off or under the search button.
    const end = (await page.locator('.topbar-end').boundingBox())!;
    for (const tab of await nav.locator(':scope > :is(a, button):visible').all()) {
      const box = (await tab.boundingBox())!;
      expect(box.x + box.width, `${width} px`).toBeLessThanOrEqual(end.x + 1);
    }
    expect(end.x + end.width, `${width} px`).toBeLessThanOrEqual(width);
    await page.keyboard.press('Escape');
    await expect(more).toHaveAttribute('aria-expanded', 'false');
  }

  await openTab(page, 'Pulse');
  await expect(page).toHaveURL(/\/m\/nav-c\/c$/);
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toHaveClass(/active/);
});

test('phones have the main pages along the bottom', async ({ page }) => {
  await page.route('**/api/v1/pages', (r) => r.fulfill({ json: { items } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/boards');
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.locator(':scope > :is(a, button)')).toHaveText([
    'Dashboard',
    'Boards',
    'Remote',
    'Devices',
    'More',
  ]);
  const menu = await openAccountMenu(page);
  await expect(menu.getByRole('link', { name: 'Remote' })).toHaveCount(0); // it's in the bar
  await page.keyboard.press('Escape');
  const box = (await nav.boundingBox())!;
  expect(Math.round(box.y + box.height)).toBe(844);
  await expect(nav.getByRole('link', { name: 'Boards' })).toHaveAttribute('aria-current', 'page');

  await nav.getByRole('link', { name: 'Devices' }).click();
  await expect(page).toHaveURL(/\/devices$/);
  // The end of the page isn't under the bar.
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const footer = (await page.locator('.app-footer').boundingBox())!;
  expect(footer.y + footer.height).toBeLessThanOrEqual(box.y + 1);

  const more = nav.getByRole('button', { name: 'More' });
  await more.click();
  await expect(nav.getByRole('link')).toHaveCount(8);
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await openTab(page, 'Pulse');
  await expect(page).toHaveURL(/\/m\/nav-c\/c$/);
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(more).toHaveClass(/active/);
});

test('the account menu has the remote, the settings and the light or dark switch', async ({
  page,
}) => {
  await page.goto('/boards');
  const mode = () => page.evaluate(() => document.documentElement.dataset.theme);
  const before = await mode();
  const menu = await openAccountMenu(page);
  const other = before === 'dark' ? 'light' : 'dark';
  await menu.getByRole('button', { name: `Use ${other} mode` }).click();
  expect(await mode()).toBe(other);
  await menu.getByRole('button', { name: `Use ${before} mode` }).click();
  expect(await mode()).toBe(before);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await openAccountMenu(page);
  await page.locator('h1').click();
  await expect(menu).toHaveCount(0);
  await openAccountMenu(page);
  await menu.getByRole('link', { name: 'Settings' }).click();
  await expect(page).toHaveURL(/\/settings\/general$/);
  await expect(menu).toHaveCount(0);
  await openAccountMenu(page);
  await menu.getByRole('link', { name: 'Remote' }).click();
  await expect(page).toHaveURL(/\/remote$/);
});
