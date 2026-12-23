import { readFileSync } from 'node:fs';
import type { Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpRequest } from '@colony/sdk/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import module, {
  type DevicesData,
  type InventoryData,
  type NetworkData,
  type PortsData,
  type RestartsData,
  type SitesData,
  type WirelessData,
} from './backend.ts';
import { portState, speedText } from './stratum.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const HOST = 'stratum.lan';
const TOKEN = 'stm_s3cret';
/** A second organization's token, a site token of the first, and a revoked one. */
const ACME = 'stm_acme_token';
const HQ_ONLY = 'stm_hq_only';
const REVOKED = 'stm_revoked_9x9z';
const PEM = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
const NOW = Math.floor(Date.now() / 1000);

let nextId = 1;
const integration = (over: Partial<WidgetIntegration> = {}): WidgetIntegration => ({
  id: nextId++,
  type: 'stratum.stratum',
  name: 'Stratum',
  // A trailing slash, as people type it.
  config: { url: `https://${HOST}/` },
  secrets: { token: TOKEN },
  ...over,
});

const row = (over: Record<string, unknown>) => ({
  id: 'x',
  name: 'x',
  site: 'HQ',
  platform: 'nxos',
  role: 'switch',
  status: 'online',
  stale: false,
  reason: null,
  last_poll: NOW - 30,
  last_ok: NOW - 30,
  next_poll: NOW + 90,
  release: '10.3(4a)',
  model: 'N9K',
  serial: 'FDO1',
  uptime_seconds: 864000,
  booted_at: NOW - 30 - 864000,
  ports: { total: 54, up: 31, down: 21, disabled: 2 },
  access_points: null,
  clients: null,
  ...over,
});

const DEVICES = [
  row({ id: 'a', name: 'core-1' }),
  row({ id: 'b', name: 'lab-sw', site: 'Lab', status: 'error', reason: 'SSH timed out' }),
  // Overdue: the last poll was fine, but the next one is late.
  row({ id: 'c', name: 'edge', stale: true }),
  row({
    id: 'd',
    name: 'wlc',
    role: 'controller',
    platform: 'unifi',
    ports: null,
    access_points: { joined: 5, total: 6 },
    clients: 38,
    uptime_seconds: null,
    booted_at: null,
  }),
  row({ id: 'e', name: 'new-sw', status: 'pending', last_poll: null, last_ok: null }),
  // A field from a newer Stratum is ignored.
  row({ id: 'f', name: 'access-1', status: 'partial', reason: 'no LLDP', future_field: 1 }),
];

const INTERFACES = [
  { port: 'Eth1/10', state: 'notconnect', speed: 'auto', description: null, vlan: 1 },
  { port: 'Eth1/2', state: 'connected', speed: '10000', description: 'nas', vlan: 'trunk' },
  { port: 'Eth1/1', state: 'err-disabled', speed: null, description: 'lobby', vlan: 20 },
  { port: 'Eth1/3', state: 'disabled', speed: null, description: null, vlan: null },
  { port: 'Vlan10', state: 'up', speed: null, description: null, vlan: null },
  { state: 'up' },
];

const totals = {
  devices: 6,
  online: 3,
  partial: 1,
  error: 1,
  pending: 1,
  stale: 1,
};

/** Organization Acme: two devices, one with the same id as one of Home's. */
function acme(path: string) {
  const answers: Record<string, unknown> = {
    '/api/v1/token': {
      kind: 'token',
      name: 'acme',
      organization: 'Acme',
      site: null,
      expires: null,
    },
    '/api/v1/summary': {
      generated: NOW,
      organization: 'Acme',
      site: null,
      stale_after_seconds: 60,
      totals: { devices: 2, online: 1, partial: 0, error: 1, pending: 0, stale: 0 },
      devices: [
        row({ id: 'a', name: 'acme-core', site: 'Plant' }),
        row({ id: 'z', name: 'acme-edge', site: 'Plant', status: 'error', reason: 'refused' }),
      ],
    },
    '/api/v1/sites': {
      organization: 'Acme',
      sites: [
        {
          name: 'Plant',
          location: null,
          tags: null,
          totals: { devices: 2, online: 1, partial: 0, error: 1, pending: 0, stale: 0 },
        },
      ],
    },
  };
  const a = answers[path];
  return a === undefined ? { status: 404 } : { body: JSON.stringify(a) };
}

