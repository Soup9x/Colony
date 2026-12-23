import { readFileSync } from 'node:fs';
import type { Json, Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpRequest } from '@colony/sdk/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import module, { type ClientsData, type DevicesData, type NetworkData } from './backend.ts';
import { forget } from './unifi.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const HOST = 'unifi.lan';
const KEY = 'local-key-1234';
const CLOUD_KEY = 'cloud-key-5678';
const PEM = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
const LOCAL = '/proxy/network/integration/v1';

let nextId = 1;
let run = 0;
beforeEach(() => {
  forget();
  run++;
});
/** Answers are shared for a while by address, key and name: a new name per test. */
const consoleOf = (over: Partial<WidgetIntegration> = {}): WidgetIntegration => ({
  id: nextId++,
  type: 'unifi.console',
  name: `Home ${run}`,
  // As copied from the browser.
  config: { url: `https://${HOST}/network/default/dashboard` },
  secrets: { apiKey: KEY },
  ...over,
});
const cloudOf = (): WidgetIntegration => ({
  id: nextId++,
  type: 'unifi.cloud',
  name: `Account ${run}`,
  config: {},
  secrets: { apiKey: CLOUD_KEY },
});

const device = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  macAddress: `94:2a:6f:26:c6:${id}`,
  ipAddress: '192.168.1.55',
  name: id,
  model: 'USW',
  state: 'ONLINE',
  supported: true,
  firmwareVersion: '7.1.26',
  firmwareUpdatable: false,
  features: ['switching'],
  interfaces: ['ports'],
  ...over,
});
const client = (id: string, type: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id,
  type,
  ipAddress: '192.168.1.100',
  connectedAt: '2026-12-22T10:00:00Z',
  access: { type: 'DEFAULT' },
  ...over,
});

interface FakeSite {
  id: string;
  name: string;
  devices: Record<string, unknown>[];
  clients: Record<string, unknown>[];
}
const HOME: FakeSite = {
  id: 's1',
  name: 'Default',
  devices: [
    device('gw', { features: ['gateway', 'switching'], model: 'UDM Pro' }),
    device('sw', { firmwareUpdatable: true }),
    device('ap1', { features: ['accessPoint'], state: 'OFFLINE' }),
    device('ap2', { features: ['accessPoint', 'switching'], state: 'UPDATING' }),
    device('ap3', { features: ['accessPoint'], state: 'SOMETHING_NEW' }),
  ],
  clients: [
    client('phone', 'WIRELESS', { connectedAt: '2026-12-23T09:00:00Z' }),
    client('guest', 'WIRELESS', { access: { type: 'GUEST', authorized: true } }),
    client('nas', 'WIRED'),
    client('away', 'VPN'),
  ],
};
const CABIN: FakeSite = {
  id: 'c1',
  name: 'Cabin site',
  devices: [device('cabin-gw', { features: ['gateway'] })],
  clients: [client('tv', 'WIRELESS')],
};

/** A Network application's answer to a path below its API root, paged like UniFi's. */
function network(sites: FakeSite[], url: URL, root: string) {
  if (!url.pathname.startsWith(`${root}/`)) return { status: 404, body: '{}' };
  const path = url.pathname.slice(root.length);
  const offset = Number(url.searchParams.get('offset') ?? 0);
  const limit = Number(url.searchParams.get('limit') ?? 25);
  if (limit > 200) return { status: 400, body: '{}' };
  const page = (all: unknown[]) => {
    const data = all.slice(offset, offset + limit);
    return {
      body: JSON.stringify({ offset, limit, count: data.length, totalCount: all.length, data }),
    };
  };
  if (path === '/info') return { body: '{"applicationVersion":"10.4.57"}' };
  if (path === '/sites') {
    return page(sites.map((s) => ({ id: s.id, internalReference: 'default', name: s.name })));
  }
  const m = /^\/sites\/([^/]+)\/(devices|clients)(?:\/([^/]+)\/statistics\/latest)?$/.exec(path);
  const site = sites.find((s) => s.id === m?.[1]);
  if (!m || !site) return { status: 404, body: '{}' };
  if (!m[3]) return page(m[2] === 'devices' ? site.devices : site.clients);
  return {
    body: JSON.stringify({
      uptimeSec: 86400,
      cpuUtilizationPct: 12.4,
      memoryUtilizationPct: 50,
      uplink: { rxRateBps: 90_000_000, txRateBps: 10_000_000 },
      interfaces: {},
    }),
  };
}

