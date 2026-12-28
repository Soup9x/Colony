import { readFileSync } from 'node:fs';
import type { Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpRequest } from '@colony/sdk/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import module, { forget, type GuestData, type ListData, type OverviewData } from './backend.ts';
import type { GuestDetail } from './vms.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const GiB = 2 ** 30;
const SECRET = '11111111-2222-3333-4444-555555555555';
const HOST = 'pve.lan:8006';

beforeEach(forget);

const proxmox = (over: Partial<WidgetIntegration> = {}): WidgetIntegration => ({
  id: 1,
  type: 'vms.proxmox',
  name: 'Rack',
  // As copied from the browser.
  config: { url: `https://${HOST}/#v1:0:18:4`, tokenId: 'colony@pve!colony' },
  secrets: { tokenSecret: SECRET },
  ...over,
});

const node = (name: string, over: object = {}) => ({
  id: `node/${name}`,
  type: 'node',
  node: name,
  status: 'online',
  cpu: 0.25,
  maxcpu: 16,
  mem: 32 * GiB,
  maxmem: 64 * GiB,
  uptime: 1000,
  ...over,
});
const guest = (id: string, name: string, over: object = {}) => ({
  id,
  type: id.split('/')[0],
  vmid: Number(id.split('/')[1]),
  node: 'pve1',
  name,
  status: 'running',
  cpu: 0.5,
  maxcpu: 4,
  mem: 2 * GiB,
  maxmem: 8 * GiB,
  uptime: 500,
  template: 0,
  ...over,
});
const store = (name: string, on: string, over: object = {}) => ({
  id: `storage/${on}/${name}`,
  type: 'storage',
  storage: name,
  node: on,
  status: 'available',
  shared: 0,
  content: 'images,rootdir',
  disk: 10,
  maxdisk: 100,
  ...over,
});

const off = { status: 'stopped', cpu: 0, mem: 0, uptime: 0 };
const RACK = [
  node('pve1'),
  node('pve2'),
  guest('qemu/100', 'web', { tags: 'prod;public' }),
  guest('qemu/101', 'db', { cpu: 0.9, maxcpu: 8, mem: 6 * GiB }),
  guest('qemu/102', 'old', off),
  guest('lxc/200', 'dns', { node: 'pve2', cpu: 0.01 }),
  guest('qemu/900', 'debian-template', { ...off, template: 1 }),
  store('local', 'pve1', { content: 'iso,vztmpl', disk: 99 }),
  store('lvm', 'pve1'),
];

type Answer = { status?: number; body?: string };
const ok = (data: unknown): Answer => ({ body: JSON.stringify({ data }) });

/** A Proxmox that answers `resources` and whatever `more` adds (path below /api2/json). */
function setup(
  resources: unknown[] = RACK,
  more: (path: string, req: FakeHttpRequest) => Answer | undefined = () => undefined,
) {
  const seen: string[] = [];
  const core = createFakeCore(module, {
    manifest,
    integrationHosts: [HOST, 'other.lan:8006'],
    http: (req) => {
      const url = new URL(req.url);
      const path = url.pathname.replace('/api2/json', '') + url.search;
      seen.push(`${req.method ?? 'GET'} ${path}`);
      const auth = Object.entries(req.headers ?? {}).find(([k]) => /^authorization$/i.test(k))?.[1];
      if (auth !== `PVEAPIToken=colony@pve!colony=${SECRET}`) return { status: 401, body: '' };
      const own = more(path, req);
      if (own) return own;
      if (path === '/cluster/resources') return ok(resources);
      if (path === '/version') return ok({ version: '9.1.2' });
      if (path.endsWith('/config')) return ok({ ostype: 'l26' });
      return { status: 404, body: '{"data":null}' };
    },
  });
  return { core, seen };
}

