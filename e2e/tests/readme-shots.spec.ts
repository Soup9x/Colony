import { expect, test, type Page } from '@playwright/test';
import { apiOf, AUTH_FILE, ensureModule } from './helpers.js';

/**
 * Screenshots for README.md (docs/images). Not a test: skipped unless COLONY_README_SHOTS
 * names the folder to write to. Run it on a fresh throwaway instance right after the
 * first-run project (it installs the modules it shows), e.g.
 *   COLONY_README_SHOTS=/repo/docs/images ./dev e2e --project desktop --no-deps tests/readme-shots.spec.ts
 * Everything shown is made up here: no real hosts or names.
 */
const OUT = process.env.COLONY_README_SHOTS;
test.skip(!OUT, 'Only when COLONY_README_SHOTS is set');
test.describe.configure({ mode: 'serial' });

let page: Page;
const shot = (name: string, fullPage = false) =>
  page.screenshot({ path: `${OUT}/${name}.png`, fullPage, animations: 'disabled' });

const tile = (id: string, name: string, icon: string, x: number, y: number) => ({
  id,
  kind: 'widget',
  widget: 'apps.tile',
  options: { name, url: `https://${id}.home.example`, icon, status: false, open: 'tab' },
  layout: { lg: { x, y, w: 2, h: 1 } },
});

test.beforeAll(async ({ browser }) => {
  page = await (
    await browser.newContext({ storageState: AUTH_FILE, viewport: { width: 1440, height: 900 } })
  ).newPage();
  await page.goto('/');
  await ensureModule(page, 'essentials');
  await ensureModule(page, 'apps');
  const api = await apiOf(page);
  const have = (await api('GET', '/devices')) as { items: { name: string }[] };

  for (const [name, typeId, tags, address] of [
    ['pve-01', 'core.server', ['rack', 'proxmox'], '10.0.10.11'],
    ['pve-02', 'core.server', ['rack', 'proxmox'], '10.0.10.12'],
    ['nas', 'core.nas', ['rack', 'storage'], '10.0.10.20'],
    ['edge-router', 'core.router', ['network'], '10.0.0.1'],
    ['ap-attic', 'core.access-point', ['network'], '10.0.0.30'],
  ] as const)
    if (!have.items.some((d) => d.name === name))
      await api('POST', '/devices', { name, typeId, tags, address });

  const rules = (await api('GET', '/alert-rules')) as { items: { name: string }[] };
  for (const rule of [
    {
      name: 'Host CPU busy',
      kind: 'metric',
      condition: { key: 'agent.cpu_percent', op: 'above', threshold: 90, forMin: 10 },
      scope: { kind: 'tag', tag: 'rack' },
    },
    {
      name: 'Anything down',
      kind: 'status',
      condition: { state: 'down', forMin: 2 },
      severity: 'critical',
    },
    {
      name: 'A webhook called',
      kind: 'event',
      condition: { type: 'webhook.received' },
      severity: 'info',
    },
  ])
    if (!rules.items.some((r) => r.name === rule.name)) await api('POST', '/alert-rules', rule);

  // The default board, so the tabs show only it.
  const doc = (await api('GET', '/boards/default')) as { id: number; revision: number };
  const board = { id: doc.id };
  await api('PUT', `/boards/${board.id}/content`, {
    revision: doc.revision,
    items: [
      {
        id: 'clock',
        kind: 'widget',
        widget: 'essentials.clock',
        options: {
          zones: 'Europe/London, America/New_York, Asia/Tokyo',
          labels: 'London, New York, Tokyo',
        },
        layout: { lg: { x: 0, y: 0, w: 4, h: 1 } },
      },
      {
        id: 'search',
        kind: 'widget',
        widget: 'essentials.search',
        options: {},
        layout: { lg: { x: 4, y: 0, w: 8, h: 1 } },
      },
      tile('jellyfin', 'Jellyfin', 'di:jellyfin.svg', 0, 1),
      tile('immich', 'Immich', 'di:immich.svg', 2, 1),
      tile('homeassistant', 'Home Assistant', 'di:home-assistant.svg', 4, 1),
      tile('grafana', 'Grafana', 'di:grafana.svg', 6, 1),
      tile('proxmox', 'Proxmox', 'di:proxmox.svg', 8, 1),
      tile('truenas', 'TrueNAS', 'di:truenas.svg', 10, 1),
      tile('pihole', 'Pi-hole', 'di:pi-hole.svg', 0, 2),
      tile('gitea', 'Gitea', 'di:gitea.svg', 2, 2),
      tile('vaultwarden', 'Vaultwarden', 'di:vaultwarden.svg', 4, 2),
      tile('nextcloud', 'Nextcloud', 'di:nextcloud.svg', 6, 2),
      tile('portainer', 'Portainer', 'di:portainer.svg', 8, 2),
      tile('unifi', 'UniFi', 'di:unifi.svg', 10, 2),
      {
        id: 'notes',
        kind: 'widget',
        widget: 'essentials.notes',
        title: 'Notes',
        options: {
          text: '### This week\n- Swap the NAS fan (Saturday)\n- Move backups to the new share\n- Update the Proxmox hosts',
        },
        layout: { lg: { x: 0, y: 3, w: 6, h: 3 } },
      },
      {
        id: 'bookmarks',
        kind: 'widget',
        widget: 'essentials.bookmarks',
        title: 'Docs',
        options: {
          links:
            'Proxmox docs | https://pve.proxmox.com/pve-docs/ | di:proxmox.svg\nTrueNAS docs | https://www.truenas.com/docs/ | di:truenas.svg\nHome Assistant docs | https://www.home-assistant.io/docs/ | di:home-assistant.svg',
        },
        layout: { lg: { x: 6, y: 3, w: 6, h: 3 } },
      },
    ],
  });
});

test('screenshots', async () => {
  await page.goto('/');
  await expect(page.locator('.board')).toBeVisible();
  await page.waitForTimeout(2500); // icons and live data
  await shot('board');

  await page.getByRole('button', { name: /Edit/ }).first().click();
  await page.waitForTimeout(500);
  await shot('board-edit');
  await page.getByRole('button', { name: /Done/ }).first().click();

  for (const [path, name] of [
    ['/devices', 'devices'],
    ['/admin/modules', 'modules'],
    ['/admin/alerts', 'alerts'],
    ['/admin/system', 'system'],
  ] as const) {
    await page.goto(path);
    await page.waitForTimeout(1500);
    await shot(name);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.waitForTimeout(2000);
  await shot('mobile');
});