type Answer = { status?: number; body?: string; headers?: Record<string, string> };
function setup(over: (req: FakeHttpRequest, url: URL) => Answer | undefined = () => undefined) {
  const seen: FakeHttpRequest[] = [];
  const core = createFakeCore(module, {
    manifest,
    integrationHosts: [HOST],
    http: (req) => {
      seen.push(req);
      const url = new URL(req.url);
      const custom = over(req, url);
      if (custom) return custom;
      const key = req.headers?.['x-api-key'];
      if (url.host === HOST) {
        return key === KEY ? network([HOME], url, LOCAL) : { status: 401, body: '{}' };
      }
      if (key !== CLOUD_KEY) return { status: 401, body: '{}' };
      const connector = '/v1/connector/consoles/';
      if (url.pathname.startsWith(connector)) {
        const id = decodeURIComponent(url.pathname.slice(connector.length).split('/')[0]!);
        const root = `${connector}${encodeURIComponent(id)}${LOCAL}`;
        if (id === 'home:1') return network([HOME], url, root);
        if (id === 'cabin:2') return network([CABIN], url, root);
        return { status: 403, body: '{"code":"forbidden"}' };
      }
      return CLOUD_LISTS[url.pathname] ?? { status: 404, body: '{}' };
    },
  });
  return { core, seen };
}

const host = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  type: 'console',
  isBlocked: false,
  owner: true,
  userData: { controllers: ['network', 'protect'] },
  reportedState: { name, state: 'connected' },
  ...over,
});
const CLOUD_LISTS: Record<string, Answer> = {
  '/v1/hosts': {
    body: JSON.stringify({
      data: [
        host('home:1', 'Home'),
        host('cabin:2', 'Cabin'),
        host('friend:3', 'Friend', { owner: false }),
        host('shed:4', 'Shed', { reportedState: { name: 'Shed', state: 'disconnected' } }),
        host('nvr:5', 'Recorder', { userData: { controllers: ['protect'] } }),
      ],
    }),
  },
  '/v1/devices': {
    body: JSON.stringify({
      data: [
        {
          hostId: 'friend:3',
          hostName: 'Friend',
          devices: [
            {
              id: 'F4E2',
              name: 'Friend gateway',
              model: 'UCG Ultra',
              status: 'online',
              productLine: 'network',
              version: '4.1.13',
              updateAvailable: null,
              isConsole: true,
            },
            { id: 'F4E3', name: 'Friend AP', status: 'offline', productLine: 'network' },
            { id: 'F4E4', name: 'Doorbell', status: 'offline', productLine: 'protect' },
          ],
        },
      ],
    }),
  },
  '/v1/sites': {
    body: JSON.stringify({
      data: [
        {
          siteId: 'x',
          hostId: 'friend:3',
          meta: { name: 'default', desc: 'Default' },
          statistics: { counts: { wifiClient: 7, wiredClient: 2, guestClient: 1 } },
        },
      ],
    }),
  },
};

const count = (seen: FakeHttpRequest[], part: string) =>
  seen.filter((r) => r.url.includes(part)).length;

