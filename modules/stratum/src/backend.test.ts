import { readFileSync } from 'node:fs';
import type { Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpRequest } from '@colony/sdk/testing';
import { describe, expect, it } from 'vitest';
import module, { type DevicesData, type NetworkData, type SitesData } from './backend.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const HOST = 'stratum.lan';
const TOKEN = 'stm_s3cret';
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

const totals = {
  devices: 6,
  online: 3,
  partial: 1,
  error: 1,
  pending: 1,
  stale: 1,
};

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
      if (req.headers?.authorization !== `Bearer ${TOKEN}`) return { status: 401 };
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
  it('tests the connection: who the token is and how many devices it sees', async () => {
    const { core } = setup();
    expect(
      await core.integrationTest('stratum', { url: `https://${HOST}` }, { token: TOKEN }),
    ).toEqual({
      state: 'up',
      reason: 'Token “colony” reads organization Home: 6 devices.',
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
      expect(r.insecureTls).toBeUndefined();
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
    expect(new URL(seen.at(-1)!.url).searchParams.get('site')).toBe('Lab');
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
});
