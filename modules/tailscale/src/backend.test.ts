import { readFileSync } from 'node:fs';
import type { Json, Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpRequest } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import module, {
  type ChangesData,
  type KeysData,
  type MachinesData,
  type OverviewData,
  type RoutesData,
} from './backend.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const SECRET = 'tskey-client-kTest11CNTRL-secretsecret';
const NOW = Date.parse('2026-12-28T12:00:00Z');
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW + days * DAY).toISOString();

const integration = (config: Record<string, Json> = {}): WidgetIntegration => ({
  id: 1,
  type: 'tailscale.tailnet',
  name: 'Tailscale',
  config: { clientId: 'kTest11CNTRL', ...config },
  secrets: { clientSecret: SECRET },
});

const LAN = '192.168.1.0/24';
const EXIT = ['0.0.0.0/0', '::/0'];
/** Shaped like the examples in Tailscale's API description. */
const device = (name: string, over: Record<string, unknown> = {}) => ({
  addresses: ['100.87.74.78', 'fd7a:115c:a1e0:ac82:4843:ca90:697d:c36e'],
  id: '92960230385',
  nodeId: 'n292kg92CNTRL',
  user: 'amelie@example.com',
  name: `${name}.tailfe8c.ts.net`,
  hostname: name,
  clientVersion: '1.92.3-t0123456-g789',
  updateAvailable: false,
  os: 'linux',
  connectedToControl: true,
  keyExpiryDisabled: false,
  expires: at(100),
  authorized: true,
  isExternal: false,
  enabledRoutes: [],
  advertisedRoutes: [],
  tags: [],
  ...over,
});
const authKey = (id: string, days: number, over: Record<string, unknown> = {}) => ({
  id,
  keyType: 'auth',
  description: id,
  created: at(days - 90),
  expires: at(days),
  capabilities: { devices: { create: { reusable: true, ephemeral: false, tags: ['tag:x'] } } },
  ...over,
});
const event = (
  hours: number,
  action: string,
  target: object,
  over: Record<string, unknown> = {},
) => ({
  type: 'CONFIG',
  eventTime: at(-hours / 24),
  eventGroupID: `g${hours}`,
  origin: 'ADMIN_CONSOLE',
  actor: { type: 'USER', id: 'u1', displayName: 'Amelie', loginName: 'amelie@example.com' },
  action,
  target,
  ...over,
});
const offline = (days: number) => ({ connectedToControl: false, lastSeen: at(-days) });
const server = { keyExpiryDisabled: true };

/** A stand-in for Tailscale. */
function tailscale() {
  return {
    devices: [device('nas', server), device('laptop')] as Record<string, unknown>[],
    /** Status to answer the list with, instead of the list. */
    fail: 0,
    keys: [] as Record<string, unknown>[],
    logs: [] as Record<string, unknown>[],
    /** Paths the credential may not read. */
    refuse: [] as string[],
    /** Tokens handed out so far; only the last one works. */
    tokens: 0,
    answer(req: FakeHttpRequest) {
      const url = new URL(req.url);
      const json = (status: number, body: unknown) => ({ status, body: JSON.stringify(body) });
      if (url.pathname === '/api/v2/oauth/token') {
        const form = new URLSearchParams(String(req.body));
        if (form.get('client_secret') !== SECRET || form.get('client_id') !== 'kTest11CNTRL')
          return json(401, { message: 'API token invalid' });
        return json(200, {
          access_token: `t${++this.tokens}`,
          token_type: 'Bearer',
          expires_in: 3600,
        });
      }
      if (req.headers?.authorization !== `Bearer t${this.tokens}`)
        return json(401, { message: 'no' });
      const path = url.pathname.replace('/api/v2/tailnet/-', '');
      if (this.refuse.some((x) => path.startsWith(x))) return json(403, { message: 'no' });
      // The list has nothing but ids.
      if (path === '/keys' && url.search === '?all=true')
        return json(200, { keys: this.keys.map(({ id }) => ({ id })) });
      if (path.startsWith('/keys/')) {
        const key = this.keys.find((k) => path === `/keys/${String(k.id)}`);
        return key ? json(200, key) : json(404, {});
      }
      if (path === '/logging/configuration') {
        const [from, to] = ['start', 'end'].map((x) => Date.parse(url.searchParams.get(x) ?? ''));
        if (!from || !to) return json(400, {});
        return json(200, {
          version: '1.1',
          logs: this.logs.filter((l) => Date.parse(String(l.eventTime)) >= from),
        });
      }
      if (this.fail) return json(this.fail, { message: 'no' });
      return url.pathname === '/api/v2/tailnet/-/devices' && url.search === '?fields=all'
        ? json(200, { devices: this.devices })
        : json(404, {});
    },
  };
}