describe('the widgets', () => {
  it('shows servers and guests, without templates', async () => {
    const { core } = setup();
    await core.start();
    const d = (await core.widget('overview', {}, [proxmox()])) as OverviewData;
    expect(d.guests.map((g) => [g.name, g.kind, g.host, g.state])).toEqual([
      ['db', 'vm', 'pve1', 'running'],
      ['dns', 'container', 'pve2', 'running'],
      ['old', 'vm', 'pve1', 'stopped'],
      ['web', 'vm', 'pve1', 'running'],
    ]);
    expect(d.guests[3]).toMatchObject({ cpuPct: 50, cpus: 4, tags: ['prod', 'public'], via: 1 });
    // A stopped one has no load, rather than none.
    expect(d.guests[2]).toMatchObject({ cpuPct: null, memBytes: null, uptimeSec: null });
    expect(d.hosts[0]).toMatchObject({ name: 'pve1', cpuPct: 25, cores: 16, online: true });
    expect(d.problems).toEqual([]);
  });

  it('never sends the token or its address to a board', async () => {
    const { core } = setup();
    await core.start();
    for (const w of ['overview', 'list', 'guest']) {
      const d = JSON.stringify(await core.widget(w, { vm: 'web (100)' }, [proxmox()]));
      expect(d).not.toContain(SECRET);
      expect(d).not.toContain(HOST);
    }
  });

  it('narrows and orders the cards', async () => {
    const { core } = setup();
    await core.start();
    const list = async (options: Record<string, string | boolean>) => {
      const d = (await core.widget('list', options, [proxmox()])) as ListData;
      return [d.guests.map((g) => g.name).join(' '), d.hidden];
    };
    expect(await list({})).toEqual(['db dns old web', 0]);
    expect(await list({ stopped: false })).toEqual(['db dns web', 1]);
    expect(await list({ host: 'PVE2' })).toEqual(['dns', 0]);
    expect(await list({ show: 'vm', sort: 'cpu' })).toEqual(['db web old', 0]);
    await expect(core.widget('list', { host: 'pve9' }, [proxmox()])).rejects.toThrow(
      'There is no server pve9. There is pve1, pve2.',
    );
  });

  it('finds one by number after a rename, and by name among equal numbers', async () => {
    const { core } = setup(RACK, (path) =>
      path.includes('/rrddata?timeframe=hour')
        ? ok([
            { time: 120, cpu: 0.2, mem: 5 },
            { time: 60, cpu: 0.1 },
          ])
        : undefined,
    );
    await core.start();
    const both = [
      proxmox(),
      proxmox({
        id: 2,
        name: 'Shed',
        config: { url: 'https://other.lan:8006', tokenId: 'colony@pve!colony' },
      }),
    ];
    const one = async (vm: string) => (await core.widget('guest', { vm }, both)) as GuestData;
    expect((await one('website (100)')).guest).toMatchObject({ name: 'web', via: 1 });
    expect((await one('100')).guest?.name).toBe('web');
    expect((await one('DNS')).guest?.name).toBe('dns');
    expect(await one('gone (555)')).toMatchObject({ guest: null, wanted: 'gone (555)' });
    expect((await one('100')).history).toEqual({ x: [60, 120], cpu: [10, 20], mem: [null, 5] });
  });

  it('keeps showing the servers that answer', async () => {
    const { core } = setup();
    await core.start();
    const bad = proxmox({ id: 2, name: 'Attic', secrets: { tokenSecret: 'wrong-secret' } });
    const d = (await core.widget('overview', {}, [bad, proxmox()])) as OverviewData;
    expect(d.guests).toHaveLength(4);
    expect(d.warnings).toEqual(['Attic: Proxmox refused the API token. Check its ID and secret.']);
    await expect(core.widget('overview', {}, [bad])).rejects.toThrow('refused the API token');
    await expect(core.widget('overview', {}, [])).rejects.toThrow('Admin → Integrations');
  });

  it('asks Proxmox once for widgets that refresh together', async () => {
    const { core, seen } = setup();
    await core.start();
    await Promise.all([
      core.widget('list', {}, [proxmox()]),
      core.widget('overview', {}, [proxmox()]),
    ]);
    expect(seen.filter((s) => s === 'GET /cluster/resources')).toHaveLength(1);
  });

  it('offers names in the settings once it has seen them', async () => {
    const { core } = setup();
    await core.start();
    await core.widget('list', {}, [proxmox()]);
    expect(await core.lookup('hosts', 'pve')).toEqual([
      { label: 'pve1', value: { host: 'pve1' } },
      { label: 'pve2', value: { host: 'pve2' } },
    ]);
    expect(await core.lookup('guests', 'we')).toEqual([
      { label: 'web', detail: '100 on pve1', value: { vm: 'web (100)' } },
    ]);
    // What an automation needs to start or stop one.
    expect(await core.lookup('power', 'we')).toEqual([
      { label: 'web', detail: '100 on pve1', value: { name: 'web', vm: 'qemu/100' } },
    ]);
  });
});

