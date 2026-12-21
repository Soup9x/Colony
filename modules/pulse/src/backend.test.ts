import { readFileSync } from 'node:fs';
import type { Json, Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { describe, expect, it } from 'vitest';
import module, { type MonitorData, type PageData } from './backend.ts';
import { NEW_HEALTH, newId, parseUrl, percent, step, uptimeOf } from './monitors.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

/** A core whose clock starts 20 minutes ago and moves a minute per tick. */
function setup(settings: Record<string, Json> = {}) {
  let clock = Date.now() - 20 * 60_000;
  const down = new Set<string>();
  const core = createFakeCore(module, {
    manifest,
    settings,
    now: () => clock,
    checks: (url) =>
      down.has(url)
        ? { state: 'down', httpStatus: null, responseMs: null, reason: 'Connection refused' }
        : { state: 'up', httpStatus: 200, responseMs: 40 },
  });
  const tick = async (times = 1) => {
    for (let i = 0; i < times; i++) {
      clock += 60_000;
      await core.runSchedules('tick');
    }
  };
  return { core, down, tick };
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
    let p = await page(core);
    expect(p.incidents).toMatchObject([
      { monitorId: 'wiki', to: null, reason: 'Connection refused' },
    ]);
    expect(p.monitors[0]).toMatchObject({ state: 'down', reason: 'Connection refused' });

    down.clear();
    await tick(2);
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
    expect(d.monitor!.uptime.bars).toHaveLength(24);
    expect(d.response!.ms).toEqual(Array(8).fill(40));
    expect(await core.widget('monitor', { monitor: 'gone' })).toMatchObject({
      monitor: null,
      any: true,
    });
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

describe('the pure parts', () => {
  it('names monitors', () => {
    expect(newId('Média Server!', [])).toBe('media-server');
    expect(newId('…', ['monitor'])).toBe('monitor-2');
  });

  it('reads addresses as typed', () => {
    expect(parseUrl(' nas.lan:5000/status ')).toEqual({ url: 'http://nas.lan:5000/status' });
    expect(parseUrl('HTTPS://Example.com')).toEqual({ url: 'https://example.com/' });
    expect(parseUrl('file:///etc/passwd')).toHaveProperty('error');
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
    expect(u.bars.slice(-2)).toEqual([1, 0.5]);
    expect(u.bars[0]).toBeNull();
    expect(percent(0.99996)).toBe('99.99%');
    expect(percent(1)).toBe('100%');
    expect(percent(0.5)).toBe('50.0%');
    expect(percent(null)).toBe('—');
  });
});