let ts: ReturnType<typeof tailscale>;
async function start() {
  const core = createFakeCore(module, { manifest, http: (req) => ts.answer(req) });
  await core.start();
  return core;
}
type Core = Awaited<ReturnType<typeof start>>;
const test = (core: Core, config: Record<string, Json> = {}, clientSecret = SECRET) =>
  core.integrationTest('tailnet', { clientId: 'kTest11CNTRL', ...config }, { clientSecret });
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  ts = tailscale();
});
afterEach(() => vi.useRealTimers());

describe('the connection', () => {
  it('says what it reads, and reports the machines that should be online', async () => {
    const core = await start();
    expect(await test(core)).toEqual({
      state: 'up',
      reason: 'Reads 2 machines, 2 online. Warns when one of them goes offline.',
    });
    expect(core.statuses).toEqual([{ subject: 'tailscale-machine:nas', state: 'up' }]);
  });

  it('is down with a wrong secret, and never shows it', async () => {
    const r = await test(await start(), {}, 'tskey-client-wrong-wrongwrong');
    expect(r.state).toBe('down');
    expect(r.reason).toContain('refused the client ID or secret');
    expect(r.reason).not.toContain('wrongwrong');
  });

  it('knows other kinds of keys, without sending them anywhere', async () => {
    const core = await start();
    const r = await test(core, {}, 'tskey-api-kTest11CNTRL-secret');
    expect(r).toMatchObject({ state: 'down' });
    expect(r.reason).toContain('another kind of key');
    expect(core.httpCalls).toEqual([]);
  });

  it('says which permission is missing', async () => {
    ts.fail = 403;
    expect((await test(await start())).reason).toContain('Devices › Core › Read');
  });

  it('keeps its token for most of an hour, and gets another when it is refused', async () => {
    const core = await start();
    await test(core);
    later(50 * 60_000);
    await test(core);
    expect(ts.tokens).toBe(1);
    later(9 * 60_000);
    await test(core);
    expect(ts.tokens).toBe(2);
    ts.tokens = 7; // Revoked.
    later(60_000);
    expect((await test(core)).state).toBe('up');
    expect(ts.tokens).toBe(8);
  });

  it('names machines that don’t exist', async () => {
    const r = await test(await start(), { watch: 'named', names: 'NAS, nsa' });
    expect(r.reason).toBe(
      'Reads 2 machines, 2 online. Warns when one of them goes offline. No machine is called nsa.',
    );
  });
});

describe('statuses', () => {
  it('has a laptop only while something is wrong with it', async () => {
    ts.devices = [device('laptop', { expires: at(3) })];
    const core = await start();
    await test(core);
    expect(core.statuses.at(-1)).toMatchObject({
      subject: 'tailscale-machine:laptop',
      state: 'degraded',
    });
    ts.devices = [device('laptop', { expires: at(180) })];
    later(5 * 60_000);
    await test(core);
    expect(core.statuses.at(-1)).toEqual({ subject: 'tailscale-machine:laptop', state: 'up' });
    later(21 * 60_000);
    await core.runSchedules();
    expect(core.statuses.at(-1)).toMatchObject({ state: 'unknown' });
    const count = core.statuses.length;
    await test(core);
    expect(core.statuses).toHaveLength(count);
  });

  it('forgets a machine that was removed', async () => {
    const core = await start();
    await test(core);
    ts.devices = [];
    later(21 * 60_000);
    await test(core);
    await core.runSchedules();
    expect(core.statuses.at(-1)).toMatchObject({
      subject: 'tailscale-machine:nas',
      state: 'unknown',
    });
  });
});

