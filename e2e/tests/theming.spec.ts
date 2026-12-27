import { expect, test, type Page } from '@playwright/test';
import { apiOf, buttonOf, ensureHello } from './helpers.js';

/**
 * Phase 3.5 done-when: theme changes apply live to the shell and to module widgets.
 * One page shows a board with the Hello widget; a second page (another tab, same admin)
 * saves a theme in Admin → Appearance. The first page restyles without a reload, inside the
 * widget's shadow DOM too. Then a board override and background, and the narrow-widget
 * edit tools.
 */
test.describe.configure({ mode: 'serial' });

let board: Page;
let admin: Page;
let api: Awaited<ReturnType<typeof apiOf>>;
let slug = '';

/** A token's value as an element sees it (custom properties inherit into shadow DOM). */
const token = (page: Page, selector: string, name: string) =>
  page.evaluate(
    ([sel, n]) => {
      const host = document.querySelector('colony-hello-greeting');
      const el =
        sel === 'widget'
          ? (host?.shadowRoot?.querySelector('colony-stat') ?? host)
          : document.querySelector(sel!);
      return el ? getComputedStyle(el).getPropertyValue(n!).trim() : null;
    },
    [selector, name],
  );

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: '.auth/admin.json' });
  board = await context.newPage();
  admin = await context.newPage();
  await board.goto('/');
  await ensureHello(board);
  api = await apiOf(board);
  // A board of its own with a Greeting widget and a 1-column one (for the tools check).
  const b = await api('POST', '/boards', { name: 'Theme test' });
  slug = b.slug as string;
  await api('PUT', `/boards/${b.id}/content`, {
    revision: b.revision,
    items: [
      {
        id: 'g1',
        kind: 'widget',
        widget: 'hello.greeting',
        layout: { lg: { x: 0, y: 0, w: 2, h: 2 } },
      },
      {
        id: 'g2',
        kind: 'widget',
        widget: 'hello.greeting',
        layout: { lg: { x: 2, y: 0, w: 1, h: 2 } },
      },
    ],
  });
});

test.afterAll(async () => {
  await api('PUT', '/appearance', { dark: 'colony-dark', light: 'colony-light', mode: 'dark' });
});

test('a saved theme restyles open pages live, module widgets included', async () => {
  await board.goto(`/b/${slug}`);
  await expect(board.locator('colony-hello-greeting').first()).toBeVisible();
  const before = await token(board, 'widget', '--colony-color-accent');
  expect(before).not.toBe('#ff00aa');

  await admin.goto('/admin/appearance');
  await buttonOf(admin)(/New theme/).click();
  const modal = admin.locator('colony-modal');
  await modal.getByLabel('Name').fill('E2E Neon');
  await modal.getByLabel('Accent', { exact: true }).fill('#ff00aa');
  // The editing page previews the theme before it's saved.
  await expect.poll(() => token(admin, 'html', '--colony-color-accent')).toBe('#ff00aa');
  await modal.getByRole('button', { name: 'Save' }).click();
  await expect(modal).toHaveCount(0);

  await admin.getByLabel('Theme in dark mode').selectOption({ label: 'E2E Neon' });
  await admin
    .locator('colony-card', { hasText: 'Default mode' })
    .getByRole('button', { name: 'Save' })
    .click();

  // The other page, untouched: shell and widget pick it up over the live socket.
  await expect
    .poll(() => token(board, 'html', '--colony-color-accent'), { timeout: 10_000 })
    .toBe('#ff00aa');
  await expect.poll(() => token(board, 'widget', '--colony-color-accent')).toBe('#ff00aa');
  expect(await token(board, '.topbar', '--colony-color-accent')).toBe('#ff00aa');
});

test('a board overrides the theme and gets a background', async () => {
  await board.goto(`/b/${slug}`);
  await buttonOf(board)(/Edit/).click();
  await board.getByRole('button', { name: 'Board settings' }).click();
  const modal = board.locator('colony-modal');
  await modal.getByRole('tab', { name: 'Appearance' }).click();
  await modal.getByLabel('Accent', { exact: true }).fill('#00aa88');
  // Previewed on the board behind the dialog.
  await expect.poll(() => token(board, 'widget', '--colony-color-accent')).toBe('#00aa88');
  await modal.getByLabel('Type').selectOption('gradient');
  await modal.getByLabel('From', { exact: true }).fill('#102030');
  await modal.getByLabel('To', { exact: true }).fill('#304050');
  await modal.getByRole('button', { name: 'Save' }).click();
  await expect(board.locator('.colony-board-bg')).toHaveCount(1);

  await board.reload();
  await expect.poll(() => token(board, 'widget', '--colony-color-accent')).toBe('#00aa88');
  await expect(board.locator('.colony-board-bg-image')).toHaveAttribute('style', /linear-gradient/);
  // Other pages keep the global theme.
  await board.goto('/admin/appearance');
  await expect.poll(() => token(board, 'html', '--colony-color-accent')).toBe('#ff00aa');
});

test('a built-in theme is one click away in the gallery', async () => {
  await admin.goto('/admin/appearance');
  const nord = admin.locator('[data-theme-tile="nord"]');
  await nord.getByRole('button', { name: 'Use Nord' }).click();
  await expect(nord.getByText('Dark mode')).toBeVisible();
  await expect.poll(() => token(admin, 'html', '--colony-color-bg')).toBe('#2e3440');
  await expect(admin.getByLabel('Theme in dark mode')).toHaveValue('nord');
  // A light theme goes to light mode, and this browser switches to it.
  await admin
    .locator('[data-theme-tile="paper"]')
    .getByRole('button', { name: 'Use Paper' })
    .click();
  await expect.poll(() => token(admin, 'html', '--colony-color-text')).toBe('#3b2f25');
  await expect(admin.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(admin.getByLabel('Theme in light mode')).toHaveValue('paper');
});

test('edit tools stay usable on a one-column widget', async () => {
  await board.goto(`/b/${slug}`);
  await buttonOf(board)(/Edit/).click();
  const narrow = board.locator('.board-cell[data-item="g2"]');
  for (const name of ['Settings', 'Duplicate', 'Remove']) {
    const b = narrow.getByRole('button', { name });
    await expect(b).toBeVisible();
    const box = (await b.boundingBox())!;
    const cell = (await narrow.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(cell.x - 1);
    expect(box.x + box.width).toBeLessThanOrEqual(cell.x + cell.width + 1);
  }
  await buttonOf(board)(/Done/).click();
});