describe('a controller on the network', () => {
  const test = (config: Record<string, Json>, over?: Parameters<typeof setup>[0], key = KEY) =>
    setup(over).core.integrationTest('console', config, { apiKey: key });

  it('tests the connection: the version and what it sees', async () => {
    expect(await test({ url: `https://${HOST}` })).toEqual({
      state: 'up',
      reason: 'UniFi Network 10.4.57: 1 site, 5 devices.',
    });
  });

  it('says what to do about a refused key, a wrong address and the cloud’s address', async () => {
    expect((await test({ url: `https://${HOST}` }, undefined, 'wrong-key')).reason).toMatch(
      /Create it on the controller itself/,
    );
    const page = () => ({ status: 200, body: '<!doctype html>' });
    expect((await test({ url: `https://${HOST}` }, page)).reason).toMatch(
      /no UniFi Network API at that address/,
    );
    expect((await test({ url: 'https://unifi.ui.com/' })).reason).toMatch(/UniFi Site Manager/);
    expect((await test({ url: `http://${HOST}` })).state).toBe('down');
  });

  it('turns certificate errors into what to do', async () => {
    const failing = (message: string) => () => {
      throw Object.assign(new Error(message), { code: 'ERR_HTTP' });
    };
    const url = `https://${HOST}`;
    expect((await test({ url }, failing('DEPTH_ZERO_SELF_SIGNED_CERT'))).reason).toMatch(
      /paste the certificate/,
    );
    expect(
      (await test({ url, caCert: PEM }, failing('DEPTH_ZERO_SELF_SIGNED_CERT'))).reason,
    ).toMatch(/isn't the one you gave/);
    expect((await test({ url }, failing('ERR_TLS_CERT_ALTNAME_INVALID'))).reason).toMatch(
      /another name/,
    );
  });

  it('never puts the key in an error', async () => {
    const s = await test({ url: `https://${HOST}` }, (req) => {
      throw new Error(`boom ${JSON.stringify(req.headers)}`);
    });
    expect(s.reason).toMatch(/boom/);
    expect(s.reason).not.toContain(KEY);
  });

  it('sends the certificate to trust with every request, and never skips the check', async () => {
    const { core, seen } = setup();
    const i = consoleOf({ config: { url: `https://${HOST}`, caCert: PEM } });
    await core.widget('devices', {}, i);
    expect(seen.length).toBeGreaterThan(3);
    for (const r of seen) {
      expect(r.caCert).toBe(PEM.trim());
      expect(r.method ?? 'GET').toBe('GET');
    }
  });

  it('finds a Network application without UniFi OS, and remembers where', async () => {
    const { core, seen } = setup((_req, url) => network([HOME], url, '/integration/v1'));
    const i = consoleOf();
    await core.widget('network', {}, i);
    expect(count(seen, LOCAL)).toBe(1);
    await core.widget('network', {}, { ...i, name: 'renamed' });
    expect(count(seen, LOCAL)).toBe(1);
  });

  it('counts devices and clients, and lists problems worst first', async () => {
    const { core } = setup();
    const d = (await core.widget('network', {}, consoleOf())) as NetworkData;
    expect(d.counts).toEqual({ devices: 5, up: 2, down: 1, attention: 1, busy: 1, updates: 1 });
    expect(d.problems.map((p) => [p.name, p.state])).toEqual([
      ['ap1', 'offline'],
      ['ap3', 'something new'],
      ['ap2', 'updating'],
    ]);
    expect(d.clients).toEqual({ total: 4, wifi: 2, wired: 1, vpn: 1, guests: 1 });
    expect(d.internet).toEqual({ downBps: 90_000_000, upBps: 10_000_000 });
    expect(d.warnings).toEqual([]);
  });

  it('asks the gateway only for the network widget, and never an offline device', async () => {
    const { core, seen } = setup();
    const i = consoleOf();
    await core.widget('network', {}, i);
    expect(count(seen, '/statistics/')).toBe(1);
    const d = (await core.widget('devices', { problemsFirst: false }, i)) as DevicesData;
    // One round of lists for both, and the gateway's numbers aren't asked for again.
    expect(count(seen, '/devices?')).toBe(1);
    expect(count(seen, '/statistics/')).toBe(4);
    expect(count(seen, '/devices/ap1/')).toBe(0);
    expect(d.devices.map((x) => [x.name, x.kind])).toEqual([
      ['gw', 'gateway'],
      ['sw', 'switch'],
      ['ap1', 'ap'],
      ['ap2', 'ap'],
      ['ap3', 'ap'],
    ]);
    expect(d.devices[0]!.stats).toMatchObject({ uptimeSec: 86400, cpuPct: 12.4, memoryPct: 50 });
    expect(d.devices[2]!.stats).toBeNull();
  });

  it('shows devices without their load when that fails', async () => {
    const { core } = setup((_r, url) =>
      url.pathname.includes('/statistics/') ? { status: 500 } : undefined,
    );
    const d = (await core.widget('devices', {}, consoleOf())) as DevicesData;
    expect(d.devices).toHaveLength(5);
    expect(d.devices.every((x) => x.stats === null)).toBe(true);
  });

  it('lists clients by kind and order, and leaves addresses out of the data when asked', async () => {
    const { core } = setup();
    const i = consoleOf();
    const all = (await core.widget('clients', {}, i)) as ClientsData;
    expect(all.total).toBe(4);
    expect(all.clients[0]!.name).toBe('phone');
    const guests = (await core.widget('clients', { show: 'guest' }, i)) as ClientsData;
    expect(guests.clients.map((c) => c.name)).toEqual(['guest']);
    expect(guests.total).toBe(1);
    const quiet = await core.widget('clients', { sort: 'name', addresses: false }, i);
    expect((quiet as ClientsData).clients.map((c) => c.name)).toEqual([
      'away',
      'guest',
      'nas',
      'phone',
    ]);
    expect(JSON.stringify(quiet)).not.toContain('192.168');
  });

  it('reads long lists page by page, and only counts what is past the limit', async () => {
    const many = Array.from({ length: 1100 }, (_, n) => client(`c${n}`, 'WIRED'));
    const { core, seen } = setup((_r, url) => network([{ ...HOME, clients: many }], url, LOCAL));
    const d = (await core.widget('network', {}, consoleOf())) as NetworkData;
    expect(count(seen, '/clients?')).toBe(5);
    expect(d.clients).toEqual({ total: 1100, wifi: null, wired: null, vpn: null, guests: null });
  });

  it('narrows to a site, and says which there are when it does not exist', async () => {
    const { core } = setup((_r, url) => network([HOME, CABIN], url, LOCAL));
    const i = consoleOf();
    const d = (await core.widget('devices', { site: 'cabin SITE' }, i)) as DevicesData;
    expect(d.devices.map((x) => x.name)).toEqual(['cabin-gw']);
    expect(d.scope).toBe('cabin SITE');
    await expect(core.widget('devices', { site: 'Office' }, i)).rejects.toThrow(
      'There is no site Office. There is Default, Cabin site.',
    );
    expect((await core.lookup('sites', 'cab')).map((r) => r.value)).toEqual([
      { site: 'Cabin site' },
    ]);
  });

  it('only reaches the controller it was given', async () => {
    const { core } = setup();
    await expect(
      core.widget('network', {}, consoleOf({ config: { url: 'https://elsewhere.lan' } })),
    ).rejects.toThrow();
  });
});

describe('Site Manager', () => {
  it('tests the connection: every controller, and which are not fully there', async () => {
    const { core } = setup();
    const s = await core.integrationTest('cloud', {}, { apiKey: CLOUD_KEY });
    expect(s).toEqual({
      state: 'degraded',
      reason:
        "Home: 5 devices. Cabin: 1 device. Friend: 2 devices. Shows less: The API key may not read this. Shed: Not connected to UniFi's cloud.",
    });
    const wrong = await core.integrationTest('cloud', {}, { apiKey: KEY });
    expect(wrong).toMatchObject({ state: 'down', reason: expect.stringMatching(/unifi\.ui\.com/) });
  });

  it('shows all controllers together, with what the cloud knows of the ones it cannot ask', async () => {
    const { core, seen } = setup();
    const i = cloudOf();
    const d = (await core.widget('network', {}, i)) as NetworkData;
    expect(d.list).toEqual([
      { name: 'Home', offline: false, devices: 5, up: 2, clients: 4 },
      { name: 'Cabin', offline: false, devices: 1, up: 1, clients: 1 },
      { name: 'Friend', offline: false, devices: 2, up: 1, clients: 9 },
      { name: 'Shed', offline: true, devices: 0, up: 0, clients: null },
    ]);
    expect(d.clients).toMatchObject({ total: 14, wifi: 10, wired: 3, vpn: null, guests: 2 });
    expect(d.internet).toEqual({ downBps: 180_000_000, upBps: 20_000_000 });
    expect(d.warnings).toHaveLength(2);
    expect(seen.every((r) => new URL(r.url).host === 'api.ui.com')).toBe(true);
    expect(count(seen, 'friend')).toBe(1);
  });

  it('narrows to one controller, and offers their names', async () => {
    const { core } = setup();
    const i = cloudOf();
    const d = (await core.widget('clients', { controller: 'cabin' }, i)) as ClientsData;
    expect(d.clients.map((c) => c.name)).toEqual(['tv']);
    expect(d.warnings).toEqual([]);
    expect((await core.lookup('controllers', 'ho')).map((r) => r.value)).toEqual([
      { controller: 'Home' },
    ]);
    await expect(core.widget('clients', { controller: 'Office' }, i)).rejects.toThrow(
      /has no controller Office\. It has Home, Cabin, Friend, Shed/,
    );
  });

  it('uses the other spelling of the connector when the first is not there', async () => {
    const { core } = setup((_r, url) => {
      if (!url.pathname.includes('/home%3A1/')) return undefined;
      return network([HOME], url, '/v1/connector/consoles/home%3A1/network/integration/v1');
    });
    const d = (await core.widget('devices', { controller: 'Home' }, cloudOf())) as DevicesData;
    expect(d.devices).toHaveLength(5);
    expect(d.warnings).toEqual([]);
  });

  it('keeps showing the others when one is busy', async () => {
    const { core } = setup((_r, url) =>
      url.pathname.includes('/cabin%3A2/')
        ? { status: 429, headers: { 'retry-after': '5' } }
        : undefined,
    );
    const d = (await core.widget('network', {}, cloudOf())) as NetworkData;
    expect(d.warnings[0]).toMatch(/^Cabin: .*asks to wait 5 s/);
    expect(d.list[0]).toMatchObject({ name: 'Home', devices: 5 });
  });
});

it('has mock data for every widget', async () => {
  const core = createFakeCore(module, { manifest, mock: true });
  for (const w of manifest.widgets!) expect(await core.widget(w.id)).toBeTruthy();
});

it('needs attention: devices and controllers that are offline', async () => {
  const { core } = setup();
  expect(await core.attention([consoleOf()])).toMatchObject([
    { title: 'ap1 is offline', severity: 'critical' },
    { title: 'ap3 has a problem', severity: 'warning' },
  ]);
  const titles = (await core.attention([cloudOf()])).map((i) => i.title);
  expect(titles).toContain('UniFi controller Shed is offline');
});
