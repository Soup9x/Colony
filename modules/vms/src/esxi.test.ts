import { readFileSync } from 'node:fs';
import type { Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import module, { forget, type GuestData, type OverviewData } from './backend.ts';
import type { GuestDetail } from './vms.ts';
import { all, at, escape, parse, textAt } from './xml.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const HOST = 'esxi.lan';
const PASSWORD = 'p<a&ss';

beforeEach(forget);

const esxi = (over: Partial<WidgetIntegration> = {}): WidgetIntegration => ({
  id: 1,
  type: 'vms.esxi',
  name: 'Lab',
  // As copied from the browser.
  config: { url: `https://${HOST}/ui/#/host`, username: 'colony' },
  secrets: { password: PASSWORD },
  ...over,
});

type Props = Record<string, string | number | boolean>;
const object = (type: string, id: string, props: Props) =>
  `<objects><obj type="${type}">${id}</obj>${Object.entries(props)
    .map(([k, v]) => `<propSet><name>${k}</name><val>${v}</val></propSet>`)
    .join('')}</objects>`;

const host = (over: Props = {}) =>
  object('HostSystem', 'ha-host', {
    name: 'esxi.lan',
    'runtime.connectionState': 'connected',
    'summary.hardware.cpuMhz': 2000,
    'summary.hardware.numCpuCores': 8,
    'summary.hardware.memorySize': 64 * 2 ** 30,
    'summary.quickStats.overallCpuUsage': 4000,
    'summary.quickStats.overallMemoryUsage': 32 * 1024,
    'summary.quickStats.uptime': 1000,
    'configManager.autoStartManager': 'ha-autostart-mgr',
    ...over,
  });
const vm = (id: number, name: string, over: Props = {}) =>
  object('VirtualMachine', String(id), {
    name,
    'runtime.powerState': 'poweredOn',
    'runtime.connectionState': 'connected',
    'runtime.host': 'ha-host',
    'runtime.maxCpuUsage': 4000,
    'summary.config.template': false,
    'summary.config.numCpu': 2,
    'summary.config.memorySizeMB': 4096,
    'summary.quickStats.overallCpuUsage': 1000,
    'summary.quickStats.guestMemoryUsage': 1024,
    'summary.quickStats.uptimeSeconds': 500,
    ...over,
  });
const store = (name: string, free: number) =>
  object('Datastore', name, {
    name,
    'summary.capacity': 100,
    'summary.freeSpace': free,
    'summary.accessible': true,
  });
const off = { 'runtime.powerState': 'poweredOff' };

const LAB = [host(), vm(1, 'web'), vm(2, 'mail', off), vm(3, 'spare', off), store('ssd', 50)];

const envelope = (body: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body>${body}</soapenv:Body></soapenv:Envelope>`;
const fault = (kind: string, text = 'It failed.') => ({
  status: 500,
  body: envelope(
    `<soapenv:Fault><faultcode>ServerFaultCode</faultcode><faultstring>${text}</faultstring><detail><${kind}Fault xmlns="urn:vim25" xsi:type="${kind}"/></detail></soapenv:Fault>`,
  ),
});

const AUTOSTART = `<objects><obj type="HostAutoStartManager">ha-autostart-mgr</obj><propSet><name>config</name><val xsi:type="HostAutoStartManagerConfig"><defaults><enabled>true</enabled></defaults><powerInfo><key type="VirtualMachine">2</key><startOrder>1</startOrder><startAction>powerOn</startAction></powerInfo></val></propSet></objects>`;
const COUNTERS = `<objects><obj type="PerformanceManager">ha-perfmgr</obj><propSet><name>perfCounter</name><val>${[
  [1, 'cpu', 'maximum'],
  [2, 'cpu', 'average'],
  [24, 'mem', 'average'],
]
  .map(
    ([key, group, rollup]) =>
      `<PerfCounterInfo><key>${key}</key><nameInfo><key>usage</key></nameInfo><groupInfo><key>${group}</key></groupInfo><rollupType>${rollup}</rollupType></PerfCounterInfo>`,
  )
  .join('')}</val></propSet></objects>`;
const DETAIL = object('VirtualMachine', '1', {
  'summary.config.guestFullName': 'Debian GNU/Linux 12 (64-bit)',
  'guest.ipAddress': '192.168.1.5',
  'guest.net':
    '<GuestNicInfo><network>VM Network</network><ipAddress>192.168.1.5</ipAddress><ipAddress>fe80::1</ipAddress><ipAddress>fd00::5</ipAddress></GuestNicInfo><GuestNicInfo><ipAddress>172.17.0.1</ipAddress></GuestNicInfo>',
  snapshot:
    '<rootSnapshotList><createTime>2026-01-01T00:00:00Z</createTime><childSnapshotList><createTime>2026-02-01T00:00:00Z</createTime></childSnapshotList></rootSnapshotList>',
});
const PERF =
  '<sampleInfoCSV>20,2026-01-01T00:00:40Z,20,2026-01-01T00:00:20Z</sampleInfoCSV><value><id><counterId>2</counterId></id><value>5000,2500</value></value><value><id><counterId>24</counterId></id><value>-1,1000</value></value>';

/** An ESXi host with these objects; `more` answers some calls in its own way. */
function setup(
  objects: string[] = LAB,
  more: (method: string, body: string) => ReturnType<typeof fault> | string | undefined = () =>
    undefined,
) {
  const seen: string[] = [];
  const live = new Set<string>();
  const core = createFakeCore(module, {
    manifest,
    integrationHosts: [HOST],
    http: (req) => {
      const text = String(req.body);
      const call = at(parse(text), 'Envelope', 'Body')!.kids[0]!;
      const method = call.name;
      seen.push(method);
      const answer = (inner: string, headers = {}) => ({
        headers,
        body: envelope(`<${method}Response xmlns="urn:vim25">${inner}</${method}Response>`),
      });
      const own = more(method, text);
      if (own !== undefined) return typeof own === 'string' ? answer(own) : own;
      if (method === 'RetrieveServiceContent') {
        return answer(
          '<returnval><rootFolder type="Folder">ha-folder-root</rootFolder><propertyCollector type="PropertyCollector">ha-property-collector</propertyCollector><viewManager type="ViewManager">ViewManager</viewManager><about><name>VMware ESXi</name><version>8.0.3</version><apiType>HostAgent</apiType></about><sessionManager type="SessionManager">ha-sessionmgr</sessionManager><perfManager type="PerformanceManager">ha-perfmgr</perfManager></returnval>',
        );
      }
      if (method === 'Login') {
        if (textAt(call, 'password') !== PASSWORD) return fault('InvalidLogin');
        const cookie = `vmware_soap_session="${live.size}"`;
        live.add(cookie);
        return answer('', { 'set-cookie': `${cookie}; Path=/; HttpOnly; Secure;` });
      }
      if (!live.has(req.headers?.cookie ?? '')) return fault('NotAuthenticated');
      if (method === 'CreateContainerView') {
        return answer('<returnval type="ContainerView">view-1</returnval>');
      }
      if (method === 'QueryPerf') return answer(`<returnval>${PERF}</returnval>`);
      if (method === 'PowerOnVM_Task') return answer('<returnval type="Task">task-1</returnval>');
      if (method === 'RetrievePropertiesEx') {
        const type = textAt(at(call, 'specSet'), 'objectSet', 'obj');
        const result =
          type === 'view-1'
            ? objects.join('')
            : type === 'ha-autostart-mgr'
              ? AUTOSTART
              : type === 'ha-perfmgr'
                ? COUNTERS
                : type === 'task-1'
                  ? object('Task', 'task-1', { 'info.state': 'success' })
                  : DETAIL;
        return answer(`<returnval>${result}</returnval>`);
      }
      return answer('');
    },
  });
  return { core, seen, expire: () => live.clear() };
}

const overview = (core: ReturnType<typeof setup>['core'], i = esxi()) =>
  core.widget('overview', {}, [i]) as Promise<OverviewData>;

describe('the widgets', () => {
  it('shows the host and its virtual machines', async () => {
    const { core } = setup([...LAB, vm(9, 'golden', { 'summary.config.template': true })]);
    await core.start();
    const d = await overview(core);
    expect(d.hosts).toMatchObject([
      { name: 'esxi.lan', online: true, cpuPct: 25, cores: 8, memBytes: 32 * 2 ** 30 },
    ]);
    expect(d.guests.map((g) => [g.name, g.state])).toEqual([
      ['mail', 'stopped'],
      ['spare', 'stopped'],
      ['web', 'running'],
    ]);
    expect(d.guests[2]).toMatchObject({ cpuPct: 25, cpus: 2, memBytes: 2 ** 30, via: 1 });
    expect(d.guests[0]).toMatchObject({ cpuPct: null, memBytes: null, uptimeSec: null });
    expect(JSON.stringify(d)).not.toContain(PASSWORD);
  });

  it('names a host that never got a name after its address, and decodes names', async () => {
    const { core } = setup([host({ name: 'localhost.localdomain' }), vm(1, 'a%2fb &amp; c')]);
    await core.start();
    const d = await overview(core);
    expect(d.guests[0]).toMatchObject({ name: 'a/b & c', host: HOST });
  });

  it('finds one that was registered again, by its name', async () => {
    const { core } = setup();
    await core.start();
    const d = (await core.widget('guest', { vm: 'web (77)' }, [esxi()])) as GuestData;
    expect(d.guest?.id).toBe('vm/1');
  });

  it('reads an answer that comes in parts', async () => {
    const { core } = setup(LAB, (method, body) => {
      if (method === 'ContinueRetrievePropertiesEx')
        return `<returnval>${vm(2, 'two')}</returnval>`;
      return method === 'RetrievePropertiesEx' && body.includes('view-1')
        ? `<returnval><token>1</token>${host()}${vm(1, 'one')}</returnval>`
        : undefined;
    });
    await core.start();
    expect((await overview(core)).guests.map((g) => g.name)).toEqual(['one', 'two']);
  });
});

describe('needs attention', () => {
  it('lists what is halted, full, or stopped although it starts with the host', async () => {
    const { core } = setup([
      host(),
      vm(1, 'db', { 'runtime.question': '<id>1</id><text>No space left</text>' }),
      vm(2, 'mail', off),
      vm(3, 'spare', off),
      vm(4, 'lost', { 'runtime.connectionState': 'inaccessible' }),
      store('ssd', 2),
    ]);
    await core.start();
    expect((await core.attention([esxi()])).map((a) => a.title)).toEqual([
      'db is halted, waiting for an answer in ESXi',
      'lost is missing its files',
      'Storage ssd is 98% full',
      'mail is stopped',
    ]);
  });
});

describe('details', () => {
  it('has the system, addresses, snapshots and history', async () => {
    const { core } = setup();
    await core.start();
    const params = { vm: 'vm/1', via: '1', range: '1h' };
    const d = (await core.widget('list', {}, [esxi()], params)) as GuestDetail;
    expect(d).toMatchObject({
      platform: 'ESXi',
      os: 'Debian GNU/Linux 12 (64-bit)',
      startsWithHost: false,
      addresses: ['192.168.1.5', 'fd00::5'],
      snapshots: { count: 2, latest: '2026-02-01T00:00:00.000Z' },
      ranges: ['1h', '24h'],
      link: `https://${HOST}/ui/#/host/vms/1`,
    });
    // In order of time; -1 is "no reading".
    const t = Date.parse('2026-01-01T00:00:20Z') / 1000;
    expect(d.history).toEqual({ x: [t, t + 20], cpu: [25, 50], mem: [0.1 * 4 * 2 ** 30, null] });
  });
});

