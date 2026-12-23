import { expect, test, type Page } from '@playwright/test';
import { apiOf, AUTH_FILE, ensureModule } from './helpers.js';

/**
 * Screenshots for README.md (docs/images). Not a test: skipped unless COLONY_README_SHOTS
 * names the folder to write to. Run it on a fresh throwaway instance right after the
 * first-run project (it installs the modules it shows), e.g.
 *   COLONY_README_SHOTS=/repo/docs/images ./dev e2e --project desktop --no-deps tests/readme-shots.spec.ts
 * Everything shown is made up here, the hosts too (stand-in agents): no real hosts or names.
 */
const OUT = process.env.COLONY_README_SHOTS;
test.skip(!OUT, 'Only when COLONY_README_SHOTS is set');
test.describe.configure({ mode: 'serial' });

let page: Page;
const agents: StandIn[] = [];
const shot = (name: string, fullPage = false) =>
  page.screenshot({ path: `${OUT}/${name}.png`, fullPage, animations: 'disabled' });

const tile = (id: string, name: string, icon: string, x: number, y: number) => ({
  id,
  kind: 'widget',
  widget: 'apps.tile',
  options: { name, url: `https://${id}.home.example`, icon, status: false, open: 'tab' },
  layout: { lg: { x, y, w: 2, h: 1 } },
});

const widget = (
  id: string,
  type: string,
  [x, y, w, h]: [number, number, number, number],
  options: object = {},
) => ({ id, kind: 'widget', widget: type, options, layout: { lg: { x, y, w, h } } });

const GB = 1024 ** 3;
const TB = 1024 ** 4;

/** What a stand-in host reports. */
interface Host {
  name: string;
  os: string;
  osName: string;
  tags: string[];
  cpu: number;
  cpus: number;
  mem: [used: number, total: number];
  disks: [mount: string, used: number, total: number][];
  net: [rx: number, tx: number];
  days: number;
  containers?: [name: string, image: string, cpu: number, memMb: number, stopped?: boolean][];
}

const HOSTS: Host[] = [
  {
    name: 'docker-01',
    os: 'linux',
    osName: 'Debian GNU/Linux 13',
    tags: ['apps'],
    cpu: 23,
    cpus: 8,
    mem: [11.2 * GB, 32 * GB],
    disks: [['/', 118 * GB, 256 * GB]],
    net: [1.9e6, 4.2e5],
    days: 41,
    containers: [
      ['immich', 'ghcr.io/immich-app/immich-server:release', 6.1, 812],
      ['jellyfin', 'jellyfin/jellyfin:latest', 11.4, 1240],
      ['nextcloud', 'nextcloud:stable', 1.2, 386],
      ['paperless', 'ghcr.io/paperless-ngx/paperless-ngx:latest', 0, 0, true],
      ['traefik', 'traefik:v3', 0.6, 74],
      ['vaultwarden', 'vaultwarden/server:latest', 0.1, 41],
    ],
  },
  {
    name: 'nas',
    os: 'freebsd',
    osName: 'FreeBSD 15.0',
    tags: ['rack', 'storage'],
    cpu: 7,
    cpus: 4,
    mem: [24.6 * GB, 32 * GB],
    disks: [['tank', 21.9 * TB, 24 * TB]],
    net: [3.1e5, 6.8e6],
    days: 96,
  },
  {
    name: 'pve-01',
    os: 'linux',
    osName: 'Proxmox VE 9',
    tags: ['rack', 'proxmox'],
    cpu: 38,
    cpus: 16,
    mem: [71 * GB, 128 * GB],
    disks: [['/', 41 * GB, 94 * GB]],
    net: [2.7e6, 2.2e6],
    days: 41,
  },
  {
    name: 'office-pc',
    os: 'windows',
    osName: 'Windows 11 Pro',
    tags: ['desk'],
    cpu: 12,
    cpus: 12,
    mem: [9.4 * GB, 32 * GB],
    disks: [['C:', 402 * GB, 931 * GB]],
    net: [8.4e4, 2.1e4],
    days: 2,
  },
];

