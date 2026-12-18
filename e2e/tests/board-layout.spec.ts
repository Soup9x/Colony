import { expect, test, type Page } from '@playwright/test';
import { apiOf, buttonOf } from './helpers.js';

/**
 * Responsive layouts: the board shows the layout for its width and switches both ways as the
 * window resizes, without ever saving anything; editing is locked to one chosen layout; and
 * an earlier version can be restored from the board's history.
 */
test.describe.configure({ mode: 'serial' });

const WIDE = { width: 1640, height: 1000 };
const PHONE = { width: 390, height: 844 };

let page: Page;
let api: Awaited<ReturnType<typeof apiOf>>;
let boardId: number;

const section = (id: string, title: string, x: number, y: number, w: number, h: number) => ({
  id,
  parentId: null,
  kind: 'section',
  widget: null,
  title,
  options: {},
  appearance: {},
  collapsed: false,
  layout: { lg: { x, y, w, h } },
});
// Desktop: two side by side, one full width below.
const ITEMS = [
  section('left', 'Left', 0, 0, 6, 2),
  section('right', 'Right', 6, 0, 6, 2),
  section('bottom', 'Bottom', 0, 2, 12, 2),
];

const grid = () => page.locator('.board-grid');
const breakpoint = (bp: string) => expect(grid()).toHaveAttribute('data-breakpoint', bp);

/** Where each item sits, relative to the grid (rounded px). */
async function positions() {
  return page.evaluate(() => {
    const out: Record<string, [number, number, number, number]> = {};
    const top = document.querySelector('.top-grid');
    if (!top) return out; // not rendered yet (reloading)
    const g = top.getBoundingClientRect();
    for (const cell of document.querySelectorAll<HTMLElement>('.top-grid > .board-cell')) {
      const r = cell.getBoundingClientRect();
      out[cell.dataset.item!] = [r.left - g.left, r.top - g.top, r.width, r.height].map(
        Math.round,
      ) as [number, number, number, number];
    }
    return out;
  });
}

/** Positions once the grid has stopped animating items into place. */
async function settled() {
  let last = '';
  for (;;) {
    const now = JSON.stringify(await positions());
    if (now === last) return JSON.parse(now) as Awaited<ReturnType<typeof positions>>;
    last = now;
    await page.waitForTimeout(250);
  }
}

async function board() {
  return (await api('GET', `/boards/${boardId}`)) as { revision: number };
}
async function revisionCount() {
  return ((await api('GET', `/boards/${boardId}/revisions`)).items as unknown[]).length;
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: WIDE });
  await page.goto('/');
  api = await apiOf(page);
  const created = await api('POST', '/boards', { name: 'Layouts', slug: `layouts-${Date.now()}` });
  boardId = created.id as number;
  await api('PUT', `/boards/${boardId}/content`, {
    revision: created.revision,
    items: ITEMS,
  });
  await page.goto(`/b/${created.slug as string}`);
  await breakpoint('lg');
  await expect(page.locator('.board-section')).toHaveCount(3);
});

test.afterAll(async () => {
  await api('DELETE', `/boards/${boardId}`, {});
  await page.close();
});

test('resizing to phone width and back, then reloading, keeps the desktop layout and saves nothing', async () => {
  const before = await settled();
  const { revision } = await board();
  const revisions = await revisionCount();
  // Desktop: left and right side by side.
  expect(before.left![1]).toBe(before.right![1]);
  expect(before.right![0]).toBeGreaterThan(before.left![0]);

  await page.setViewportSize(PHONE);
  await breakpoint('sm');
  // One column (polled: the grid animates items into place).
  await expect
    .poll(async () => new Set(Object.values(await positions()).map((p) => p[0])).size)
    .toBe(1);

  await page.setViewportSize(WIDE);
  await breakpoint('lg');
  await expect.poll(positions).toEqual(before);

  await page.reload();
  await breakpoint('lg');
  await expect.poll(positions).toEqual(before);

  expect((await board()).revision).toBe(revision);
  expect(await revisionCount()).toBe(revisions);
});

test('while editing, the layout being edited stays locked when the window resizes', async () => {
  const button = buttonOf(page);
  await button(/Edit/).click();
  const bar = page.locator('.board-layout-bar');
  await expect(bar).toHaveAttribute('data-editing-layout', 'lg');
  await expect(bar.getByRole('button', { name: 'Desktop' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Narrower than desktop: still the desktop layout, and the bar says so.
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.waitForTimeout(400); // past the resize debounce
  await expect(bar).toHaveAttribute('data-editing-layout', 'lg');
  await breakpoint('lg');
  await expect(bar).toContainText('This window would show the Tablet layout.');

  // Tablet chosen explicitly: it's generated from desktop until changed, so nothing to copy.
  await bar.getByRole('button', { name: 'Tablet' }).click();
  await breakpoint('md');
  await expect(bar).toContainText('Made from the desktop layout');
  await expect(button('Use this layout for desktop')).toHaveCount(0);

  const { revision } = await board();
  await button(/Done/).click();
  expect((await board()).revision).toBe(revision);
  await page.setViewportSize(WIDE);
  await breakpoint('lg');
});

test('an earlier version can be restored from the history', async () => {
  const original = await settled();
  const current = (await api('GET', `/boards/${boardId}`)) as { revision: number };
  // Another change: the bottom section moves to the top.
  await api('PUT', `/boards/${boardId}/content`, {
    revision: current.revision,
    items: [
      section('left', 'Left', 0, 2, 6, 2),
      section('right', 'Right', 6, 2, 6, 2),
      section('bottom', 'Bottom', 0, 0, 12, 2),
    ],
  });
  await page.reload();
  await expect.poll(async () => (await positions()).bottom?.[1]).toBe(0);

  const button = buttonOf(page);
  await button(/Edit/).click();
  await button('History').click();
  const dialog = page.locator('colony-modal');
  const row = dialog.locator(`li[data-revision="${current.revision}"]`);
  await row.getByRole('button', { name: 'Restore' }).click();
  await row.getByRole('button', { name: `Restore version ${current.revision}` }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(positions).toEqual(original);
  await button(/Done/).click();

  await page.reload();
  await breakpoint('lg');
  await expect.poll(positions).toEqual(original);
});