describe('the login', () => {
  it('is kept, and renewed when the host has dropped it', async () => {
    const { core, seen, expire } = setup();
    await core.start();
    const test = () => core.integrationTest('esxi', esxi().config as never, esxi().secrets);
    expect(await test()).toEqual({
      state: 'up',
      reason: 'VMware ESXi 8.0.3: 1 server, 3 virtual machines.',
    });
    await test();
    expect(seen.filter((m) => m === 'Login')).toHaveLength(1);
    expire();
    expect(await test()).toMatchObject({ state: 'up' });
    expect(seen.filter((m) => m === 'Login')).toHaveLength(2);
  });

  it('does not lock the account by trying a refused password again and again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { core, seen } = setup();
      await core.start();
      const bad = esxi({ secrets: { password: 'old-password' } });
      const logins = () => seen.filter((m) => m === 'Login').length;
      for (let i = 0; i < 5; i++) {
        await expect(overview(core, bad)).rejects.toThrow('refused the user name or password');
        await core.integrationTest('esxi', bad.config as never, bad.secrets);
      }
      expect(logins()).toBe(1);
      // Another password is another try.
      await overview(core);
      expect(logins()).toBe(2);
      vi.advanceTimersByTime(3_600_000);
      await expect(overview(core, bad)).rejects.toThrow('refused');
      expect(logins()).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('explains an address without ESXi, and an account that sees nothing', async () => {
    const page = createFakeCore(module, {
      manifest,
      integrationHosts: [HOST],
      http: () => ({ status: 200, body: '<!DOCTYPE html><html><body>Hi</body></html>' }),
    });
    await page.start();
    expect(await page.integrationTest('esxi', esxi().config as never, esxi().secrets)).toEqual({
      state: 'down',
      reason: 'There is no ESXi host at this address.',
    });
    forget();
    const { core } = setup([]);
    await core.start();
    expect(
      await core.integrationTest('esxi', esxi().config as never, esxi().secrets),
    ).toMatchObject({ state: 'degraded', reason: expect.stringContaining('Read-only') });
  });
});

describe('start, shut down and restart', () => {
  const run = async (action: string, id: string, name: string, kind?: string) => {
    const { core, seen } = setup(LAB, (method) =>
      kind && /^(PowerOnVM_Task|ShutdownGuest|RebootGuest)$/.test(method) ? fault(kind) : undefined,
    );
    await core.start();
    return { r: await core.action(action, 'integration:1', { vm: id, name }, esxi()), seen };
  };

  it('starts one, and asks VMware Tools for the rest', async () => {
    const start = await run('start', 'vm/2', 'mail');
    expect(start.r).toEqual({ ok: true, message: 'mail started.' });
    expect(start.seen).toContain('PowerOnVM_Task');
    forget();
    const stop = await run('shutdown', 'vm/1', 'web');
    expect(stop.r).toEqual({ ok: true, message: 'web is shutting down.' });
    expect(stop.seen).toContain('ShutdownGuest');
  });

  it.each([
    ['RestrictedVersion', 'free ESXi license'],
    ['NoPermission', 'Virtual machine › Interaction'],
    ['ToolsUnavailable', 'VMware Tools'],
    ['InvalidPowerState', 'ESXi says: It failed.'],
  ])('explains %s', async (kind, says) => {
    const { r } = await run('shutdown', 'vm/1', 'web', kind);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining(says) });
  });
});

describe('xml', () => {
  it('reads what vSphere sends', () => {
    const doc = parse(
      '<?xml version="1.0"?><!-- a > b --><s:a x="1 &gt; 0"><b>&lt;&#233;&amp;amp;&#x41;</b><b/><c><![CDATA[<raw>]]></c></s:a>',
    );
    const a = at(doc, 'a');
    expect(a?.attrs.x).toBe('1 > 0');
    expect(all(a, 'b').map((b) => b.text)).toEqual(['<é&amp;A', '']);
    expect(textAt(a, 'c')).toBe('<raw>');
    expect(textAt(parse(`<a>${escape(PASSWORD)}</a>`), 'a')).toBe(PASSWORD);
  });

  it('gives something for anything', () => {
    for (const s of ['', '<', '<a', '<a><b></a>', '</a>', 'text', '<a b="']) {
      expect(at(parse(s), 'zzz')).toBeNull();
    }
  });
});