/** A token for Home's HQ site only. */
function hqOnly(path: string) {
  const hq = DEVICES.filter((d) => d.site === 'HQ');
  const answers: Record<string, unknown> = {
    '/api/v1/token': { kind: 'token', name: 'hq', organization: 'Home', site: 'HQ', expires: null },
    '/api/v1/summary': {
      generated: NOW,
      organization: 'Home',
      site: 'HQ',
      stale_after_seconds: 60,
      totals,
      devices: hq,
    },
    '/api/v1/sites': {
      organization: 'Home',
      sites: [{ name: 'HQ', location: 'Office', tags: null, totals }],
    },
  };
  const a = answers[path];
  return a === undefined ? { status: 404 } : { body: JSON.stringify(a) };
}

function setup(
  over: (req: FakeHttpRequest) => { status?: number; body?: string } | undefined = () => undefined,
) {
  const seen: FakeHttpRequest[] = [];
  const core = createFakeCore(module, {
    manifest,
    integrationHosts: [HOST],
    http: (req) => {
      seen.push(req);
      const custom = over(req);
      if (custom) return custom;
      const auth = req.headers?.authorization ?? '';
      if (auth === `Bearer ${ACME}`) return acme(new URL(req.url).pathname);
      if (auth === `Bearer ${HQ_ONLY}`) return hqOnly(new URL(req.url).pathname);
      if (auth !== `Bearer ${TOKEN}`) return { status: 401 };
      const u = new URL(req.url);
      const answers: Record<string, unknown> = {
        '/api/v1/token': {
          kind: 'token',
          name: 'colony',
          organization: 'Home',
          site: null,
          expires: null,
        },
        '/api/v1/summary': {
          generated: NOW,
          organization: 'Home',
          site: u.searchParams.get('site'),
          stale_after_seconds: 60,
          totals,
          devices: u.searchParams.get('site')
            ? DEVICES.filter((d) => d.site === u.searchParams.get('site'))
            : DEVICES,
        },
        '/api/v1/devices/a': { ...DEVICES[0], interfaces: INTERFACES },
        '/api/v1/sites': {
          organization: 'Home',
          sites: [
            {
              name: 'HQ',
              location: 'Office',
              tags: null,
              totals: { ...totals, devices: 5, error: 0 },
            },
            {
              name: 'Lab',
              location: null,
              tags: null,
              totals: { devices: 1, online: 0, partial: 0, error: 1, pending: 0, stale: 0 },
            },
          ],
        },
      };
      const answer = answers[u.pathname];
      return answer === undefined ? { status: 404 } : { body: JSON.stringify(answer) };
    },
  });
  return { core, seen };
}