describe('needs attention', () => {
  const titles = async (...devices: Record<string, unknown>[]) => {
    ts.devices = devices;
    return (await (await start()).attention([integration()])).map((i) => [i.severity, i.title]);
  };

  it('warns about servers that are offline, not about laptops', async () => {
    const route = { enabledRoutes: [LAN], advertisedRoutes: [LAN] };
    ts.devices = [
      device('laptop', offline(2)),
      device('tagged', { ...offline(1), tags: ['tag:server'] }),
      device('runner', { ...offline(1), tags: ['tag:ci'], isEphemeral: true }),
      device('router', { ...offline(0.1), ...route }),
      device('blip', { ...offline(1 / 1440), ...server }),
      device('friend', { ...offline(3), ...server, isExternal: true }),
    ];
    const items = await (await start()).attention([integration()]);
    expect(items).toMatchObject([
      { severity: 'critical', title: 'tagged is offline on Tailscale', since: at(-1) },
      {
        key: 'tailscale-machine:router:offline',
        subject: 'tailscale-machine:router',
        title: 'router is offline on Tailscale',
        detail: `Out of reach through it: ${LAN}`,
      },
    ]);
    // Another machine still leads there.
    ts.devices.push(device('second', route));
    const again = await (await start()).attention([integration()]);
    expect(again.find((i) => i.title.startsWith('router'))).not.toHaveProperty('detail');
  });

  it('follows the choice of machines', async () => {
    ts.devices = [device('laptop', offline(2)), device('nas', { ...server, ...offline(2) })];
    const offlineWith = async (config: Record<string, Json>) =>
      (await (await start()).attention([integration(config)])).map((i) => i.title.split(' ')[0]);
    expect(await offlineWith({})).toEqual(['nas']);
    expect(await offlineWith({ watch: 'all' })).toEqual(['laptop', 'nas']);
    expect(await offlineWith({ watch: 'none' })).toEqual([]);
    expect(await offlineWith({ watch: 'named', names: 'Laptop.tailfe8c.ts.net' })).toEqual([
      'laptop',
    ]);
  });

  it('warns about keys, unless they don’t expire or nobody uses the machine', async () => {
    expect(
      await titles(
        device('soon', { expires: at(5.5) }),
        device('fine', { expires: at(20) }),
        device('gone', { expires: at(-1) }),
        device('off', { expires: at(-50), ...server }),
        device('drawer', { expires: at(-1), ...offline(40) }),
        device('never', { expires: '0001-01-01T00:00:00Z' }),
      ),
    ).toEqual([
      ['warning', 'The Tailscale key of soon expires in 5 days'],
      ['warning', 'The Tailscale key of gone has expired'],
    ]);
  });

  it('lists what waits for approval, and what looks wrong', async () => {
    expect(
      await titles(
        device('new', { authorized: false }),
        device('router', { advertisedRoutes: [LAN, ...EXIT] }),
        device('unsigned', { tailnetLockError: 'node key is not signed' }),
        device('copy', { multipleConnections: true }),
      ),
    ).toEqual([
      ['warning', 'new wants to join your Tailscale network'],
      ['warning', `router offers ${LAN} and an exit node`],
      ['warning', 'unsigned isn’t signed for tailnet lock'],
      ['warning', 'Several machines use the Tailscale identity of copy'],
    ]);
  });

  it('fails when Tailscale can’t be asked, instead of saying all is well', async () => {
    ts.fail = 500;
    await expect((await start()).attention([integration()])).rejects.toThrow('HTTP 500');
  });
});