describe('details', () => {
  const load = { vm: 'qemu/100', via: '1', range: '24h' };

  it('has the system, addresses, snapshots and history', async () => {
    const { core, seen } = setup(RACK, (path) => {
      if (path.endsWith('/config')) return ok({ ostype: 'win11', onboot: 1 });
      if (path.endsWith('/agent/network-get-interfaces')) {
        const ip = (a: string) => ({ 'ip-address': a });
        return ok({
          result: [
            { name: 'lo', 'ip-addresses': [ip('127.0.0.1')] },
            { name: 'eth0', 'ip-addresses': [ip('fe80::1'), ip('fd00::5'), ip('192.168.1.5')] },
            { name: 'docker0', 'ip-addresses': [ip('172.17.0.1')] },
          ],
        });
      }
      if (path.endsWith('/snapshot')) {
        return ok([{ name: 'before', snaptime: 1_700_000_000 }, { name: 'current' }]);
      }
      if (path.includes('/rrddata')) return ok([{ time: 60, cpu: 0.1, mem: 5 }]);
      return undefined;
    });
    await core.start();
    const d = (await core.widget('list', {}, [proxmox()], load)) as GuestDetail;
    expect(d).toMatchObject({
      guest: { name: 'web', via: 1 },
      startsWithHost: true,
      addresses: ['192.168.1.5', 'fd00::5'],
      snapshots: { count: 1, latest: '2023-11-14T22:13:20.000Z' },
      history: { x: [60], cpu: [10], mem: [5] },
      link: `https://${HOST}/#v1:0:=qemu%2F100`,
    });
    expect(d.os).toContain('Windows 11');
    expect(seen).toContain('GET /nodes/pve1/qemu/100/rrddata?timeframe=day&cf=AVERAGE');
  });

  it('leaves out what the token may not see', async () => {
    const { core } = setup(RACK, (path) =>
      path.startsWith('/nodes/') ? { status: 403, body: '{"data":null}' } : undefined,
    );
    await core.start();
    expect(await core.widget('list', {}, [proxmox()], load)).toMatchObject({
      os: null,
      addresses: [],
      snapshots: null,
      history: { x: [] },
    });
    const gone = { ...load, vm: 'qemu/1/../../access' };
    expect(await core.widget('list', {}, [proxmox()], gone)).toBeNull();
  });
});

describe('needs attention', () => {
  const titles = async (resources: unknown[], onboot: string[] = []) => {
    const { core } = setup(resources, (path) =>
      path.endsWith('/config')
        ? ok({ onboot: onboot.some((o) => path.includes(o)) ? 1 : 0 })
        : undefined,
    );
    await core.start();
    return (await core.attention([proxmox()])).map((a) => [a.severity, a.title]);
  };

  it('tells a stopped one that should run from one that is just off', async () => {
    const two = [node('pve1'), guest('qemu/1', 'spare', off), guest('qemu/2', 'mail', off)];
    expect(await titles(two, ['qemu/2'])).toEqual([['warning', 'mail is stopped']]);
  });

  it('says nothing about one that is being backed up', async () => {
    const one = [node('pve1'), guest('qemu/2', 'mail', { ...off, lock: 'backup' })];
    expect(await titles(one, ['qemu/2'])).toEqual([]);
  });

  it('lists offline servers once, crashes and full storage', async () => {
    expect(
      await titles(
        [
          node('pve1'),
          node('pve2', { status: 'offline' }),
          guest('qemu/1', 'files', { status: 'io-error' }),
          guest('qemu/2', 'cam', { node: 'pve2', status: 'unknown' }),
          store('ceph', 'pve1', { shared: 1, disk: 91 }),
          store('ceph', 'pve2', { shared: 1, disk: 91 }),
          store('lvm', 'pve1', { disk: 98 }),
        ],
        ['qemu'],
      ),
    ).toEqual([
      ['critical', 'pve2 is offline'],
      ['critical', 'files is halted by a disk error'],
      ['critical', 'Storage lvm on pve1 is 98% full'],
      ['warning', 'Storage ceph is 91% full'],
    ]);
  });
});