/** An agent that isn't there: it enrolls and reports made-up readings, like the real one. */
class StandIn {
  private ws?: WebSocket;
  private timer?: NodeJS.Timeout;
  constructor(private readonly host: Host) {}

  async start(origin: string, token: string) {
    const h = this.host;
    const about = { hostname: h.name, os: h.os, arch: 'amd64', version: '1.0.0' };
    const res = await fetch(`${origin}/agent/enroll`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token, ...about }),
    });
    expect(res.ok, `enroll ${h.name}: ${res.status}`).toBe(true);
    const { agentId, credential } = (await res.json()) as { agentId: string; credential: string };
    // Node's WebSocket takes headers; the browser's type doesn't know them.
    const ws = new WebSocket(`${origin.replace(/^http/, 'ws')}/agent/connect`, {
      headers: { authorization: `Bearer ${agentId}.${credential}` },
    } as never);
    this.ws = ws;
    await new Promise((ok, fail) => {
      ws.onopen = ok;
      ws.onerror = () => fail(new Error(`${h.name} couldn't connect`));
    });
    const collectors = ['heartbeat', 'system', ...(h.containers ? ['docker'] : [])];
    ws.send(
      JSON.stringify({
        type: 'hello',
        protocol: 1,
        ...about,
        platform: h.os === 'windows' ? 'windows-service' : 'linux-systemd',
        collectors: collectors.map((name) => ({ name, version: 1 })),
      }),
    );
    // Only what Colony turns on may be sent, so report when it says so.
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data)) as { type: string; collectors?: object };
      if (m.type !== 'config') return;
      const on = Object.keys(m.collectors ?? {});
      clearInterval(this.timer);
      this.report(on);
      this.timer = setInterval(() => this.report(on), 5000);
    };
  }

  private report(on: string[]) {
    const h = this.host;
    const at = new Date().toISOString();
    const uptimeSec = h.days * 86_400;
    const data: Record<string, object> = {
      heartbeat: {
        hostname: h.name,
        os: h.os,
        osName: h.osName,
        arch: 'amd64',
        agentVersion: '1.0.0',
        uptimeSec,
        agentUptimeSec: uptimeSec,
        container: false,
        cpus: h.cpus,
      },
      system: {
        cpuPercent: h.cpu,
        cpus: h.cpus,
        memUsed: h.mem[0],
        memTotal: h.mem[1],
        disks: h.disks.map(([mount, used, total]) => ({ mount, used, total })),
        netRxBps: h.net[0],
        netTxBps: h.net[1],
        uptimeSec,
      },
      docker: {
        available: true,
        engine: { version: '29.1.0', apiVersion: '1.52', os: h.os, arch: 'amd64' },
        containers: (h.containers ?? []).map(([name, image, cpuPercent, mb, stopped], i) => ({
          id: String(i + 1).repeat(12),
          name,
          image,
          state: stopped ? 'exited' : 'running',
          status: stopped ? 'Exited (1) 2 hours ago' : `Up ${h.days} days`,
          created: Math.floor(Date.now() / 1000) - uptimeSec,
          restartPolicy: 'unless-stopped',
          ...(stopped
            ? {}
            : {
                startedAt: new Date(Date.now() - uptimeSec * 1000).toISOString(),
                cpuPercent,
                memBytes: mb * 1024 ** 2,
                memLimit: h.mem[1],
                cpus: h.cpus,
              }),
        })),
      },
    };
    for (const collector of on)
      if (data[collector])
        this.ws?.send(JSON.stringify({ type: 'sample', collector, at, data: data[collector] }));
  }

  stop() {
    clearInterval(this.timer);
    this.ws?.close();
  }
}

test.afterAll(() => agents.forEach((a) => a.stop()));

