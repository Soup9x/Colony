import { expect, test, type Page } from '@playwright/test';
import { apiOf, AUTH_FILE, ensureModule } from './helpers.js';

/**
 * Phase 4.2: the Essentials module's browser-side widgets and notes edited in place. Weather,
 * RSS and calendar fetch from the internet; their parsing is unit-tested in the module.
 */
test.describe.configure({ mode: 'serial' });

let admin: Page;
// Its own board, so the specs after this one find Home as they expect.
const BOARD = 'essentials-e2e';

const at = (x: number, y: number, w: number, h: number) => ({ lg: { x, y, w, h } });

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext({ storageState: AUTH_FILE })).newPage();
  await admin.goto('/');
  await ensureModule(admin, 'essentials');
  const api = await apiOf(admin);
  const got = await admin.request.get(`/api/v1/boards/${BOARD}`);
  const board = (
    got.ok()
      ? await got.json()
      : await api('POST', '/boards', { name: 'Essentials test', slug: BOARD })
  ) as { id: number; revision: number };
  const origin = new URL(admin.url()).origin;
  await api('PUT', `/boards/${board.id}/content`, {
    revision: board.revision,
    items: [
      {
        id: 'clock',
        kind: 'widget',
        widget: 'essentials.clock',
        options: { zones: 'Asia/Tokyo', labels: 'Tokyo', timeFormat: '24h' },
        layout: at(0, 0, 3, 1),
      },
      {
        id: 'search',
        kind: 'widget',
        widget: 'essentials.search',
        options: { engine: 'duckduckgo' },
        layout: at(3, 0, 6, 1),
      },
      {
        id: 'divider',
        kind: 'widget',
        widget: 'essentials.spacer',
        options: { style: 'label', label: 'Daily' },
        layout: at(0, 1, 12, 1),
      },
      {
        id: 'links',
        kind: 'widget',
        widget: 'essentials.bookmarks',
        title: 'Links',
        options: { links: `Colony health | ${origin}/readyz\nDocs | https://example.com/docs` },
        layout: at(0, 2, 3, 2),
      },
      {
        id: 'note',
        kind: 'widget',
        widget: 'essentials.notes',
        title: 'Notes',
        options: { text: 'Starting **text**' },
        layout: at(3, 2, 4, 3),
      },
      {
        id: 'pic',
        kind: 'widget',
        widget: 'essentials.image',
        options: { src: `${origin}/favicon.svg`, fit: 'contain', alt: 'Colony logo' },
        layout: at(7, 2, 2, 2),
      },
    ],
  });
});

test.afterAll(async () => {
  const api = await apiOf(admin);
  const got = await admin.request.get(`/api/v1/boards/${BOARD}`);
  if (got.ok()) await api('DELETE', `/boards/${((await got.json()) as { id: number }).id}`, {});
  await admin.close();
});

test('clock, spacer, bookmarks and image render on the board', async () => {
  await admin.goto(`/b/${BOARD}`);
  const clock = admin.getByRole('timer');
  await expect(clock).toContainText('Tokyo');
  await expect(clock).toContainText(/\d{1,2}:\d{2}/);
  await expect(admin.getByRole('separator')).toContainText('Daily');
  const link = admin.getByRole('link', { name: 'Colony health' });
  await expect(link).toHaveAttribute('href', /\/readyz$/);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(admin.getByRole('img', { name: 'Colony logo' })).toBeVisible();
});

test('the search bar sends the query to the chosen engine', async () => {
  await admin.route('https://duckduckgo.com/**', (r) =>
    r.fulfill({ status: 200, contentType: 'text/html', body: '<title>results</title>' }),
  );
  await admin.goto(`/b/${BOARD}`);
  const box = admin.getByRole('searchbox', { name: 'Search DuckDuckGo' });
  await box.fill('homelab dashboards');
  await box.press('Enter');
  await expect(admin).toHaveURL('https://duckduckgo.com/?q=homelab%20dashboards');
  await admin.unroute('https://duckduckgo.com/**');
});

test('an admin edits a note in place and it stays', async () => {
  await admin.goto(`/b/${BOARD}`);
  const note = admin.locator('colony-essentials-notes');
  await expect(note.locator('strong')).toHaveText('text');
  await note.hover();
  await note.getByRole('button', { name: 'Edit' }).click();
  const area = note.getByLabel('Note (Markdown)');
  await expect(area).toHaveValue('Starting **text**');
  await area.fill(
    '## Today\n\n- [x] Back up the NAS\n- [ ] Patch [the router](https://example.com)',
  );
  await note.getByRole('button', { name: 'Save' }).click();
  await expect(note.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(note.getByRole('link', { name: 'the router' })).toHaveAttribute(
    'href',
    'https://example.com',
  );

  await admin.reload();
  await expect(note.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(note.getByRole('checkbox')).toHaveCount(2);
  await expect(note.getByRole('checkbox').first()).toBeChecked();
});
