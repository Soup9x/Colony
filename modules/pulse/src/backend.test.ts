import { readFileSync } from 'node:fs';
import type { Json, Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import module, { type MonitorData, type PageData } from './backend.ts';
import {
  barOf,
  blocksOf,
  describeUrl,
  dueNotice,
  fieldsOf,
  NEW_HEALTH,
  newId,
  parseUrl,
  PAUSES,
  percent,
  REPEATS,
  schemeOf,
  step,
  uptimeOf,
  urlOf,
} from './monitors.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

/** A core whose clock starts 20 minutes ago and moves a minute per tick. */
function setup(settings: Record<string, Json> = {}) {
  let clock = Date.now() - 20 * 60_000;
  const down = new Set<string>();
  const cannot = new Set<string>();
  const core = createFakeCore(module, {
    manifest,
    settings,
    now: () => clock,
    checks: (url) =>
      down.has(url)
        ? { state: 'down', httpStatus: null, responseMs: null, reason: 'Connection refused' }
        : cannot.has(url)
          ? { state: 'unknown', httpStatus: null, responseMs: null, reason: 'Not allowed to ping' }
          : { state: 'up', responseMs: 40 },
  });
  const tick = async (times = 1) => {
    for (let i = 0; i < times; i++) {
      clock += 60_000;
      if (vi.isFakeTimers()) vi.setSystemTime(clock);
      await core.runSchedules('tick');
    }
  };
  /** A minute passes without a tick. */
  const wait = () => void (clock += 60_000);
  return { core, down, cannot, tick, wait };
}

const page = (core: ReturnType<typeof setup>['core']) => core.page('overview') as Promise<PageData>;

describe('pulse', () => {
  it('adds monitors, tidying the address, and refuses what it cannot check', async () => {
    const { core } = setup();
    await core.start();
    expect(
      await core.action('add', null, { name: 'Photos', url: 'photos.lan:2283' }),
    ).toMatchObject({ ok: true, data: { id: 'photos' } });
    expect(
      await core.action('add', null, { name: 'Photos', url: 'https://photos.example.com' }),
    ).toMatchObject({
      ok: true,
      data: { id: 'photos-2' },
    });
    for (const url of ['ftp://nas.lan', 'https://me:secret@nas.lan', 'http://']) {
      expect(await core.action('add', null, { name: 'Bad', url })).toMatchObject({ ok: false });
    }
    const p = await page(core);
    expect(p.monitors.map((m) => [m.id, m.url, m.state])).toEqual([
      ['photos', 'http://photos.lan:2283/', 'unknown'],
      ['photos-2', 'https://photos.example.com/', 'unknown'],
    ]);
    expect([...core.checks.keys()]).toEqual(['m:photos', 'm:photos-2']);
    expect((await core.lookup('monitors', 'example')).map((x) => x.value)).toEqual([
      { monitor: 'photos-2' },
    ]);
  });

  it('goes down after two failed checks, recovers at the first good one, and says so once', async () => {
    const { core, down, tick } = setup();
    await core.start();
    await core.action('add', null, { name: 'Wiki', url: 'http://wiki.lan' });
    await tick(2);
    expect(core.statuses).toEqual([{ subject: 'pulse:wiki', state: 'up' }]);
    expect(core.published).toEqual([]);

    down.add('http://wiki.lan/');
    await tick();
    expect(core.published).toEqual([]); // one miss isn't an outage
    await tick(3);
    expect(core.published.map((e) => [e.type, e.subject])).toEqual([
      ['monitor.down', 'pulse:wiki'],
    ]);
    expect(core.statuses.at(-1)).toEqual({
      subject: 'pulse:wiki',
      state: 'down',
      reason: 'Wiki: Connection refused',
    });
    expect(core.notifications).toHaveLength(1);
    expect(core.notifications[0]).toMatchObject({ title: 'Wiki is down', severity: 'critical' });
    expect(await core.attention()).toMatchObject([
      { title: 'Wiki is down', subject: 'pulse:wiki', href: '/m/pulse/overview' },
    ]);
    let p = await page(core);
    expect(p.incidents).toMatchObject([
      { monitorId: 'wiki', to: null, reason: 'Connection refused' },
    ]);
    expect(p.monitors[0]).toMatchObject({ state: 'down', reason: 'Connection refused' });

    down.clear();
    await tick(2);
    expect(await core.attention()).toEqual([]);
    expect(core.published.map((e) => e.type)).toEqual(['monitor.down', 'monitor.recovered']);
    expect((core.published[1]!.payload as { downForSec: number }).downForSec).toBe(240);
    expect(core.notifications.map((n) => n.title)).toEqual(['Wiki is down', 'Wiki is up again']);
    expect(core.statuses.map((s) => s.state)).toEqual(['up', 'down', 'up']);
    p = await page(core);
    expect(p.incidents[0]!.to).not.toBeNull();

    // Every check is in the metrics, good or bad.
    const ups = core.metrics.filter((m) => m.key === 'pulse.up');
    expect(ups.map((m) => m.value)).toEqual([1, 1, 0, 0, 0, 0, 1, 1]);
    expect(ups.every((m) => m.tags?.monitor === 'wiki')).toBe(true);
    expect(core.metrics.filter((m) => m.key === 'pulse.response_ms')).toHaveLength(4);
  });

  it('looks names up at the DNS servers from the settings', async () => {
    const { core, tick } = setup({ dnsServer: ' 192.168.1.2,192.168.1.3 ' });
    await core.start();
    await core.action('add', null, { name: 'Wiki', url: 'http://wiki.lan' });
    expect(core.checks.get('m:wiki')).toMatchObject({ dnsServer: '192.168.1.2, 192.168.1.3' });
    await tick();
    expect(core.checks.get('m:wiki')).toMatchObject({ dnsServer: '192.168.1.2, 192.168.1.3' });
    expect(await page(core)).toMatchObject({
      dnsServer: '192.168.1.2, 192.168.1.3',
      dnsInvalid: false,
    });
  });

  it('keeps checking with the usual DNS when the setting is empty or no address', async () => {
    for (const [dnsServer, dnsInvalid] of [
      ['', false],
      ['fd00::1::2', true],
    ] as const) {
      const { core, tick } = setup({ dnsServer });
      await core.start();
      await core.action('add', null, { name: 'Wiki', url: 'http://wiki.lan' });
      await tick();
      const p = await page(core);
      expect(p).toMatchObject({ dnsServer: null, dnsInvalid });
      expect(p.monitors[0]).toMatchObject({ state: 'up' });
    }
  });

  it('accepts only addresses in the DNS server setting', () => {
    const props = manifest.settingsSchema!.properties as Record<string, { pattern?: string }>;
    const pattern = props.dnsServer!.pattern!;
    const re = new RegExp(pattern, 'u');
    for (const s of [
      '',
      '192.168.1.2',
      '10.0.0.1:5353',
      'fd00::2',
      '[fd00::2]:5353',
      '192.168.1.2, 192.168.1.3',
      '1.1.1.1 fd00::2, 8.8.8.8,9.9.9.9',
    ])
      expect(re.test(s), s).toBe(true);
    for (const s of [
      'pihole.lan',
      '192.168.1',
      '192.168.1.300',
      'https://1.1.1.1',
      '1.1.1.1, pihole',
      '1.1.1.1,1.1.1.2,1.1.1.3,1.1.1.4,1.1.1.5',
    ])
      expect(re.test(s), s).toBe(false);
  });

  it('watches by ping, port and DNS too, and names them in words', async () => {
    const { core, down, tick } = setup({ failures: 1 });
    await core.start();
    for (const [name, url] of [
      ['Router', 'ping://192.168.1.1'],
      ['SSH', 'tcp://NAS.lan:22'],
      ['Pi-hole', 'dns://192.168.1.2/example.com'],
    ])
      expect(await core.action('add', null, { name: name!, url: url! })).toMatchObject({
        ok: true,
      });
    for (const url of ['tcp://nas.lan', 'ping://nas.lan:80', 'dns://192.168.1.2'])
      expect(await core.action('add', null, { name: 'Bad', url })).toMatchObject({ ok: false });
    await tick();
    expect((await page(core)).monitors.map((m) => [m.id, m.url, m.state])).toEqual([
      ['pi-hole', 'dns://192.168.1.2/example.com?type=A', 'up'],
      ['router', 'ping://192.168.1.1', 'up'],
      ['ssh', 'tcp://nas.lan:22', 'up'],
    ]);
    down.add('tcp://nas.lan:22');
    await tick();
    expect(core.notifications[0]).toMatchObject({
      title: 'SSH is down',
      body: 'Port 22 on nas.lan: Connection refused',
    });
    expect(await core.lookup('monitors', 'port 22')).toMatchObject([
      { label: 'SSH', detail: 'Port 22 on nas.lan' },
    ]);
  });

  it('claims nothing when Colony cannot do the check', async () => {
    const { core, down, cannot, tick } = setup({ failures: 1 });
    await core.start();
    await core.action('add', null, { name: 'Router', url: 'ping://192.168.1.1' });
    cannot.add('ping://192.168.1.1');
    await tick(3);
    expect((await page(core)).monitors[0]).toMatchObject({
      state: 'unknown',
      reason: 'Not allowed to ping',
    });
    expect(core.metrics).toEqual([]);
    expect(core.notifications).toEqual([]);

    // An outage that was already open stays open until a check says otherwise.
    cannot.clear();
    down.add('ping://192.168.1.1');
    await tick();
    down.clear();
    cannot.add('ping://192.168.1.1');
    await tick();
    expect((await page(core)).monitors[0]!.state).toBe('down');
    cannot.clear();
    await tick();
    expect(core.published.map((e) => e.type)).toEqual(['monitor.down', 'monitor.recovered']);
  });

  it('reads a result once, keeps its state over a restart, and can stay quiet', async () => {
    const { core, down, tick } = setup({ failures: 1, notify: false });
    await core.start();
    await core.action('add', null, { name: 'NAS', url: 'https://nas.lan:5001' });
    down.add('https://nas.lan:5001/');
    await tick();
    expect(core.published.map((e) => e.type)).toEqual(['monitor.down']);
    expect(core.notifications).toEqual([]);

    await core.stop();
    await core.start({ installed: true });
    await tick(2);
    expect(core.published.map((e) => e.type)).toEqual(['monitor.down']); // not announced again
    expect((await page(core)).monitors[0]!.state).toBe('down');
  });

  it('shows uptime and response time for one monitor', async () => {
    const { core, down, tick } = setup({ failures: 1 });
    await core.start();
    await core.action('add', null, { name: 'Files', url: 'http://files.lan' });
    await tick(6);
    down.add('http://files.lan/');
    await tick(2);
    down.clear();
    await tick(3); // the newest check is at "now", which a query leaves out
    const d = (await core.widget('monitor', { monitor: 'files', range: '24h' })) as MonitorData;
    expect(d.monitor).toMatchObject({ name: 'Files', state: 'up', responseMs: 40 });
    expect(d.monitor!.uptime.d1).toBeCloseTo(0.8);
    expect(d.monitor!.uptime.d30).toBeCloseTo(0.8);
    const bars = (await page(core)).bars.files!;
    expect(bars['24h'].up).toHaveLength(24);
    expect(bars['30d'].up.at(-1)).toBeCloseTo(0.8);
    expect(bars['30d'].ms.at(-1)).toBe(40);
    expect(d.response!.ms).toEqual(Array(8).fill(40));
    expect(await core.widget('monitor', { monitor: 'gone' })).toMatchObject({
      monitor: null,
      any: true,
    });
  });

  it('checks one monitor, or all, when asked, and counts the result once', async () => {
    const { core, down, tick, wait } = setup({ failures: 2 });
    await core.start();
    expect(await core.action('check')).toMatchObject({ ok: false });
    await core.action('add', null, { name: 'Wiki', url: 'http://wiki.lan' });
    await core.action('add', null, { name: 'Files', url: 'http://files.lan' });
    await tick();
    wait();
    expect(await core.action('check', null, { monitor: 'wiki' })).toMatchObject({
      ok: true,
      message: 'Wiki answered in 40 ms.',
    });
    const ups = () =>
      core.metrics.filter((m) => m.key === 'pulse.up' && m.tags?.monitor === 'wiki').length;
    expect(ups()).toBe(2);
    await core.runSchedules('tick'); // the same result again
    expect(ups()).toBe(2);

    // A failed one is a failed check like any other: the second in a row is an outage.
    down.add('http://wiki.lan/');
    for (let i = 0; i < 2; i++) {
      wait();
      expect(await core.action('check', null, { monitor: 'wiki' })).toMatchObject({
        ok: true,
        message: "Wiki didn't pass the check: Connection refused.",
        data: { state: 'down' },
      });
    }
    expect(core.published.map((e) => e.type)).toEqual(['monitor.down']);
    wait();
    expect(await core.action('check')).toMatchObject({
      message: '1 of 2 monitors passed. Not passed: Wiki.',
    });
    down.clear();
    wait();
    // At the same moment as the tick: still one result.
    const before = ups();
    const [r] = await Promise.all([core.action('check'), core.runSchedules('tick')]);
    expect(r).toMatchObject({ message: 'All 2 monitors passed.' });
    expect(ups()).toBe(before + 1);
    expect(core.published.map((e) => e.type)).toEqual(['monitor.down', 'monitor.recovered']);
    expect(await core.action('check', null, { monitor: 'gone' })).toMatchObject({ ok: false });
  });

  it('changes and removes monitors', async () => {
    const { core, down, tick } = setup({ failures: 1 });
    await core.start();
    await core.action('add', null, { name: 'Old', url: 'http://old.lan' });
    expect(
      await core.action('update', null, {
        id: 'old',
        name: 'New',
        url: 'https://new.lan',
        intervalSec: 300,
      }),
    ).toMatchObject({ ok: true });
    expect(core.checks.get('m:old')).toMatchObject({ url: 'https://new.lan/', intervalSec: 300 });
    expect(await core.action('update', null, { id: 'old', url: 'ftp://x' })).toMatchObject({
      ok: false,
    });
    down.add('https://new.lan/');
    await tick();

    expect(await core.action('remove', null, { id: 'old' })).toMatchObject({ ok: true });
    expect(core.checks.size).toBe(0);
    expect(core.statuses.at(-1)).toEqual({ subject: 'pulse:old', state: 'unknown' });
    const p = await page(core);
    expect(p.monitors).toEqual([]);
    expect(p.incidents[0]!.to).not.toBeNull(); // its open incident is closed
    expect(core.kv.has('monitor:old')).toBe(false);
    expect(await core.action('remove', null, { id: 'old' })).toMatchObject({ ok: false });
    expect(await core.widget('monitor')).toMatchObject({ monitor: null, any: false });
  });
});

describe('pausing and repeating alerts', () => {
  afterEach(() => void vi.useRealTimers());

  async function wiki(settings: Record<string, Json> = {}) {
    vi.useFakeTimers({ toFake: ['Date'] });
    const s = setup({ failures: 1, ...settings });
    await s.core.start();
    await s.core.action('add', null, { name: 'Wiki', url: 'http://wiki.lan' });
    await s.tick();
    const titles = () => s.core.notifications.map((n) => n.title);
    return { ...s, titles, fail: () => s.down.add('http://wiki.lan/') };
  }

  it('offers the same choices in the manifest as on the page', () => {
    const consts = (s: unknown) =>
      (s as { oneOf: { const: number; title: string }[] }).oneOf.map((o) => [o.const, o.title]);
    const pause = manifest.actions!.find((a) => a.id === 'pause')!.paramsSchema!;
    expect(consts((pause.properties as Record<string, unknown>).minutes)).toEqual(PAUSES);
    expect(
      consts((manifest.settingsSchema!.properties as Record<string, unknown>).repeatMin),
    ).toEqual(REPEATS);
  });

  it('notifies once unless asked to repeat, then again until it is back', async () => {
    const once = await wiki();
    once.fail();
    await once.tick(120);
    expect(once.titles()).toEqual(['Wiki is down']);

    const again = await wiki({ repeatMin: 30 });
    again.fail();
    await again.tick(65);
    expect(again.titles()).toEqual(['Wiki is down', 'Wiki is still down', 'Wiki is still down']);
    expect(again.core.notifications[1]!.body).toMatch(/Connection refused\. Down for 30/);
    expect(new Set(again.core.notifications.map((n) => n.dedupKey)).size).toBe(3);
    again.down.clear();
    await again.tick(65);
    expect(again.titles().slice(3)).toEqual(['Wiki is up again']);
  });

  it("lets a monitor's own choice win over the settings", async () => {
    const { core, tick, fail, titles } = await wiki({ repeatMin: 15 });
    await core.action('update', null, { id: 'wiki', repeatMin: 0 });
    fail();
    await tick(40);
    expect(titles()).toEqual(['Wiki is down']);
    expect((await page(core)).monitors[0]).toMatchObject({ repeatMin: 0 });
    await core.action('update', null, { id: 'wiki', repeatMin: -1 });
    await tick();
    expect(titles()).toEqual(['Wiki is down', 'Wiki is still down']);
    expect((await page(core)).monitors[0]!.repeatMin).toBeUndefined();
  });

  it('stays quiet while paused, keeps checking, and tells what is still down afterwards', async () => {
    const { core, tick, fail, titles } = await wiki({ repeatMin: 15 });
    expect(await core.action('pause', null, { monitor: 'wiki', minutes: 60 })).toMatchObject({
      ok: true,
      message: expect.stringMatching(/^Alerts for Wiki are paused until /) as string,
    });
    fail();
    await tick(59);
    expect(titles()).toEqual([]);
    const p = await page(core);
    expect(p.monitors[0]).toMatchObject({ state: 'down', pause: { until: expect.any(String) } });
    expect(p.incidents).toHaveLength(1);
    expect(core.published.map((e) => e.type)).toEqual(['monitor.down']);
    expect(await core.attention()).toMatchObject([
      { detail: expect.stringContaining('alerts paused') as string },
    ]);
    await tick(2);
    expect(titles()).toEqual(['Wiki is down']);
    expect(core.notifications[0]!.body).toMatch(/Down for /);
    expect((await page(core)).monitors[0]!.pause).toBeNull();
  });

  it('says nothing about an outage that came and went while paused, also over a restart', async () => {
    const { core, down, tick, fail, titles } = await wiki();
    await core.action('pause', null, { minutes: 0 });
    fail();
    await tick(3);
    await core.stop();
    await core.start({ installed: true });
    await tick(3);
    down.clear();
    await tick(2);
    expect(await core.action('resume')).toMatchObject({ ok: true });
    await tick(2);
    expect(titles()).toEqual([]);

    // Paused halfway: resuming before it is back tells the end, but not the beginning again.
    fail();
    await tick(2);
    await core.action('pause', null, { monitor: 'wiki', minutes: 0 });
    await tick(2);
    await core.action('resume', null, { monitor: 'wiki' });
    await tick(2);
    down.clear();
    await tick();
    expect(titles()).toEqual(['Wiki is down', 'Wiki is up again']);
  });

  it('refuses a monitor that is gone or another length, and keeps a pause through an edit', async () => {
    const { core } = await wiki();
    expect(await core.action('pause', null, { monitor: 'gone' })).toMatchObject({ ok: false });
    expect(await core.action('resume', null, { monitor: 'gone' })).toMatchObject({ ok: false });
    await core.action('pause', null, { monitor: 'wiki', minutes: 0 });
    await core.action('update', null, { id: 'wiki', name: 'Docs' });
    expect((await page(core)).monitors[0]).toMatchObject({ name: 'Docs', pause: { until: null } });
  });

  it('does not tell again about an outage from before it kept track', () => {
    const h = { state: 'down' as const, since: '2026-01-01T00:00:00Z' };
    const at = (min: number) => Date.parse(h.since) + min * 60_000;
    expect(dueNotice(h, 0, at(600))).toBeNull();
    expect(dueNotice(h, 60, at(59))).toBeNull();
    expect(dueNotice(h, 60, at(60))).toBe('again');
    expect(dueNotice({ ...h, toldAt: null }, 0, at(1))).toBe('first');
  });
});

describe('the pure parts', () => {
  it('names monitors', () => {
    expect(newId('Média Server!', [])).toBe('media-server');
    expect(newId('…', ['monitor'])).toBe('monitor-2');
  });

  it('reads addresses as typed', () => {
    expect(parseUrl(' nas.lan:5000/status ')).toEqual({ url: 'http://nas.lan:5000/status' });
    expect(parseUrl('HTTPS://Example.com')).toEqual({ url: 'https://example.com/' });
    expect(parseUrl('file:///etc/passwd')).toHaveProperty('error');
    expect(parseUrl('PING://nas.lan')).toEqual({ url: 'ping://nas.lan' });
  });

  it('turns the form into an address and back', () => {
    const none = { port: '', record: 'A', server: '' };
    for (const [fields, url, words] of [
      [
        { ...none, kind: 'https', address: 'https://a.lan/x' },
        'https://a.lan/x',
        'https://a.lan/x',
      ],
      [{ ...none, kind: 'http', address: 'http://a.lan/x' }, 'http://a.lan/x', 'http://a.lan/x'],
      [{ ...none, kind: 'ping', address: 'fe80::1' }, 'ping://[fe80::1]', 'Ping fe80::1'],
      [
        { ...none, kind: 'tcp', address: 'nas.lan', port: '22' },
        'tcp://nas.lan:22',
        'Port 22 on nas.lan',
      ],
      [
        { ...none, kind: 'dns', address: 'example.com' },
        'dns:///example.com?type=A',
        'DNS A record of example.com',
      ],
      [
        { ...none, kind: 'dns', address: 'example.com', record: 'MX', server: '10.0.0.2:5353' },
        'dns://10.0.0.2:5353/example.com?type=MX',
        'DNS MX record of example.com, asking 10.0.0.2:5353',
      ],
    ] as const) {
      expect(urlOf(fields)).toBe(url);
      expect(fieldsOf(url)).toEqual(fields);
      expect(describeUrl(url)).toBe(words);
    }
  });

  it('adds the scheme of the chosen check, and leaves a typed one alone', () => {
    const form = { port: '', record: 'A', server: '', address: ' nas.lan:5000 ' };
    expect(urlOf({ ...form, kind: 'https' })).toBe('https://nas.lan:5000');
    expect(urlOf({ ...form, kind: 'http' })).toBe('http://nas.lan:5000');
    expect(urlOf({ ...form, kind: 'https', address: 'http://nas.lan' })).toBe('http://nas.lan');
    expect(schemeOf(' HTTP://nas.lan')).toBe('http');
    expect(schemeOf('nas.lan')).toBeNull();
  });

  it('cuts a period into blocks and says what each was', () => {
    const now = Date.parse('2026-06-01T12:30:00Z');
    const at = (iso: string, value: number) => ({ time: `2026-${iso}:00:00Z`, value });
    const up = [at('06-01T12', 1), at('06-01T11', 0.98), at('06-01T09', 0.5), at('05-20T10', 0)];
    const ms = [at('06-01T12', 40.4)];
    const day = barOf('24h', up, ms, now);
    expect(new Date(day.from).toISOString()).toBe('2026-05-31T13:00:00.000Z');
    expect(day.up.slice(-4)).toEqual([0.5, null, 0.98, 1]);
    expect(day.ms.at(-1)).toBe(40);
    const outage = {
      monitorId: 'a',
      name: 'A',
      from: '2026-06-01T09:10:00Z',
      to: '2026-06-01T09:40:00Z',
      reason: 'Timed out',
    };
    const blocks = blocksOf('24h', day, [outage]);
    expect(blocks.slice(-4).map((b) => b.state)).toEqual(['down', 'none', 'degraded', 'up']);
    expect(blocks.at(-4)!.outages).toEqual([outage]);
    // One that is still going on reaches into every block since.
    expect(
      blocksOf('24h', day, [{ ...outage, to: null }])
        .slice(-5)
        .map((b) => b.state),
    ).toEqual(['none', 'down', 'down', 'down', 'down']);
    const month = barOf('30d', up, ms, now);
    expect(month.up).toHaveLength(30);
    expect(month.up.filter((v) => v !== null)).toHaveLength(2);
    // A single failed check in a month of them doesn't round away.
    expect(barOf('30d', [at('06-01T12', 0.99999)], [], now).up.at(-1)).toBe(0.9999);
  });

  it('needs as many failures in a row as asked', () => {
    const bad = {
      state: 'down' as const,
      httpStatus: 502,
      responseMs: 5,
      reason: 'HTTP 502',
      checkedAt: 'a',
    };
    const good = {
      state: 'up' as const,
      httpStatus: 200,
      responseMs: 5,
      reason: null,
      checkedAt: 'b',
    };
    let s = step({ ...NEW_HEALTH, state: 'up', since: 'x' }, bad, 3);
    expect(s).toMatchObject({ transition: null, health: { state: 'up', fails: 1 } });
    s = step(s.health, good, 3);
    expect(s.health.fails).toBe(0);
    s = step(step(step(s.health, bad, 3).health, bad, 3).health, bad, 3);
    expect(s).toMatchObject({ transition: 'down', health: { state: 'down', fails: 3 } });
    expect(step(s.health, bad, 3).transition).toBeNull();
    expect(step(s.health, good, 3).transition).toBe('recovered');
  });

  it('says why a check failed before calling it down', () => {
    const at = '2026-01-01T00:00:00Z';
    const none = { httpStatus: null, responseMs: null, checkedAt: at };
    const failed = { ...none, state: 'down' as const, reason: 'Timed out' };
    const first = step(NEW_HEALTH, failed, 2).health;
    expect(first).toMatchObject({ state: 'unknown', reason: null, failure: 'Timed out' });
    const cannot = step(first, { ...none, state: 'unknown', reason: 'Not allowed' }, 2).health;
    expect(cannot).toMatchObject({ state: 'unknown', reason: 'Not allowed', failure: null });
    const down = step(first, failed, 2).health;
    expect(down).toMatchObject({ state: 'down', reason: 'Timed out' });
    expect(down.failure).toBeUndefined();
  });

  it('works out uptime and never rounds an outage away', () => {
    const now = Date.parse('2026-06-01T12:00:00Z');
    const at = (hoursAgo: number, value: number) => ({
      time: new Date(now - hoursAgo * 3600_000 + 60_000).toISOString(),
      value,
    });
    const u = uptimeOf([at(1, 0.5), at(2, 1)], [at(1, 0.5), at(2, 1), at(200, 0)], now);
    expect(u.d1).toBe(0.75);
    expect(u.d7).toBe(0.75);
    expect(u.d30).toBe(0.5);
    expect(percent(0.99996)).toBe('99.99%');
    expect(percent(1)).toBe('100%');
    expect(percent(0.5)).toBe('50.0%');
    expect(percent(null)).toBe('—');
  });
});
