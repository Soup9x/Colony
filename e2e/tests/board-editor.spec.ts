import { expect, test, type Page } from '@playwright/test';
import { apiOf, buttonOf, openTab } from './helpers.js';

/**
 * The board editor (Phase 3.2): add and rename a section, resize it, undo, and the result
 * survives a reload. Then copy it to a new board. Runs signed in as the first-run admin.
 */
test.describe.configure({ mode: 'serial' });

let page: Page;
let button: ReturnType<typeof buttonOf>;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  button = buttonOf(page);
});

const sections = () => page.locator('.board-section');
const saved = () => expect(page.locator('.save-status')).toHaveText('Saved');

test('edit, resize, undo, and the result persists after a reload', async () => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
  await button(/Edit/).click();

  await button(/Add/).click();
  await page.locator('colony-modal').getByRole('button', { name: 'Add a section' }).click();
  await expect(sections()).toHaveCount(1);
  const title = page.getByLabel('Section title');
  await title.fill('Media');
  await title.press('Enter');

  await button(/Add/).click();
  await page.locator('colony-modal').getByRole('button', { name: 'Add a section' }).click();
  await expect(sections()).toHaveCount(2);

  // Resize the first section to about half width with its corner handle.
  const cell = page.locator('.top-grid > .board-cell').first();
  const full = (await cell.boundingBox())!;
  const handle = (await cell.locator('.react-resizable-handle').boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(full.x + full.width / 2, handle.y + handle.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await cell.boundingBox())!.width).toBeLessThan(full.width * 0.7);

  // Undo the resize with the button, the second section with the keyboard.
  await button('Undo').click();
  await expect.poll(async () => (await cell.boundingBox())!.width).toBeCloseTo(full.width, -1);
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+z');
  await expect(sections()).toHaveCount(1);
  await saved();
  await button(/Done/).click();

  await page.reload();
  await expect(sections()).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Media' })).toBeVisible();
  // Still full width (compared with the grid: the scrollbar differs between modes).
  const after = (await page.locator('.top-grid > .board-cell').first().boundingBox())!;
  const grid = (await page.locator('.top-grid').boundingBox())!;
  expect(after.width).toBeGreaterThan(grid.width * 0.95);
});

test('a section collapses and stays collapsed', async () => {
  const heading = page.getByRole('button', { name: 'Media', expanded: true });
  await heading.click();
  await expect(page.locator('.board-section.is-collapsed')).toHaveCount(1);
  await page.reload();
  await expect(page.locator('.board-section.is-collapsed')).toHaveCount(1);
  await page.getByRole('button', { name: 'Media', expanded: false }).click();
  await expect(heading).toBeVisible();
});

