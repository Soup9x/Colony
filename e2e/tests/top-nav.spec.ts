import { expect, test } from '@playwright/test';
import { openTab } from './helpers.js';

const modulePage = (id: string, title: string) => ({
  key: `nav-${id}`,
  moduleId: `nav-${id}`,
  id,
  title,
  element: `colony-nav-${id}`,
  script: '/none.js',
  nav: true,
});

/** Every tab of the top bar can be reached, however narrow the window is. */
test('tabs that do not fit are under More', async ({ page }) => {
  // Always the same tabs, whichever modules the other specs installed.
  const items = [
    modulePage('a', 'Containers'),
    modulePage('b', 'Calendar'),
    modulePage('c', 'Pulse'),
  ];
  await page.route('**/api/v1/pages', (r) => r.fulfill({ json: { items } }));
  await page.setViewportSize({ width: 1920, height: 800 });
  await page.goto('/boards');
  const nav = page.getByRole('navigation', { name: 'Main' });
  const tabs = nav.getByRole('link');
  const more = nav.getByRole('button', { name: 'More' });
  await expect(tabs).toHaveCount(8);
  await expect(more).toBeHidden();

  for (const width of [1067, 800, 641, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(async () => {
      if ((await more.getAttribute('aria-expanded')) === 'false') await more.click();
      await expect(tabs).toHaveCount(8, { timeout: 500 });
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