test.beforeAll(async ({ browser }) => {
  page = await (
    await browser.newContext({ storageState: AUTH_FILE, viewport: { width: 1440, height: 900 } })
  ).newPage();
  await page.goto('/');
  for (const id of ['essentials', 'apps', 'attention', 'hosts', 'docker', 'planner'])
    await ensureModule(page, id);
  const api = await apiOf(page);
  const have = (await api('GET', '/devices')) as { items: { name: string }[] };

  for (const h of HOSTS) {
    if (have.items.some((d) => d.name === h.name)) continue;
    const typeId =
      h.name === 'nas' ? 'core.nas' : h.os === 'windows' ? 'core.desktop' : 'core.server';
    const device = await api('POST', '/devices', { name: h.name, typeId, tags: h.tags });
    const { token } = await api('POST', '/agents/tokens', { deviceId: device.id });
    const agent = new StandIn(h);
    agents.push(agent);
    await agent.start(new URL(page.url()).origin, token as string);
  }
  for (const [name, typeId, tags, address] of [
    ['edge-router', 'core.router', ['network'], '10.0.0.1'],
    ['ap-attic', 'core.access-point', ['network'], '10.0.0.30'],
  ] as const)
    if (!have.items.some((d) => d.name === name))
      await api('POST', '/devices', { name, typeId, tags, address });

  for (const text of [
    'Call the dentist today at 11:45pm',
    'Dinner with Sam tomorrow at 7pm',
    'Swap the NAS fan on Saturday at 10am',
    'Renew the domain on Friday',
    'Water the plants every Sunday',
    'Move backups to the new share',
  ])
    await api('POST', '/actions/planner.add/run', { params: { text } });

  const rules = (await api('GET', '/alert-rules')) as { items: { name: string }[] };
  for (const rule of [
    {
      name: 'Host CPU busy',
      kind: 'metric',
      condition: { key: 'host.cpu', op: 'above', threshold: 90, forMin: 10 },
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
      widget('clock', 'essentials.clock', [0, 0, 4, 1], {
        zones: 'Europe/London, America/New_York, Asia/Tokyo',
        labels: 'London, New York, Tokyo',
      }),
      widget('search', 'essentials.search', [4, 0, 8, 1]),
      tile('jellyfin', 'Jellyfin', 'si:jellyfin.svg', 0, 1),
      tile('immich', 'Immich', 'si:immich.svg', 2, 1),
      tile('homeassistant', 'Home Assistant', 'si:homeassistant.svg', 4, 1),
      tile('grafana', 'Grafana', 'si:grafana.svg', 6, 1),
      tile('proxmox', 'Proxmox', 'si:proxmox.svg', 8, 1),
      tile('nextcloud', 'Nextcloud', 'si:nextcloud.svg', 10, 1),
      widget('attention', 'attention.list', [0, 2, 4, 4]),
      widget('hosts', 'hosts.overview', [4, 2, 8, 4]),
      widget('month', 'planner.month', [0, 6, 4, 4]),
      widget('todos', 'planner.todos', [4, 6, 4, 4]),
      widget('containers', 'docker.summary', [8, 6, 4, 1]),
      widget('notes', 'essentials.notes', [8, 7, 4, 3], {
        text: '### This week\n- Swap the NAS fan (Saturday)\n- Move backups to the new share\n- Update the Proxmox hosts',
      }),
    ],
  });
});

test('screenshots', async () => {
  test.setTimeout(180_000);
  // Modules learn about new agents within 10 s, and widgets ask every 15 s.
  await page.waitForTimeout(12_000);
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto('/');
  await expect(page.locator('.board')).toBeVisible();
  await page.waitForTimeout(33_000); // icons and live data
  await shot('board');

  await page.getByRole('button', { name: /Edit/ }).first().click();
  await page.waitForTimeout(500);
  await shot('board-edit');
  await page.getByRole('button', { name: /Done/ }).first().click();
  await page.setViewportSize({ width: 1440, height: 900 });

  for (const [path, name] of [
    ['/devices', 'devices'],
    ['/m/docker/containers', 'containers'],
    ['/m/planner/calendar', 'calendar'],
    ['/admin/alerts', 'alerts'],
  ] as const) {
    await page.goto(path);
    await page.waitForTimeout(3000);
    await shot(name);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.waitForTimeout(2000);
  await shot('mobile');
});