describe('widgets', () => {
  it('needs an integration', async () => {
    await expect((await start()).widget('overview')).rejects.toThrow('Choose a Tailscale');
  });

  it('sums up', async () => {
    ts.devices = [
      device('laptop', { ...offline(2), updateAvailable: true }),
      device('router', {
        ...server,
        enabledRoutes: [LAN, ...EXIT],
        advertisedRoutes: [LAN, ...EXIT],
      }),
      device('nas', { ...server, ...offline(1) }),
      device('desktop', { expires: at(30.5) }),
      device('friend', { isExternal: true }),
    ];
    const d = (await (await start()).widget('overview', {}, integration())) as OverviewData;
    expect(d).toMatchObject({
      online: 2,
      total: 4,
      watched: { online: 1, total: 2 },
      networks: { up: 1, total: 1 },
      exitNodes: { up: 1, total: 1 },
      updates: 1,
      nextKey: { name: 'desktop', days: 30 },
    });
    expect(d.dots.map((x) => [x.name, x.level])).toEqual([
      ['router', 'ok'],
      ['nas', 'bad'],
      ['desktop', 'ok'],
      ['laptop', 'ok'],
    ]);
    expect(d.problems.map((p) => p.title)).toEqual(['nas is offline on Tailscale']);
  });

  it('lists machines: trouble first, then online, then last seen', async () => {
    ts.devices = [
      device('old', offline(9)),
      device('laptop', offline(2)),
      device('phone', { os: 'iOS' }),
      device('nas', { ...server, ...offline(1) }),
    ];
    const core = await start();
    const d = (await core.widget('machines', {}, integration())) as MachinesData;
    expect(d.machines.map((m) => m.name)).toEqual(['nas', 'phone', 'laptop', 'old']);
    expect(d.machines[1]).toMatchObject({ address: '100.87.74.78', version: '1.92.3', os: 'iOS' });
    expect(JSON.stringify(d)).not.toMatch(/amelie|CNTRL/);
    const less = (await core.widget(
      'machines',
      { show: 'watched', addresses: false },
      integration(),
    )) as MachinesData;
    expect(less.machines.map((m) => m.name)).toEqual(['nas']);
    expect(less.machines[0]!.problems).toEqual([
      { short: 'offline', title: 'nas is offline on Tailscale' },
    ]);
    expect(JSON.stringify(less)).not.toContain('100.87');
  });

  it('shows networks with every machine they go through', async () => {
    ts.devices = [
      device('a', { ...offline(1), enabledRoutes: [LAN], advertisedRoutes: [LAN] }),
      device('b', { enabledRoutes: [LAN], advertisedRoutes: [LAN] }),
      // Approved once, but no longer offered.
      device('c', { enabledRoutes: ['10.0.0.0/8'], advertisedRoutes: ['10.9.0.0/16'] }),
    ];
    const d = (await (await start()).widget('routes', {}, integration())) as RoutesData;
    expect(d).toEqual({
      networks: [
        {
          network: LAN,
          machines: [
            { name: 'b', online: true },
            { name: 'a', online: false },
          ],
        },
      ],
      exitNodes: [],
      waiting: [{ name: 'c', what: '10.9.0.0/16' }],
      more: 0,
    });
  });

  it('shares one answer between widgets', async () => {
    const core = await start();
    await Promise.all(
      ['overview', 'machines', 'routes'].map((w) => core.widget(w, {}, integration())),
    );
    // A token, the machines and the auth keys.
    expect(core.httpCalls).toHaveLength(3);
  });

  it('shows how machines are connected, and owners only when asked', async () => {
    const connected = (over: object) => ({
      clientConnectivity: {
        latency: {
          Dallas: { latencyMs: 60.4 },
          'New York City': { preferred: true, latencyMs: 31.3 },
        },
        mappingVariesByDestIP: false,
        clientSupports: { udp: true },
        ...over,
      },
    });
    ts.devices = [
      device('a', connected({})),
      device('b', connected({ mappingVariesByDestIP: true })),
      device('c', connected({ clientSupports: { udp: false } })),
      device('d', { ...connected({}), ...offline(1) }),
      device('e', { tags: ['tag:ci'] }),
    ];
    const core = await start();
    const d = (await core.widget('machines', {}, integration())) as MachinesData;
    const by = Object.fromEntries(d.machines.map((m) => [m.name, m]));
    expect(by.a!.link).toEqual({ relay: 'New York City', latencyMs: 31, direct: 'ok' });
    expect(by.b!.link!.direct).toBe('hard');
    expect(by.c!.link!.direct).toBe('blocked');
    expect([by.d!.link, by.e!.link]).toEqual([null, null]);
    expect(by.e!.tags).toEqual(['ci']);
    expect(JSON.stringify(d)).not.toContain('amelie');
    const more = (await core.widget('machines', { owners: true }, integration())) as MachinesData;
    // One with tags belongs to nobody.
    expect(more.machines.filter((m) => !m.owner).map((m) => m.name)).toEqual(['e']);
    const less = (await core.widget(
      'machines',
      { connection: false },
      integration(),
    )) as MachinesData;
    expect(JSON.stringify(less)).not.toMatch(/New York|"ci"/);
  });
});

