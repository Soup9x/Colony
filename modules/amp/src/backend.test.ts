import { readFileSync } from 'node:fs';
import type { Json, Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { uptimeSec, wait } from './amp.ts';
import module, { forget, type ServerData, type ServerDetail, type ServersData } from './backend.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const HOST = 'amp.lan:8080';
const PASSWORD = 'hunter22';

beforeEach(() => {
  forget();
  vi.useRealTimers();
  wait.everyMs = 1;
  wait.forMs = 50;
});

const panel = (config: Record<string, Json> = {}, password = PASSWORD): WidgetIntegration => ({
  id: 1,
  type: 'amp.panel',
  name: 'Basement',
  // As copied from the browser.
  config: { url: `http://${HOST}/#/Instances`, username: 'colony', ...config },
  secrets: { password },
});

const metric = (raw: number, max: number, pct = 0) => ({
  RawValue: raw,
  MaxValue: max,
  Percent: pct,
});
const instance = (id: string, name: string, state: number, users: number, over: object = {}) => ({
  InstanceID: id,
  InstanceName: `${name}01`,
  FriendlyName: name,
  Module: 'GenericModule',
  ModuleDisplayName: 'Valheim',
  AppState: state,
  Running: true,
  Suspended: false,
  AMPVersion: '2.6.0',
  DisplayImageSource: 'steam:892970',
  ApplicationEndpoints: [
    { DisplayName: 'Application Address', Endpoint: '0.0.0.0:2456', Uri: '' },
    { DisplayName: 'SFTP Server', Endpoint: '0.0.0.0:2224', Uri: '' },
  ],
  Metrics: {
    'CPU Usage': metric(12, 100, 12),
    'Memory Usage': metric(2048, 8192, 25),
    'Active Users': metric(users, 10, 20),
  },
  ...over,
});

const target = (instances: unknown[], over: object = {}) => ({
  FriendlyName: 'Local',
  IsRemote: false,
  State: 20,
  AvailableInstances: instances,
  ...over,
});
const FLEET = [
  target([
    { ...instance('ads', 'ADS', 20, 0), Module: 'ADS' },
    instance('a-1', 'Midgard', 20, 2),
    instance('b-2', 'Creative', 0, 0),
    instance('c-3', 'Asgard', 20, 0, { Running: false }),
  ]),
];

type Req = { path: string; server: string | null; method: string; body: Record<string, Json> };
/** An AMP that keeps sessions, and answers what `more` doesn't. */
function setup(fleet: unknown = FLEET, more: (r: Req) => unknown = () => undefined) {
  const seen: string[] = [];
  const live = new Set<string>();
  let n = 0;
  const core = createFakeCore(module, {
    manifest,
    integrationHosts: [HOST],
    http: (req) => {
      const path = new URL(req.url).pathname;
      const m = /^(?:\/API\/ADSModule\/Servers\/([^/]+))?\/API\/(.+)$/.exec(path)!;
      const r: Req = {
        path,
        server: m[1] ?? null,
        method: m[2]!,
        body: JSON.parse(String(req.body)) as Record<string, Json>,
      };
      seen.push(r.server ? `${r.server} ${r.method}` : r.method);
      const json = (v: unknown) => ({ body: JSON.stringify(v) });
      const own = more(r);
      if (own !== undefined) return json(own);
      if (r.method === 'Core/Login') {
        if (r.body.password !== PASSWORD) {
          return json({ success: false, result: 0, resultReason: 'Invalid' });
        }
        const sessionID = `s-${r.server}-${++n}`;
        live.add(sessionID);
        return json({ success: true, result: 10, sessionID });
      }
      const session = String(r.body.SESSIONID);
      const auth = Object.entries(req.headers ?? {}).find(([k]) => /^authorization$/i.test(k))?.[1];
      // A session is only good where it was made.
      if (
        !live.has(session) ||
        !session.startsWith(`s-${r.server}-`) ||
        auth !== `Bearer ${session}`
      )
        return json({
          Title: 'Unauthorized Access',
          Message: 'Requires the Session.Exists permission',
          StackTrace: '',
        });
      if (r.method === 'ADSModule/GetInstances') return json(fleet);
      if (r.method === 'Core/GetUserList') return json({ '1': 'Sam', '2': 'Alex' });
      if (r.method === 'Core/GetStatus') return json({ State: 0, Uptime: '1:02:03:04' });
      if (r.method === 'Core/Stop') return { body: '' };
      return json({ Status: true, Reason: '' });
    },
  });
  return { core, seen, live };
}

describe('the widgets', () => {
  it('shows servers, without AMP’s own panel', async () => {
    const { core } = setup();
    await core.start();
    const d = (await core.widget('servers', {}, [panel()])) as ServersData;
    expect(d.servers.map((s) => [s.name, s.state, s.players, s.maxPlayers, s.names])).toEqual([
      ['Midgard', 'running', 2, 10, ['Alex', 'Sam']],
      // Its state is from before AMP stopped running for it.
      ['Asgard', 'stopped', null, 10, null],
      ['Creative', 'stopped', null, 10, null],
    ]);
    expect(d.servers[0]!.art).toMatch(/\/apps\/892970\/header\.jpg$/);
    expect(JSON.stringify(d)).not.toMatch(/amp\.lan|hunter22|2456/);
  });

  it('leaves out names and stopped servers when told to, and doesn’t ask for the names', async () => {
    const { core, seen } = setup();
    await core.start();
    const d = (await core.widget('servers', { names: false, stopped: false }, [
      panel(),
    ])) as ServersData;
    expect(d).toMatchObject({ hidden: 2, servers: [{ name: 'Midgard', names: null }] });
    expect(seen).toEqual(['Core/Login', 'ADSModule/GetInstances']);
  });

  it('shows one server, by name', async () => {
    const { core } = setup();
    await core.start();
    const one = async (server?: string) =>
      (await core.widget('server', server ? { server } : {}, [panel()])) as ServerData;
    expect((await one('midgard')).server?.name).toBe('Midgard');
    expect(await one('Gone')).toMatchObject({ server: null, wanted: 'Gone' });
    expect(await one()).toMatchObject({ server: null, wanted: null });
    expect(await core.lookup('servers', 'valh')).toHaveLength(3);
    // What an automation needs to start or stop one.
    expect(await core.lookup('power', 'midg')).toEqual([
      { label: 'Midgard', detail: 'Valheim', value: { name: 'Midgard', server: 'a-1' } },
    ]);
  });

  it('has details with the address to join', async () => {
    const { core } = setup();
    await core.start();
    const detail = (config: Record<string, Json> = {}) =>
      core.widget('servers', {}, [panel(config)], { server: 'a-1', via: '1' });
    expect((await detail()) as ServerDetail).toMatchObject({
      addresses: ['amp.lan:2456'],
      uptimeSec: 93784,
      cpuPct: 12,
      memBytes: 2 ** 31,
      note: null,
      link: `http://${HOST}`,
    });
    expect(await detail({ playAddress: 'play.example.com' })).toMatchObject({
      addresses: ['play.example.com:2456'],
    });
  });

  it('reads uptimes', () => {
    expect([uptimeSec('0:00:01:05'), uptimeSec('00:01:05.1234567'), uptimeSec('?')]).toEqual([
      65,
      65,
      null,
    ]);
  });
});

describe('signing in', () => {
  it('signs in again when AMP ended the session', async () => {
    const { core, live, seen } = setup();
    await core.start();
    const test = () => core.integrationTest('panel', panel().config, panel().secrets);
    expect(await test()).toEqual({ state: 'up', reason: '3 servers, 1 on.' });
    live.clear();
    expect(await test()).toMatchObject({ state: 'up' });
    expect(seen.filter((s) => s === 'Core/Login')).toHaveLength(2);
  });

  it('doesn’t repeat a password AMP refused, but tries another', async () => {
    const { core, seen } = setup();
    await core.start();
    const test = (password: string) => core.integrationTest('panel', panel().config, { password });
    for (let i = 0; i < 4; i++) {
      const r = await test('wrong-one');
      expect(r).toMatchObject({
        state: 'down',
        reason: expect.stringMatching(/refused/) as string,
      });
      expect(r.reason).not.toContain('wrong-one');
    }
    expect(seen).toEqual(['Core/Login']);
    expect(await test(PASSWORD)).toMatchObject({ state: 'up' });
  });

  it('says so when the account needs two-factor sign-in', async () => {
    const { core } = setup(FLEET, (r) =>
      r.method === 'Core/Login' ? { success: false, result: 40 } : undefined,
    );
    await core.start();
    const r = await core.integrationTest('panel', panel().config, panel().secrets);
    expect(r.reason).toMatch(/two-factor/);
  });

  it('stops asking servers that refuse the account, and shows the rest', async () => {
    const many = [1, 2, 3, 4, 5].map((i) => instance(`s-${i}`, `S${i}`, 20, 1));
    const { core, seen } = setup([target(many)], (r) =>
      r.server && r.method === 'Core/Login' ? { success: false, result: 5 } : undefined,
    );
    await core.start();
    const read = () => core.widget('servers', {}, [panel()]) as Promise<ServersData>;
    expect((await read()).servers.map((s) => [s.players, s.names])).toEqual(
      many.map(() => [1, null]),
    );
    await read();
    expect(seen.filter((s) => /^s-\d Core\/Login/.test(s))).toHaveLength(2);
    expect(await core.widget('servers', {}, [panel()], { server: 's-1', via: '1' })).toMatchObject({
      note: expect.stringMatching(/role in AMP/) as string,
    });
  });

  it('says when the account sees no servers, or it isn’t AMP', async () => {
    const empty = setup([target([])]);
    await empty.core.start();
    expect(
      await empty.core.integrationTest('panel', panel().config, panel().secrets),
    ).toMatchObject({ state: 'degraded' });
    forget();
    const other = setup(FLEET, () => ({ hello: 'world' }));
    await other.core.start();
    expect(
      (await other.core.integrationTest('panel', panel().config, panel().secrets)).reason,
    ).toMatch(/not as AMP does/);
  });
});

describe('actions', () => {
  const run = (
    core: ReturnType<typeof setup>['core'],
    what: string,
    server: string,
    name: string,
  ) => core.action(what, 'integration:1', { server, name }, panel());

  it('stops and starts the game at the server itself', async () => {
    const { core, seen } = setup();
    await core.start();
    expect(await run(core, 'stop', 'a-1', 'Midgard')).toEqual({
      ok: true,
      message: 'Midgard is stopping.',
    });
    expect(seen.at(-1)).toBe('a-1 Core/Stop');
    expect(await run(core, 'start', 'b-2', 'Creative')).toMatchObject({ ok: true });
    expect(seen.at(-1)).toBe('b-2 Core/Start');
  });

  it('starts AMP for the server first when it isn’t running', async () => {
    let up = 0;
    const { core, seen } = setup(FLEET, (r) =>
      r.server === 'c-3' && up++ < 1 ? { Title: 'Error', Message: 'Not reachable' } : undefined,
    );
    await core.start();
    expect(await run(core, 'start', 'c-3', 'Asgard')).toMatchObject({ ok: true });
    expect(seen).toContain('ADSModule/StartInstance');
    expect(seen.at(-1)).toBe('c-3 Core/Start');
  });

  it('says so when AMP takes too long to load', async () => {
    const { core } = setup(FLEET, (r) =>
      r.server ? { Title: 'Error', Message: 'Not reachable' } : undefined,
    );
    await core.start();
    expect(await run(core, 'start', 'c-3', 'Asgard')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/still loading/) as string,
    });
  });

  it('restarts a failed server by starting it', async () => {
    const { core, seen } = setup([target([instance('a-1', 'Midgard', 100, 0)])]);
    await core.start();
    expect(await run(core, 'restart', 'a-1', 'Midgard')).toMatchObject({ ok: true });
    expect(seen).toContain('a-1 Core/Start');
    expect(seen).not.toContain('a-1 Core/Restart');
    expect(await run(core, 'stop', 'a-1', 'Midgard')).toMatchObject({ ok: false });
  });

  it('refuses what makes no sense, and passes on what AMP says', async () => {
    const { core, seen } = setup(FLEET, (r) =>
      r.method === 'Core/Restart'
        ? { Status: false, Reason: 'Busy' }
        : r.method === 'Core/Stop'
          ? { Title: 'Unauthorized Access', Message: 'Requires Core.AppManagement.StopApplication' }
          : undefined,
    );
    await core.start();
    expect(await run(core, 'stop', 'a-1', 'Other')).toMatchObject({ ok: false });
    expect(await run(core, 'stop', 'b-2', 'Creative')).toMatchObject({
      ok: false,
      message: 'Creative is stopped.',
    });
    expect(await run(core, 'start', 'a-1', 'Midgard')).toMatchObject({ ok: false });
    expect(seen.filter((s) => s.startsWith('a-1'))).toEqual([]);
    expect(await run(core, 'restart', 'a-1', 'Midgard')).toEqual({
      ok: false,
      message: 'AMP: Busy',
    });
    expect(await run(core, 'stop', 'a-1', 'Midgard')).toMatchObject({
      message: expect.stringMatching(/README/) as string,
    });
  });
});

it('lists what needs attention', async () => {
  const { core } = setup([
    target([instance('a-1', 'Midgard', 100, 0), instance('b-2', 'Creative', 80, 0)]),
    target([], { FriendlyName: 'Attic', IsRemote: true, State: 10 }),
  ]);
  await core.start();
  expect((await core.attention([panel()])).map((a) => [a.title, a.severity])).toEqual([
    ['AMP can’t reach Attic', 'critical'],
    ['Creative needs an answer in AMP', 'warning'],
    ['Midgard failed', 'critical'],
  ]);
});