test('widgets are grouped into a section together, and ungrouped again', async () => {
  const api = await apiOf(page);
  const note = (id: string, x: number, y: number, w: number) => ({
    id,
    kind: 'widget',
    widget: 'essentials.notes',
    title: id,
    options: { text: id },
    layout: { lg: { x, y, w, h: 2 } },
  });
  const board = (await api('POST', '/boards', { name: 'Groups' })) as {
    id: number;
    slug: string;
    revision: number;
  };
  await api('PUT', `/boards/${board.id}/content`, {
    revision: board.revision,
    items: [note('Films', 0, 0, 4), note('Shows', 4, 0, 4), note('Router', 0, 2, 12)],
  });
  await page.goto(`/b/${board.slug}`);
  const cell = (id: string) => page.locator(`.board-cell[data-item="${id}"]`);
  // Notes have an Edit button of their own.
  const edit = page.locator('.board-header').getByRole('button', { name: 'Edit' });
  const before = (await cell('Router').boundingBox())!;

  await edit.click();
  await button('Group').click();
  await page.getByRole('button', { name: 'Films' }).click();
  await page.getByRole('button', { name: 'Shows' }).click();
  await expect(page.getByText('2 widgets chosen')).toBeVisible();
  await button('Put in a section').click();
  // The new section's title is ready to be typed over.
  await expect(page.getByLabel('Section title')).toBeFocused();
  await page.keyboard.type('Media');
  await page.keyboard.press('Enter');
  await saved();
  await button(/Done/).click();

  await page.reload();
  await expect(sections().locator('.board-cell')).toHaveCount(2);
  // The section is tall enough for both, and what was below moved down for its heading.
  const body = page.locator('.section-body');
  expect(await body.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
  expect((await cell('Router').boundingBox())!.y).toBeGreaterThan(before.y);

  // On a phone it grows, as the widgets are above each other there.
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('[data-breakpoint="sm"]')).toBeVisible();
  await expect
    .poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeLessThanOrEqual(0);
  await page.setViewportSize(desktop);
  await expect(page.locator('[data-breakpoint="lg"]')).toBeVisible();

  // Dragging a widget in makes the section taller, on a board as narrow as a tablet too.
  await page.setViewportSize({ width: 1070, height: 1300 });
  await expect(page.locator('[data-breakpoint="md"]')).toBeVisible();
  await edit.click();
  const handle = (await cell('Router').locator('.item-handle').boundingBox())!;
  const films = (await cell('Films').boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(films.x + 60, films.y + films.height - 30, { steps: 20 });
  await page.mouse.up();
  await expect(body.locator('.board-cell')).toHaveCount(3);
  await expect
    .poll(() => body.evaluate((el) => el.scrollHeight - el.clientHeight))
    .toBeLessThanOrEqual(0);
  await saved();
  await page.locator('.board-header').getByRole('button', { name: 'Undo' }).click();
  await expect(body.locator('.board-cell')).toHaveCount(2);
  await saved();
  await button(/Done/).click();
  await page.setViewportSize(desktop);
  await expect(page.locator('[data-breakpoint="lg"]')).toBeVisible();

  // Folded, it says what's inside.
  await page.getByRole('button', { name: 'Media' }).click();
  await expect(page.locator('.section-summary')).toHaveText('Films, Shows');
  await page.getByRole('button', { name: 'Media' }).click();

  await edit.click();
  await page.getByRole('button', { name: /^Ungroup/ }).click();
  await expect(sections()).toHaveCount(0);
  await expect(page.locator('.top-grid > .board-cell')).toHaveCount(3);
  await saved();
  await button(/Done/).click();
  await api('DELETE', `/boards/${board.id}`);
  await page.goto('/');
});

test('items can be copied to another board', async () => {
  await button(/Edit/).click();
  await page.getByRole('button', { name: 'New board' }).click();
  await page.getByLabel('Name').fill('Lab');
  await button('Create').click();
  await expect(page).toHaveURL(/\/b\/lab$/);
  await expect(page.getByRole('heading', { name: 'Lab' })).toBeVisible();

  await page.getByRole('link', { name: 'Home' }).click();
  await button(/Edit/).click();
  await page.getByRole('button', { name: 'Copy to another board' }).click();
  await page.locator('colony-modal').getByRole('button', { name: 'Lab' }).click();
  await expect(page.getByText('Copied to Lab.')).toBeVisible();
  await page.locator('colony-modal [slot=footer]').getByRole('button', { name: 'Close' }).click();
  await button(/Done/).click();

  await page.getByRole('link', { name: 'Lab' }).click();
  await expect(page.getByRole('heading', { name: 'Media' })).toBeVisible();
});

test('the Boards page shows every board in miniature', async () => {
  await openTab(page, 'Boards');
  await expect(page.getByRole('heading', { name: 'Your boards' })).toBeVisible();
  const lab = page.locator('.board-card[data-board="lab"]');
  await expect(lab.locator('.board-preview-tile').first()).toBeVisible();
  await lab.getByRole('button', { name: 'More for Lab' }).click();
  await expect(lab.getByRole('menuitem', { name: 'Make default' })).toBeVisible();
  await page.keyboard.press('Escape');
  await lab.getByRole('link', { name: 'Open Lab' }).click();
  await expect(page).toHaveURL(/\/b\/lab$/);
});