describe('auth keys', () => {
  beforeEach(() => {
    const once = { capabilities: { devices: { create: { reusable: false } } } };
    ts.keys = [
      authKey('fine', 60),
      authKey('soon', 8.5),
      authKey('once', 3, once),
      authKey('week', 5, { created: at(-2) }),
      authKey('over', -2, { invalid: true }),
      authKey('gone', -40, { invalid: true }),
      authKey('revoked', 5, { revoked: at(-1) }),
      { id: 'api', keyType: 'api', expires: at(2) },
    ];
  });

  it('lists them, soonest first', async () => {
    const d = (await (await start()).widget('keys', {}, integration())) as KeysData;
    expect(d.keys.map((k) => [k.name, k.days, k.level])).toEqual([
      ['over', -2, 'soon'],
      ['once', 3, 'ok'],
      ['week', 5, 'ok'],
      ['soon', 8, 'soon'],
      ['fine', 60, 'ok'],
    ]);
    expect(d.keys[4]).toMatchObject({ reusable: true, tags: ['x'] });
  });

  it('warns about reusable ones, in every place', async () => {
    const core = await start();
    const items = await core.attention([integration()]);
    expect(items).toMatchObject([
      {
        key: 'tailscale-auth-key:soon:authKey',
        severity: 'warning',
        title: 'The Tailscale auth key soon expires in 8 days',
        href: 'https://console.tailscale.com/admin/settings/keys',
      },
      { title: 'The Tailscale auth key over has expired', since: at(-2) },
    ]);
    const d = (await core.widget('overview', {}, integration())) as OverviewData;
    expect(d.problems.map((p) => p.title)).toEqual(items.map((i) => i.title));
    await test(core);
    expect(core.statuses.filter((s) => s.state === 'degraded').map((s) => s.subject)).toEqual(
      items.map((i) => i.subject),
    );
  });

  it('asks for each key once an hour', async () => {
    const core = await start();
    await test(core);
    const count = () => core.httpCalls.filter((c) => c.url.includes('/keys/')).length;
    const first = count();
    later(6 * 60_000);
    await test(core);
    expect(count()).toBe(first);
  });
});

