import { expect, test, type Page } from '@playwright/test';
import { apiOf, AUTH_FILE, buttonOf, ensureHello } from './helpers.js';

/**
 * Phase 5: agents. The admin gets an install command from the UI; this test then plays the
 * agent itself (enroll with the command's one-time code, connect, report a heartbeat), since
 * the browser test can't install a service. The real agent is covered by Go tests and the
 * agent's own tests against a fake Colony.
 */
test.describe.configure({ mode: 'serial' });

let admin: Page;
let agentId = '';
let credential = '';
let deviceId = 0;
const HOST = 'e2e-host';

test.beforeAll(async ({ browser }) => {
  admin = await (await browser.newContext({ storageState: AUTH_FILE })).newPage();
  await admin.goto('/');
  // Hello adds a section to device pages.
  await ensureHello(admin);
});

test.afterAll(async () => {
  const api = await apiOf(admin);
  if (agentId) await api('DELETE', `/agents/${agentId}`).catch(() => {});
  if (deviceId) await api('DELETE', `/devices/${deviceId}`).catch(() => {});
  await admin.close();
});

/** A scripted agent on the WebSocket (Node's client takes headers). */
async function connectAgent(base: string) {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/agent/connect`, {
    headers: { authorization: `Bearer ${agentId}.${credential}` },
  } as unknown as string[]);
  const first = new Promise<Record<string, unknown>>((resolve, reject) => {
    ws.addEventListener('message', (e) => resolve(JSON.parse(String(e.data))), { once: true });
    ws.addEventListener('error', () => reject(new Error('agent socket failed')));
  });
  first.catch(() => {});
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve());
    ws.addEventListener('error', () => reject(new Error('agent socket refused')));
  });
  ws.send(
    JSON.stringify({
      type: 'hello',
      protocol: 1,
      version: '0.0.0-e2e',
      os: 'linux',
      arch: 'amd64',
      hostname: HOST,
      platform: 'linux-systemd',
      container: false,
      allowActions: false,
      canUpdate: false,
      collectors: [{ name: 'heartbeat', version: 1 }],
    }),
  );
  expect(await first).toMatchObject({ type: 'config', collectors: { heartbeat: {} } });
  ws.send(
    JSON.stringify({
      type: 'sample',
      collector: 'heartbeat',
      at: new Date().toISOString(),
      data: { hostname: HOST, osName: 'Debian GNU/Linux 13 (trixie)', uptimeSec: 7200 },
    }),
  );
  return ws;
}

test('the install command enrolls an agent, which shows up live with its device', async () => {
  const button = buttonOf(admin);
  await admin.goto('/admin/agents');
  await expect(admin.getByRole('heading', { name: 'Agents', level: 2 })).toBeVisible();
  await button('Add an agent').click();
  await button('Show the install command').click();

  const command = admin.getByLabel('Install command');
  await expect(command).toContainText('/agent/install.sh');
  const text = (await command.textContent()) ?? '';
  const token = /--token '(cet_[A-Za-z0-9_-]+)'/.exec(text)?.[1];
  expect(token, text).toBeTruthy();
  // Plain HTTP: the command pins Colony's own certificate on the same port.
  if (admin.url().startsWith('http:')) {
    expect(text).toMatch(/--fingerprint [0-9a-f]{64}/);
    expect(text).toContain('--pinnedpubkey');
  }
  await admin.getByRole('tab', { name: 'Windows' }).click();
  await expect(command).toContainText('Install-ColonyAgent');
  await admin.getByRole('tab', { name: 'Docker' }).click();
  await expect(command).toContainText('docker run -d --name colony-agent');

  // What the agent does with that command.
  const res = await admin.request.post('/agent/enroll', {
    data: { token, hostname: HOST, os: 'linux', arch: 'amd64', version: '0.0.0-e2e' },
  });
  expect(res.ok(), await res.text()).toBe(true);
  ({ agentId, credential } = (await res.json()) as { agentId: string; credential: string });
  const ws = await connectAgent(new URL(admin.url()).origin);

  // The dialog notices without a reload (live), and links to the new device.
  const done = admin.getByRole('status').filter({ hasText: `${HOST} is connected.` });
  await expect(done).toBeVisible();
  await done.getByRole('link', { name: 'Open its device page' }).click();
  await expect(admin).toHaveURL(/\/devices\/\d+$/);
  deviceId = Number(/\/devices\/(\d+)$/.exec(admin.url())![1]);

  await expect(admin.getByRole('heading', { name: HOST, level: 1 })).toBeVisible();
  const card = admin.locator('colony-card').filter({ hasText: 'Host uptime' });
  await expect(card).toContainText('Debian GNU/Linux 13 (trixie)');
  await expect(card).toContainText('2h');
  await expect(card).toContainText('Read-only');
  await expect(card.getByLabel('Online', { exact: true })).toBeVisible();
  // Hello's device section and the timeline.
  await expect(admin.getByText(`Hello, ${HOST}!`)).toBeVisible();
  // …with data from Hello's backend (its device section provider).
  await expect(admin.getByText(/Greeted \d+ times in total\./)).toBeVisible();
  await expect(admin.locator('.timeline')).toContainText('The agent was installed');

  // Going offline shows up live too.
  ws.close();
  await expect(card.getByLabel('Offline', { exact: true })).toBeVisible();
});

test('devices are listed and found with Ctrl+K', async () => {
  await admin.goto('/');
  await admin
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Devices' })
    .click();
  await expect(admin.getByRole('heading', { name: 'Devices', level: 1 })).toBeVisible();
  const row = admin.locator(`tr[data-device="${HOST}"]`);
  await expect(row).toContainText('Server');
  await expect(row.getByLabel('Offline', { exact: true })).toBeVisible();

  await admin.keyboard.press('Control+k');
  await admin.getByRole('combobox').fill(HOST);
  await admin.getByRole('option', { name: new RegExp(HOST) }).click();
  await expect(admin).toHaveURL(new RegExp(`/devices/${deviceId}$`));
});

test('revoking an agent stops its credential', async () => {
  const button = buttonOf(admin);
  await admin.goto('/admin/agents');
  const row = admin.locator(`tr[data-agent="${HOST}"]`);
  await row.getByRole('button', { name: 'Revoke' }).click();
  await button('Revoke').last().click();
  await expect(row.getByLabel('Revoked', { exact: true })).toBeVisible();
  await expect(connectAgent(new URL(admin.url()).origin)).rejects.toThrow();
});
