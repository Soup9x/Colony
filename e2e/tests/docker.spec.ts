import { expect, test, type Locator, type Page } from '@playwright/test';
import { AUTH_FILE, buttonOf } from './helpers.js';

/**
 * Phase 7: the Docker module with two real agents (e2e/docker-hosts.sh starts them on the
 * test machine's Docker: e2e-dock-a allows actions, e2e-dock-b is read-only). Containers from
 * both hosts are visible, and one is restarted, stopped and started from the page, after a
 * confirmation each time. docker-hosts.sh then checks with Docker that it really restarted.
 */
test.describe.configure({ mode: 'serial' });
test.skip(!process.env.COLONY_E2E_DOCKER, 'needs e2e/docker-hosts.sh (run by e2e/first-run.sh)');

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ storageState: AUTH_FILE })).newPage();
});
test.afterAll(async () => page?.close());

const host = (name: string) =>
  page.locator('colony-card').filter({ has: page.getByText(name, { exact: true }) });
const row = (card: Locator, name: string) =>
  card.locator('tr').filter({ has: page.getByText(name, { exact: true }) });

async function confirmed(card: Locator, action: 'Restart' | 'Stop' | 'Start', what: string) {
  await row(card, 'colony-e2e-web')
    .getByRole('button', { name: `${action} colony-e2e-web` })
    .click();
  const dialog = page.locator('colony-modal', { hasText: 'Are you sure?' });
  await expect(dialog).toContainText(`Run "${what} container" on colony-e2e-web on e2e-dock-a?`);
  await buttonOf(page)('Run it').click();
}

test('containers from two agent hosts, grouped by host', async () => {
  await page.goto('/');
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Containers' })
    .click();
  await expect(page).toHaveURL(/\/m\/docker\/containers$/);
  await page.getByLabel('Filter containers').fill('colony-e2e');

  for (const name of ['e2e-dock-a', 'e2e-dock-b']) {
    const card = host(name);
    await expect(card).toContainText('online');
    await expect(row(card, 'colony-e2e-web')).toContainText('busybox:1');
    await expect(row(card, 'colony-e2e-web')).toContainText(/up \d/);
    await expect(row(card, 'colony-e2e-done')).toContainText('Exited (0)');
  }
  // Read-only host: no buttons.
  await expect(host('e2e-dock-b')).toContainText('read-only');
  await expect(
    host('e2e-dock-b').getByRole('button', { name: /^(Start|Stop|Restart) / }),
  ).toHaveCount(0);
  await expect(
    row(host('e2e-dock-a'), 'colony-e2e-done').getByRole('button', {
      name: 'Start colony-e2e-done',
    }),
  ).toBeVisible();
});

test('a host folds, stays folded after a reload, and a filter opens it', async () => {
  const filter = page.getByLabel('Filter containers');
  const web = row(host('e2e-dock-b'), 'colony-e2e-web');
  await filter.fill('');
  const toggle = page.getByRole('button', { name: 'e2e-dock-b', exact: true });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(web).toHaveCount(0);
  await expect(row(host('e2e-dock-a'), 'colony-e2e-web')).toBeVisible();
  await page.reload();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await filter.fill('colony-e2e');
  await expect(web).toBeVisible();
  await filter.fill('');
  await toggle.click();
  await expect(web).toBeVisible();
  await filter.fill('colony-e2e');
});

test('restart, stop and start a container, each after confirming', async () => {
  const a = host('e2e-dock-a');
  const status = page.getByRole('status');

  await confirmed(a, 'Restart', 'Restart');
  await expect(status).toHaveText('Restarted colony-e2e-web on e2e-dock-a.', { timeout: 30_000 });

  await confirmed(a, 'Stop', 'Stop');
  await expect(status).toHaveText('Stopped colony-e2e-web on e2e-dock-a.', { timeout: 30_000 });
  await expect(row(a, 'colony-e2e-web')).toContainText('Exited');
  // The read-only host sees it stop too, on its next report.
  await expect(row(host('e2e-dock-b'), 'colony-e2e-web')).toContainText('Exited', {
    timeout: 30_000,
  });

  await confirmed(a, 'Start', 'Start');
  await expect(status).toHaveText('Started colony-e2e-web on e2e-dock-a.', { timeout: 30_000 });
  await expect(row(a, 'colony-e2e-web')).toContainText(/up \d/, { timeout: 30_000 });
});

test('a container is found with Ctrl+K, and the device page lists its host', async () => {
  await page.goto('/');
  // The shortcut listens once the app shell is up.
  await expect(page.getByRole('button', { name: 'Search (Ctrl+K)' })).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox').fill('colony-e2e-web');
  await expect(page.getByRole('option', { name: /colony-e2e-web.*e2e-dock-a/ })).toBeVisible();

  await page.keyboard.press('Escape');

  await page.goto('/devices');
  await page.locator('tr[data-device="e2e-dock-a"]').getByRole('link').first().click();
  await expect(page.getByRole('heading', { name: 'e2e-dock-a', level: 1 })).toBeVisible();
  const section = page.locator('colony-docker-device');
  await expect(section).toContainText('colony-e2e-web');
  // An admin gets the actions here too, on a host that allows them.
  await expect(section.getByRole('button', { name: 'Restart colony-e2e-web' })).toBeVisible();
  // Its name opens the details, from the agent's own reading.
  await section.getByRole('button', { name: 'colony-e2e-web', exact: true }).click();
  const details = section.locator('colony-modal');
  await expect(details).toContainText('busybox:1');
  await expect(details).toContainText('on e2e-dock-a');
  await details.getByRole('button', { name: 'Close' }).click();
  await expect(details).toHaveCount(0);

  await page.goto('/devices');
  await page.locator('tr[data-device="e2e-dock-b"]').getByRole('link').first().click();
  await expect(page.getByRole('heading', { name: 'e2e-dock-b', level: 1 })).toBeVisible();
  await expect(page.locator('colony-docker-device')).toContainText('colony-e2e-web');
  await expect(
    page.locator('colony-docker-device').getByRole('button', { name: /^(Start|Stop|Restart) / }),
  ).toHaveCount(0);
});