describe('changes', () => {
  const node = (name: string, property?: string) => ({
    type: 'NODE',
    id: 'n1',
    name: `${name}.tailfe8c.ts.net`,
    ...(property ? { property } : {}),
  });
  const said = async (options = {}) => {
    const d = (await (await start()).widget('changes', options, integration())) as ChangesData;
    return d.changes.map((c) => c.what);
  };

  it('says who did what, newest first', async () => {
    ts.logs = [
      event(30, 'UPDATE', { type: 'TAILNET', property: 'ACL' }, { old: '{"secret":1}', new: '{}' }),
      event(20, 'UPDATE', node('nas', 'ALLOWED_IPS'), { new: ['10.0.0.0/24'] }),
      event(10, 'UPDATE', node('nas', 'MACHINE_NAME'), { old: 'nas', new: 'nas-1' }),
      event(9, 'DISABLE', node('nas', 'KEY_EXPIRY')),
      event(8, 'CREATE', { type: 'API_KEY', name: 'Auth key' }),
      event(7, 'LOGIN', { type: 'ADMIN_CONSOLE' }),
      event(6, 'UPDATE', { type: 'USER', name: 'Bob', property: 'USER_ROLE' }, { error: 'no' }),
      event(5, 'FROBNICATE', { type: 'TAILNET', property: 'NEW_THING' }),
    ];
    const d = (await (await start()).widget('changes', {}, integration())) as ChangesData;
    expect(d.changes.map((c) => c.what)).toEqual([
      'New thing was changed',
      'The role of Bob was changed',
      'Signed in to the admin console',
      'Auth key was added',
      'The key expiry of nas was turned off',
      'nas is now called nas-1',
      'The approved routes of nas were changed',
      'Access rules were changed',
    ]);
    expect(d.changes[1]).toMatchObject({ who: 'Amelie', failed: true, kind: 'person' });
    // What the rules say stays out.
    expect(JSON.stringify(d)).not.toMatch(/secret|example\.com/);
  });

  it('makes one line of what happened at once', async () => {
    ts.logs = [
      event(2, 'UPDATE', node('nas', 'KEY_EXPIRY_TIME')),
      event(2, 'UPDATE', node('nas', 'ACL_TAGS')),
      event(2, 'CREATE', node('nas')),
    ];
    expect(await said()).toEqual(['nas was added']);
  });

  it('leaves out Colony’s own tokens, but not those of others', async () => {
    const by = (id: string) => ({ actor: { type: 'OAUTH_CLIENT', id } });
    ts.logs = [
      event(2, 'CREATE', { type: 'API_KEY', name: 'Token' }, by('kTest11CNTRL')),
      event(3, 'CREATE', { type: 'API_KEY', name: 'Auth key' }, by('kOther')),
    ];
    expect(await said()).toEqual(['Auth key was added']);
  });

  it('can show only machines, and leave out who', async () => {
    ts.logs = [
      event(1, 'UPDATE', { type: 'TAILNET', property: 'DNS_CONFIG' }),
      event(2, 'DELETE', node('old')),
      event(3, 'CREATE', { type: 'USER', name: 'jo@example.com' }),
    ];
    expect(await said({ kinds: 'machines' })).toEqual(['old was removed']);
    const d = await (await start()).widget('changes', { people: false }, integration());
    expect(JSON.stringify(d)).not.toMatch(/Amelie|jo\b/);
    expect((await said())[2]).toBe('jo was added');
  });
});

describe('a credential that may only read machines', () => {
  it('works as before, and says what is missing', async () => {
    ts.refuse = ['/keys', '/logging'];
    const core = await start();
    const r = await test(core);
    expect(r.state).toBe('up');
    expect(r.reason).toContain('No auth keys: the credential lacks Keys › Auth Keys › Read.');
    expect(r.reason).toContain('No change history: the credential lacks Logs › Configuration');
    expect(await core.attention([integration()])).toEqual([]);
    expect(await core.widget('overview', {}, integration())).toMatchObject({ total: 2 });
    for (const id of ['keys', 'changes'])
      expect(await core.widget(id, {}, integration())).toMatchObject({
        note: expect.stringContaining('the credential lacks'),
      });
  });
});
