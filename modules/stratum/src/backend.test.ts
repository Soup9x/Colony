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