describe('stratum', () => {
  afterEach(() => void vi.useRealTimers());

  it('tests the connection: who the token is and how many devices it sees', async () => {
    const { core } = setup();
    expect(
      await core.integrationTest('stratum', { url: `https://${HOST}` }, { token: TOKEN }),
    ).toEqual({
      state: 'up',
      reason: 'Reads organization Home: 6 devices.',
    });
  });

  it('explains a refused token, the wait after wrong tokens, and a wrong address', async () => {
    const t = (status: number) =>
      setup(() => ({ status })).core.integrationTest(
        'stratum',
        { url: `https://${HOST}` },
        { token: TOKEN },
      );
    expect((await t(401)).reason).toMatch(/revoked or expired/);
    expect((await t(429)).reason).toMatch(/wait a minute/);
    expect((await t(404)).reason).toMatch(/no Stratum read API/);
  });

  it('turns certificate errors into what to do', async () => {
    const { core } = setup(() => {
      throw Object.assign(new Error(`Request to ${HOST} failed: DEPTH_ZERO_SELF_SIGNED_CERT`), {
        code: 'ERR_HTTP',
      });
    });
    const s = await core.integrationTest('stratum', { url: `https://${HOST}` }, { token: TOKEN });
    expect(s.state).toBe('down');
    expect(s.reason).toMatch(/Certificate to trust/);
  });

  it('sends the certificate to trust with every request, and never skips the check', async () => {
    const { core, seen } = setup();
    await core.widget(
      'network',
      {},
      integration({ config: { url: `https://${HOST}`, caCert: PEM } }),
    );
    expect(seen.length).toBeGreaterThan(0);
    for (const r of seen) {
      expect(r.caCert).toBe(PEM);
      expect(r).not.toHaveProperty('insecureTls');
    }
  });

  it('counts each device once and lists the problems, worst first', async () => {
    const { core } = setup();
    const d = (await core.widget('network', {}, integration())) as NetworkData;
    expect(d.counts).toEqual({ devices: 6, up: 3, down: 1, overdue: 1, waiting: 1 });
    expect(d.problems.map((p) => [p.name, p.problem])).toEqual([
      ['lab-sw', 'down'],
      ['edge', 'overdue'],
      ['access-1', 'partial'],
      ['new-sw', 'pending'],
    ]);
    expect(d.problems[0]).toMatchObject({ reason: 'SSH timed out', site: 'Lab' });
  });

  it('lists every device, with times as dates and controllers by APs and clients', async () => {
    const { core } = setup();
    const d = (await core.widget(
      'devices',
      { problemsFirst: false },
      integration(),
    )) as DevicesData;
    expect(d.devices.map((x) => x.name)).toEqual([
      'access-1',
      'core-1',
      'edge',
      'new-sw',
      'wlc',
      'lab-sw',
    ]);
    const core1 = d.devices.find((x) => x.name === 'core-1')!;
    expect(core1).toMatchObject({
      uptimeSec: 864000,
      bootedAt: new Date((NOW - 30 - 864000) * 1000).toISOString(),
      ports: { total: 54, up: 31, down: 21, disabled: 2 },
    });
    expect(d.devices.find((x) => x.name === 'wlc')).toMatchObject({
      ports: null,
      accessPoints: { joined: 5, total: 6 },
      clients: 38,
      uptimeSec: null,
    });
    expect(d.devices.find((x) => x.name === 'new-sw')!.lastOk).toBeNull();
  });

  it('narrows to one site', async () => {
    const { core, seen } = setup();
    const d = (await core.widget('devices', { site: 'Lab' }, integration())) as DevicesData;
    expect(d.devices.map((x) => x.name)).toEqual(['lab-sw']);
    expect(d.site).toBe('Lab');
    expect(seen.some((r) => r.url.includes('/summary'))).toBe(true);
  });

  it('asks Stratum once for widgets that refresh together', async () => {
    const { core, seen } = setup();
    const i = integration();
    await core.widget('network', {}, i);
    await core.widget('devices', {}, i);
    expect(seen.filter((r) => r.url.includes('/summary'))).toHaveLength(1);
  });

  it('lists the sites', async () => {
    const { core } = setup();
    const d = (await core.widget('sites', {}, integration())) as SitesData;
    expect(d.sites.map((s) => [s.name, s.totals.devices, s.totals.error])).toEqual([
      ['HQ', 5, 0],
      ['Lab', 1, 1],
    ]);
  });

  it('only reaches the Stratum it was given', async () => {
    const { core } = setup();
    await expect(
      core.widget('network', {}, integration({ config: { url: 'https://elsewhere.lan' } })),
    ).rejects.toThrow();
  });

  describe('switch ports', () => {
    it('reads the ports of the chosen switch, in the order of their numbers', async () => {
      const { core, seen } = setup();
      const d = (await core.widget('ports', { device: 'CORE-1' }, integration())) as PortsData;
      expect(d.automatic).toBe(false);
      expect(d.device.name).toBe('core-1');
      expect(d.ports!.map((p) => [p.name, p.state, p.speed, p.vlan, p.virtual])).toEqual([
        ['Eth1/1', 'fault', null, '20', false],
        ['Eth1/2', 'up', '10G', 'trunk', false],
        ['Eth1/3', 'off', null, null, false],
        ['Eth1/10', 'down', 'auto', '1', false],
        ['Vlan10', 'up', null, null, true],
      ]);
      expect(seen.at(-1)!.url).toBe(`https://${HOST}/api/v1/devices/a`);
    });

    it('shows the device with the most ports when none is chosen, also while it is down', async () => {
      let down = false;
      const { core } = setup((req) => {
        if (!req.url.endsWith('/summary')) return undefined;
        const devices = [
          row({ id: 's', name: 'small', ports: { total: 8, up: 1, down: 7, disabled: 0 } }),
          down
            ? row({ id: 'a', name: 'core-1', status: 'error', reason: 'timeout', ports: null })
            : row({ id: 'a', name: 'core-1' }),
        ];
        return { body: JSON.stringify({ organization: 'Home', site: null, totals, devices }) };
      });
      const i = integration();
      const up = (await core.widget('ports', {}, i)) as PortsData;
      expect([up.device.name, up.automatic, up.ports!.length]).toEqual(['core-1', true, 5]);
      down = true;
      // Later, so the answer shared for some seconds isn't used again.
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
      const d = (await core.widget('ports', {}, i)) as PortsData;
      expect(d.device).toMatchObject({ name: 'core-1', problem: 'down', reason: 'timeout' });
      expect(d.ports).toBeNull();
    });

    it('says so when the name is unknown, or not the only one', async () => {
      const { core } = setup((req) =>
        req.url.endsWith('/summary')
          ? {
              body: JSON.stringify({
                organization: 'Home',
                totals,
                devices: [row({ id: '1', name: 'sw' }), row({ id: '2', name: 'sw', site: 'Lab' })],
              }),
            }
          : undefined,
      );
      const i = integration();
      await expect(core.widget('ports', { device: 'nope' }, i)).rejects.toThrow(
        'Stratum has no device named nope.',
      );
      await expect(core.widget('ports', { device: 'sw' }, i)).rejects.toThrow(
        'Several devices are named sw (Home / HQ, Home / Lab).',
      );
    });

    it('asks with the token that reads the switch', async () => {
      const { core, seen } = setup();
      const i = integration({ secrets: { token: `${ACME} ${TOKEN}` } });
      await core.widget('ports', { device: 'core-1' }, i);
      expect(seen.at(-1)!.headers?.authorization).toBe(`Bearer ${TOKEN}`);
    });

    it('offers the switches it found in the widget settings', async () => {
      const { core } = setup();
      await core.widget('ports', {}, integration());
      const hits = await core.lookup('switches', 'core');
      expect(hits).toEqual([
        {
          label: 'core-1',
          detail: 'Home / HQ, 54 ports',
          value: { device: 'core-1', organization: 'Home', site: 'HQ' },
        },
      ]);
      // A wireless controller has no ports to show.
      expect(await core.lookup('switches', 'wlc')).toEqual([]);
    });

    it('reads states and speeds as the different platforms write them', () => {
      expect(
        ['Up', 'connected', 'admin-down', 'err-disabled', 'errdisabled', 'notconnect', ''].map(
          portState,
        ),
      ).toEqual(['up', 'up', 'off', 'fault', 'fault', 'down', 'down']);
      expect(
        ['1000', '1000000000', '2500M', '1000mbps', '10Gbps', '100G', '100M', 'auto', null].map(
          speedText,
        ),
      ).toEqual(['1G', '1G', '2.5G', '1G', '10G', '100G', '100M', 'auto', null]);
    });
  });

  it('adds up Wi-Fi clients and access points, leaving out what is not known', async () => {
    const { core } = setup((req) =>
      req.url.endsWith('/summary')
        ? {
            body: JSON.stringify({
              organization: 'Home',
              totals,
              devices: [
                DEVICES[0],
                DEVICES[3],
                row({
                  id: 'w2',
                  name: 'wlc-2',
                  role: 'controller',
                  ports: null,
                  access_points: { joined: 2, total: 2 },
                  clients: 40,
                }),
                row({
                  id: 'w3',
                  name: 'wlc-3',
                  role: 'controller',
                  status: 'error',
                  reason: 'timeout',
                  ports: null,
                  access_points: { joined: null, total: null },
                  clients: null,
                }),
              ],
            }),
          }
        : undefined,
    );
    const d = (await core.widget('wireless', {}, integration())) as WirelessData;
    expect(d.clients).toBe(78);
    expect(d.accessPoints).toEqual({ joined: 7, total: 8 });
    expect(d.controllers.map((c) => [c.name, c.clients, c.problem])).toEqual([
      ['wlc-2', 40, null],
      ['wlc', 38, null],
      ['wlc-3', null, 'down'],
    ]);
  });

  it('has no Wi-Fi numbers without a controller', async () => {
    const { core } = setup();
    const d = (await core.widget('wireless', { site: 'Lab' }, integration())) as WirelessData;
    expect(d).toMatchObject({ clients: null, accessPoints: null, controllers: [] });
  });

  it('lists what restarted in the period, newest first', async () => {
    const boot = (id: string, hours: number | null, over = {}) =>
      row({
        id,
        name: id,
        booted_at: hours === null ? null : NOW - hours * 3600,
        uptime_seconds: hours === null ? null : hours * 3600,
        ...over,
      });
    const { core } = setup((req) =>
      req.url.endsWith('/summary')
        ? {
            body: JSON.stringify({
              organization: 'Home',
              totals,
              devices: [
                boot('week', 100),
                boot('fresh', 2),
                boot('ahead', -1),
                boot('old', 24 * 400),
                boot('mute', null),
                boot('gone', null, { status: 'error' }),
              ],
            }),
          }
        : undefined,
    );
    const i = integration();
    const d = (await core.widget('restarts', {}, i)) as RestartsData;
    expect(d.restarts.map((r) => r.name)).toEqual(['ahead', 'fresh', 'week']);
    expect(d.restarts[0]!.bootedAt).toBe(d.until);
    expect(d).toMatchObject({ days: 7, devices: 6, silent: 1, unread: 1 });
    expect(d.longest!.name).toBe('old');
    const day = (await core.widget('restarts', { days: 1 }, i)) as RestartsData;
    expect(day.restarts.map((r) => r.name)).toEqual(['ahead', 'fresh']);
  });

  it('groups the inventory by model and release, and can leave out serial numbers', async () => {
    const { core } = setup((req) =>
      req.url.endsWith('/summary')
        ? {
            body: JSON.stringify({
              organization: 'Home',
              totals,
              devices: [
                row({ id: '1', name: 'fw', platform: 'fortios', model: '60F', release: '7.4.4' }),
                row({ id: '2', name: 'sw1' }),
                row({ id: '3', name: 'sw2', serial: 'FDO2' }),
                row({ id: '4', name: 'sw3', release: '10.2(1)', serial: null }),
                row({ id: '5', name: 'gone', status: 'error', model: null, release: null }),
              ],
            }),
          }
        : undefined,
    );
    const i = integration();
    const d = (await core.widget('inventory', {}, i)) as InventoryData;
    expect(d.models.map((m) => [m.model, m.items.length, m.releases])).toEqual([
      [
        'N9K',
        3,
        [
          { release: '10.3(4a)', count: 2 },
          { release: '10.2(1)', count: 1 },
        ],
      ],
      ['60F', 1, [{ release: '7.4.4', count: 1 }]],
    ]);
    expect(d.models[0]!.items.map((x) => x.serial)).toEqual(['FDO1', 'FDO2', null]);
    expect(d.unread.map((x) => x.name)).toEqual(['gone']);
    const hidden = await core.widget('inventory', { serials: false }, i);
    expect(JSON.stringify(hidden)).not.toContain('FDO');
  });

  describe('several organizations', () => {
    const both = (token = `${TOKEN}, ${ACME}`) => integration({ secrets: { token } });

    it('tests every token and says which organization each reads', async () => {
      const { core } = setup();
      const s = await core.integrationTest(
        'stratum',
        { url: `https://${HOST}` },
        { token: `${TOKEN} ${ACME}\n${REVOKED}` },
      );
      expect(s.state).toBe('degraded');
      expect(s.reason).toBe(
        '…cret reads organization Home: 6 devices. …oken reads organization Acme: 2 devices. …9x9z: Stratum refused the token: it may be revoked or expired.',
      );
    });

    it('refuses something that is not a Stratum token', async () => {
      const { core } = setup();
      const s = await core.integrationTest(
        'stratum',
        { url: `https://${HOST}` },
        { token: `${TOKEN} hunter2` },
      );
      expect(s).toMatchObject({ state: 'down', reason: expect.stringMatching(/start with stm_/) });
    });

    it('shows every organization when the widget names none', async () => {
      const { core } = setup();
      const d = (await core.widget('network', {}, both())) as NetworkData;
      expect(d.organizations).toEqual(['Acme', 'Home']);
      // Home's device "a" and Acme's device "a" are two devices.
      expect(d.counts).toEqual({ devices: 8, up: 4, down: 2, overdue: 1, waiting: 1 });
      expect(d.problems.slice(0, 2).map((p) => [p.organization, p.name])).toEqual([
        ['Acme', 'acme-edge'],
        ['Home', 'lab-sw'],
      ]);
      expect(d.warnings).toEqual([]);
    });

    it('shows the one organization the widget picks', async () => {
      const { core } = setup();
      const i = both();
      const d = (await core.widget('devices', { organization: 'acme' }, i)) as DevicesData;
      expect(d.organizations).toEqual(['Acme']);
      // As Stratum spells it, for the label on the widget.
      expect(d.picked).toBe('Acme');
      expect(d.devices.map((x) => x.name)).toEqual(['acme-edge', 'acme-core']);
      const s = (await core.widget('sites', { organization: 'Home' }, i)) as SitesData;
      expect(s.sites.map((x) => `${x.organization}/${x.name}`)).toEqual(['Home/HQ', 'Home/Lab']);
    });

    it('says which organizations there are when the widget names another', async () => {
      const { core } = setup();
      await expect(core.widget('network', { organization: 'Globex' }, both())).rejects.toThrow(
        'No token of Stratum reads organization Globex. It reads Acme, Home.',
      );
    });

    it('keeps showing the others when one token fails, and says which', async () => {
      const { core } = setup();
      const d = (await core.widget(
        'network',
        {},
        both(`${TOKEN} ${ACME} ${REVOKED}`),
      )) as NetworkData;
      expect(d.organizations).toEqual(['Acme', 'Home']);
      expect(d.warnings).toEqual([
        'Token …9x9z: Stratum refused the token: it may be revoked or expired.',
      ]);
      // A widget for one organization isn't bothered by another organization's token.
      const one = (await core.widget(
        'network',
        { organization: 'Home' },
        both(`${TOKEN} ${REVOKED}`),
      )) as NetworkData;
      expect(one.warnings).toEqual([]);
    });

    it('counts a device seen by an organization token and a site token once', async () => {
      const { core } = setup();
      const d = (await core.widget('devices', {}, both(`${TOKEN} ${HQ_ONLY}`))) as DevicesData;
      expect(d.counts.devices).toBe(6);
      const s = (await core.widget('sites', {}, both(`${HQ_ONLY} ${ACME}`))) as SitesData;
      expect(s.sites.map((x) => `${x.organization}/${x.name}`)).toEqual(['Acme/Plant', 'Home/HQ']);
    });

    it('offers the organizations it found in the widget settings', async () => {
      const { core } = setup();
      await core.widget('network', {}, both());
      const all = await core.lookup('organizations', '');
      expect(all.map((r) => [r.label, r.value])).toEqual([
        ['Acme', { organization: 'Acme' }],
        ['Home', { organization: 'Home' }],
      ]);
      expect((await core.lookup('organizations', 'ac')).map((r) => r.label)).toEqual(['Acme']);
    });
  });
});

it('needs attention: every device with a problem once, but not of an integration that is down', async () => {
  const { core } = setup();
  const items = await core.attention([integration()]);
  expect(items.length).toBeGreaterThan(0);
  expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
  expect(items.find((i) => i.severity === 'critical')).toMatchObject({
    title: expect.stringContaining("doesn't answer Stratum"),
    href: `https://${HOST}/`,
  });
  expect(await core.attention([integration({ status: { state: 'down', reason: 'x' } })])).toEqual(
    [],
  );
  await expect(
    core.attention([integration({ id: 99, secrets: { token: 'wrong' } })]),
  ).rejects.toThrow();
});