describe('start, shut down and restart', () => {
  const run = async (
    action: string,
    params: { vm: string; name: string },
    more: Parameters<typeof setup>[1] = () => undefined,
    resources: unknown[] = RACK,
  ) => {
    const { core, seen } = setup(resources, more);
    await core.start();
    const r = await core.action(action, 'integration:1', params, proxmox());
    return { r, posts: seen.filter((s) => s.startsWith('POST')) };
  };
  const UPID = 'UPID:pve1:0001:0002:0003:qmstart:102:colony@pve!colony:';
  const task =
    (exitstatus: string): Parameters<typeof setup>[1] =>
    (path, req) => {
      if (req.method === 'POST') return ok(UPID);
      return path.includes('/tasks/') ? ok({ status: 'stopped', exitstatus }) : undefined;
    };

  it('starts one and says when it runs', async () => {
    const { r, posts } = await run('start', { vm: 'qemu/102', name: 'old' }, task('OK'));
    expect(r).toEqual({ ok: true, message: 'old started.' });
    expect(posts).toEqual(['POST /nodes/pve1/qemu/102/status/start']);
  });

  it('passes on why a start failed', async () => {
    const { r } = await run('start', { vm: 'qemu/102', name: 'old' }, task('no space left'));
    expect(r).toEqual({ ok: false, message: 'Proxmox says: no space left' });
  });

  it('restarts a container', async () => {
    const { r, posts } = await run('restart', { vm: 'lxc/200', name: 'dns' }, task('OK'));
    expect(r).toMatchObject({ ok: true });
    expect(posts).toEqual(['POST /nodes/pve2/lxc/200/status/reboot']);
  });

  it('does nothing when it is another one, busy, or already so', async () => {
    for (const [action, vm, name, message] of [
      ['shutdown', 'qemu/100', 'blog', 'qemu/100 is web now. Nothing was done.'],
      ['shutdown', 'qemu/102', 'old', 'old is stopped.'],
      ['start', 'qemu/100', 'web', 'web is running.'],
      ['shutdown', 'qemu/555', 'web', 'Rack has no qemu/555.'],
      ['shutdown', '../../access', 'web', 'Rack has no ../../access.'],
    ] as const) {
      forget();
      const { r, posts } = await run(action, { vm, name });
      expect(r).toEqual({ ok: false, message });
      expect(posts).toEqual([]);
    }
    forget();
    const locked = [node('pve1'), guest('qemu/1', 'a', { lock: 'backup' })];
    const { r } = await run('shutdown', { vm: 'qemu/1', name: 'a' }, undefined, locked);
    expect(r).toMatchObject({ message: 'a is backing up. Try again when that is done.' });
  });

  it('explains a token that may only look', async () => {
    const { r } = await run('shutdown', { vm: 'qemu/100', name: 'web' }, (_p, req) =>
      req.method === 'POST' ? { status: 403, body: '{"data":null}' } : undefined,
    );
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('VM.PowerMgmt') });
  });
});

describe('testing the connection', () => {
  const check = async (
    core: ReturnType<typeof setup>['core'],
    config: Record<string, string> = {},
  ) => {
    await core.start();
    const i = proxmox();
    return core.integrationTest(
      'proxmox',
      { ...(i.config as Record<string, string>), ...config },
      i.secrets,
    );
  };

  it('says what is there', async () => {
    expect(await check(setup().core)).toEqual({
      state: 'up',
      reason: 'Proxmox VE 9.1.2: 2 servers, 3 virtual machines, 1 container.',
    });
  });

  it('notices a token without rights', async () => {
    const bare = [{ id: 'node/pve1', type: 'node', node: 'pve1', status: 'online' }];
    expect(await check(setup(bare).core)).toMatchObject({
      state: 'degraded',
      reason: expect.stringContaining('PVEAuditor'),
    });
  });

  it('explains wrong addresses and tokens', async () => {
    expect(await check(setup().core, { tokenId: 'root' })).toMatchObject({ state: 'down' });
    const page = setup([], () => ({ body: '<html>' }));
    expect(await check(page.core)).toEqual({
      state: 'down',
      reason: 'There is no Proxmox API at this address.',
    });
  });

  it('explains certificates, and keeps the secret out of errors', async () => {
    const failing = (message: string) =>
      createFakeCore(module, {
        manifest,
        integrationHosts: [HOST],
        http: () => {
          throw new Error(message);
        },
      });
    const reasonOf = async (message: string) => {
      forget();
      return (await check(failing(message))).reason;
    };
    expect(await reasonOf('SELF_SIGNED_CERT_IN_CHAIN')).toContain('pve-root-ca.pem');
    expect(await reasonOf('ERR_TLS_CERT_ALTNAME_INVALID')).toContain('another name');
    expect(await reasonOf(`boom ${SECRET}`)).toBe('Proxmox did not answer: boom …');
  });
});
