import { deflateSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { apiOf, buttonOf, ensureHello } from './helpers.js';

/**
 * Phase 3.6: icons from the library (fetched once from the CDN, then served from Colony's
 * cache; the offline path is unit-tested in core/src/icons), uploads, and their use on
 * items and board tabs.
 */
test.describe.configure({ mode: 'serial' });

let page: Page;
let slug = '';

/** A tiny valid PNG (solid color), so the upload path needs no fixture file. */
function png(rgb: [number, number, number]): Buffer {
  const crc = (buf: Buffer) => {
    let c = ~0;
    for (const b of buf) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(16, 0);
  ihdr.writeUInt32BE(16, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array(16).fill(rgb).flat())]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(Array(16).fill(row)))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const loaded = (img: ReturnType<Page['locator']>) =>
  img.evaluate(
    (el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0,
  );

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ storageState: '.auth/admin.json' })).newPage();
  await page.goto('/');
  await ensureHello(page);
  const api = await apiOf(page);
  const b = await api('POST', '/boards', { name: 'Icons' });
  slug = b.slug as string;
  await api('PUT', `/boards/${b.id}/content`, {
    revision: b.revision,
    items: [
      {
        id: 'w1',
        kind: 'widget',
        widget: 'hello.greeting',
        layout: { lg: { x: 0, y: 0, w: 3, h: 2 } },
      },
    ],
  });
});

test('a widget gets an icon from the library', async () => {
  await page.goto(`/b/${slug}`);
  await buttonOf(page)(/Edit/).click();
  const cell = page.locator('.board-cell[data-item="w1"]');
  await cell.getByRole('button', { name: 'Settings' }).click();
  const settings = page.locator('colony-modal').first();
  await settings.getByRole('button', { name: 'Choose icon' }).click();
  const picker = page.locator('colony-modal').last();
  await picker.getByLabel('Search icons').fill('plex');
  await picker.getByRole('button', { name: 'Use plex (Dashboard Icons)' }).click();
  await expect(page.locator('colony-modal')).toHaveCount(1);
  await expect(settings.locator('.icon-preview img')).toHaveAttribute('src', '/icons/di/plex.svg');
  await settings.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.save-status')).toHaveText('Saved');
  await buttonOf(page)(/Done/).click();

  await page.reload();
  const img = page.locator('.board-cell[data-item="w1"] .item-head img');
  await expect(img).toHaveAttribute('src', '/icons/di/plex.svg');
  await expect.poll(() => loaded(img)).toBe(true);
  // Served by Colony from its cache, safe to open directly.
  const res = await page.request.get('/icons/di/plex.svg');
  expect(res.headers()['content-security-policy']).toContain('sandbox');
  expect(res.headers()['cache-control']).toContain('immutable');
});

test('a board gets an uploaded icon, shown in the tabs', async () => {
  await page.goto(`/b/${slug}`);
  await buttonOf(page)(/Edit/).click();
  await page.getByRole('button', { name: 'Board settings' }).click();
  // The board's icon (the tab icon field below it has the same button).
  await page.locator('colony-modal').getByRole('button', { name: 'Choose icon' }).first().click();
  const picker = page.locator('colony-modal').last();
  await picker.getByRole('tab', { name: 'Upload' }).click();
  await picker.getByLabel('Upload image').setInputFiles({
    name: 'icon.png',
    mimeType: 'image/png',
    buffer: png([255, 120, 0]),
  });
  await expect(page.locator('colony-modal')).toHaveCount(1);
  await page.reload();
  const tab = page.locator('.board-tab', { hasText: 'Icons' }).locator('img');
  await expect(tab).toHaveAttribute('src', /^\/uploads\/[0-9a-f]{64}\.png$/);
  await expect.poll(() => loaded(tab)).toBe(true);
});
