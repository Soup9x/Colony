import { readFileSync } from 'node:fs';
import type { AgentInfo, Device, Json, Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { describe, expect, it } from 'vitest';
import module, {
  type DeviceData,
  type HistoryData,
  type PageData,
  type StatusData,
} from './backend.ts';
import { newId, newsOf, parseAddress, parseUnits, runtime } from './units.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const agent = (over: Partial<AgentInfo>): AgentInfo => ({
  id: 'rack',
  name: 'rack-01',
  hostname: 'rack-01.lan',
  os: 'linux',
  online: true,
  lastSeenAt: new Date().toISOString(),
  allowActions: false,
  deviceId: 1,
  collectors: ['ups'],
  ...over,
});

const AGENTS = [
  agent({}),
  agent({ id: 'closet', name: 'closet-pi', deviceId: 2 }),
  agent({ id: 'plain', name: 'no-ups', deviceId: 3, collectors: ['system'] }),
];

const unit = (over: Record<string, Json> = {}) => ({
  name: 'ups',
  source: 'nut',
  model: 'APC Smart-UPS 1500',
  state: 'online',
  flags: ['OL'],
  chargePct: 100,
  runtimeSec: 2520,
  loadPct: 24,
  inputV: 231.4,
  powerW: 240,
  nominalW: 1000,
  ...over,
});

function setup(settings: Record<string, Json> = {}) {
  let clock = Date.now() - 30 * 60_000;
  const core = createFakeCore(module, { manifest, agents: AGENTS, settings, now: () => clock });
  /** A sample a minute after the last one. */
  const sample = (agentId: string, units: unknown[] | null, error?: string) => {
    clock += 60_000;
    return core.emit({
      type: 'agent.sample',
      subject: `agent:${agentId}`,
      time: new Date(clock).toISOString(),
      payload: {
        agentId,
        collector: 'ups',
        at: new Date(clock).toISOString(),
        ...(error ? { error } : { data: { units: units as Json } }),
      },
    });
  };
  return { core, sample, tick: () => (clock += 60_000) };
}

describe('ups', () => {
  it('shows a UPS with its numbers, and says why a host found none', async () => {
    const { core, sample } = setup();
    await core.start();
    expect(await core.widget('status')).toEqual({ unit: null, waiting: [] });
    await sample(
      'closet',
      null,
      'no UPS daemon answered: NUT (127.0.0.1:3493): connection refused',
    );
    const w = (await core.widget('status')) as StatusData;
    expect(w.waiting[0]!.error).toContain('no UPS daemon answered');

    await sample('rack', [unit()]);
    const s = (await core.widget('status')) as StatusData;
    expect(s.unit).toMatchObject({
      id: 'rack/ups',
      host: 'rack-01',
      state: 'online',
      chargePct: 100,
      runtimeSec: 2520,
      loadPct: 24,
      powerW: 240,
      batterySince: null,
      error: null,
    });
    expect(core.statuses).toEqual([{ subject: 'ups:rack:ups', state: 'up' }]);
    expect(core.published).toEqual([]);
    expect(core.notifications).toEqual([]);
    expect((await core.lookup('units', 'smart')).map((x) => x.value)).toEqual([
      { unit: 'rack/ups' },
    ]);
    expect(await core.widget('status', { unit: 'gone/ups' })).toMatchObject({ unit: null });
  });

  it('tells a power cut from start to end, once each', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('rack', [unit()]);
    await sample('rack', [
      unit({
        state: 'onBattery',
        flags: ['OB', 'DISCHRG'],
        chargePct: 96,
        runtimeSec: 2300,
        inputV: 0,
      }),
    ]);
    await sample('rack', [unit({ state: 'onBattery', chargePct: 80, runtimeSec: 1800 })]);
    expect(core.published.map((e) => [e.type, e.subject])).toEqual([
      ['power.lost', 'ups:rack:ups'],
    ]);
    expect(core.notifications).toHaveLength(1);
    expect(core.notifications[0]).toMatchObject({
      title: 'ups on rack-01 is on battery',
      body: '96% charge, 38 min left.',
      severity: 'warning',
    });
    expect(core.statuses.at(-1)).toMatchObject({ state: 'degraded' });

    await sample('rack', [
      unit({ state: 'lowBattery', flags: ['OB', 'LB'], chargePct: 9, runtimeSec: 120 }),
    ]);
    expect(core.published.map((e) => e.type)).toEqual(['power.lost', 'battery.depleted']);
    expect(core.notifications[1]).toMatchObject({
      severity: 'critical',
      body: '9% charge, 2 min left.',
    });
    expect(core.statuses.at(-1)).toMatchObject({
      state: 'down',
      reason: 'ups on rack-01: Battery low (9% charge, 2 min left)',
    });
    const during = (await core.widget('status')) as StatusData;
    expect(during.unit!.batterySince).not.toBeNull();

    await sample('rack', [unit({ chargePct: 12 })]);
    expect(core.published.map((e) => e.type)).toEqual([
      'power.lost',
      'battery.depleted',
      'power.restored',
    ]);
    expect((core.published[2]!.payload as { onBatterySec: number }).onBatterySec).toBe(180);
    expect(core.notifications[2]).toMatchObject({
      title: 'ups on rack-01 is back on mains',
      severity: 'info',
    });
    expect(core.notifications[2]!.body).toContain('It ran on battery for 3 min.');
    expect(core.statuses.map((s) => s.state)).toEqual(['up', 'degraded', 'down', 'up']);
    expect(((await core.widget('status')) as StatusData).unit!.batterySince).toBeNull();
  });

  it('remembers a power cut over a restart, and can stay quiet', async () => {
    const { core, sample } = setup({ notify: false });
    await core.start();
    await sample('rack', [unit({ state: 'onBattery' })]); // first seen already on battery
    expect(core.published.map((e) => e.type)).toEqual(['power.lost']);
    expect(core.notifications).toEqual([]);

    await core.stop();
    await core.start({ installed: true });
    await sample('rack', [unit({ state: 'onBattery' })]);
    expect(core.published.map((e) => e.type)).toEqual(['power.lost']); // not announced again
    await sample('rack', [unit()]);
    expect(core.published.map((e) => e.type)).toEqual(['power.lost', 'power.restored']);
    expect((core.published[1]!.payload as { onBatterySec: number }).onBatterySec).toBe(120);
  });

  it('keeps the last reading when the daemon stops answering or loses the UPS', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('rack', [unit({ state: 'onBattery' })]);
    await sample('rack', null, 'no UPS daemon answered');
    let s = (await core.widget('status')) as StatusData;
    expect(s.unit).toMatchObject({ state: 'onBattery', error: 'no UPS daemon answered' });

    // The driver lost the UPS mid-outage: no "restored", and the outage goes on.
    await sample('rack', [unit({ state: 'unknown', flags: [] })]);
    s = (await core.widget('status')) as StatusData;
    expect(s.unit).toMatchObject({ state: 'unknown', error: null });
    expect(s.unit!.batterySince).not.toBeNull();
    expect(core.published.map((e) => e.type)).toEqual(['power.lost']);
    expect(core.statuses.at(-1)).toEqual({ subject: 'ups:rack:ups', state: 'unknown' });
  });

  it('keeps history per UPS and shows it on the device page', async () => {
    const { core, sample, tick } = setup();
    await core.start();
    await sample('rack', [unit(), unit({ name: 'desk', chargePct: 50, loadPct: 10 })]);
    await sample('rack', [
      unit({ chargePct: 90 }),
      unit({ name: 'desk', chargePct: 55, loadPct: 12 }),
    ]);
    await sample('closet', [
      unit({ name: 'closet', source: 'apcupsd', chargePct: 64, loadPct: null }),
    ]);
    tick(); // the newest reading is at "now", which a query leaves out

    expect(new Set(core.metrics.map((m) => m.key))).toEqual(
      new Set([
        'ups.charge',
        'ups.load',
        'ups.runtime',
        'ups.input_v',
        'ups.power',
        'ups.on_mains',
      ]),
    );
    const runtimeMin = core.metrics.find((m) => m.key === 'ups.runtime')!;
    expect(runtimeMin).toMatchObject({
      value: 42,
      deviceId: 1,
      tags: { agent: 'rack', ups: 'ups' },
    });

    const h = (await core.widget('history', { unit: 'rack/desk', range: '7d' })) as HistoryData;
    expect(h.unit!.name).toBe('desk');
    expect(h.history).toMatchObject({ range: '7d', charge: [50, 55], load: [10, 12] });

    const d = (await core.deviceSection('device', {
      id: 1,
      typeId: null,
      agentId: 'rack',
    })) as DeviceData;
    expect(d.units.map((u) => u.name)).toEqual(['desk', 'ups']);
    expect(d.history!.charge).toEqual([50, 55]);
    const pi = (await core.deviceSection('device', {
      id: 2,
      typeId: null,
      agentId: 'closet',
    })) as DeviceData;
    expect(pi.units[0]).toMatchObject({ source: 'apcupsd', loadPct: null });
    expect(pi.history!.load).toEqual([null]);
    expect(await core.deviceSection('device', { id: 9, typeId: null, agentId: null })).toEqual({
      units: [],
      history: null,
      error: null,
      empty: true,
    });
  });

  it('forgets a UPS the daemon no longer lists, and hosts that stopped reading', async () => {
    const { core, sample } = setup();
    await core.start();
    await sample('rack', [unit(), unit({ name: 'desk' })]);
    await sample('rack', [unit()]);
    expect((await core.lookup('units', '')).map((x) => x.value.unit)).toEqual(['rack/ups']);
    expect(core.statuses.at(-1)).toEqual({ subject: 'ups:rack:desk', state: 'unknown' });
    expect(core.kv.has('unit:rack/desk')).toBe(false);

    AGENTS[0]!.collectors = ['system'];
    try {
      await core.runSchedules('prune');
      expect(await core.lookup('units', '')).toEqual([]);
    } finally {
      AGENTS[0]!.collectors = ['ups'];
    }
  });
});

describe('UPSes added in Colony', () => {
  const READERS = [
    agent({ id: 'jump', name: 'jump-1', deviceId: 1, collectors: [], targets: { ups: 'ready' } }),
    agent({ id: 'pi', name: 'pi', deviceId: 2, collectors: [], targets: { ups: 'ready' } }),
    agent({ id: 'lock', name: 'vault', deviceId: 3, collectors: [], targets: { ups: 'refused' } }),
    agent({ id: 'old', name: 'old', deviceId: 4, collectors: [], targets: { ups: 'outdated' } }),
  ];
  const device = (id: number, name: string): Device => ({
    id,
    name,
    address: null,
    icon: null,
    tags: [],
    parentId: null,
    typeId: null,
    fields: {},
  });
  const DEVICES = [device(1, 'jump-1'), device(10, 'nas'), device(11, 'pve-01')];
  const RACK = { name: 'Rack UPS', agentId: 'jump', source: 'nut', address: 'nas', unit: 'rack' };

  function added() {
    let clock = Date.now() - 30 * 60_000;
    const core = createFakeCore(module, {
      manifest,
      agents: READERS,
      devices: DEVICES,
      now: () => clock,
    });
    const sample = (agentId: string, data: unknown) => {
      clock += 60_000;
      return core.emit({
        type: 'agent.sample',
        subject: `agent:${agentId}`,
        time: new Date(clock).toISOString(),
        payload: {
          agentId,
          collector: 'ups',
          at: new Date(clock).toISOString(),
          data: data as Json,
        },
      });
    };
    const page = async () => (await core.page('overview')) as PageData;
    const act = (id: string, params: Record<string, Json>) =>
      core.action(id, null, params) as Promise<{ ok: boolean; message: string }>;
    return { core, sample, page, act };
  }

  it('asks only the chosen device, and again after a restart', async () => {
    const { core, page, act } = added();
    await core.start();
    expect(core.agentTargets.get('ups')).toEqual({});
    expect(await act('add', { ...RACK, powers: [10, 11, 10] })).toMatchObject({ ok: true });
    const targets = {
      jump: [{ id: 'rack-ups', source: 'nut', address: 'nas:3493', unit: 'rack' }],
    };
    expect(core.agentTargets.get('ups')).toEqual(targets);
    expect((await page()).entries).toEqual([
      expect.objectContaining({ id: 'rack-ups', reader: 'jump-1', powers: [10, 11], view: null }),
    ]);
    expect(await core.widget('status')).toEqual({
      unit: null,
      waiting: [{ id: 'rack-ups', name: 'Rack UPS', error: null }],
    });

    core.agentTargets.clear();
    await core.stop();
    await core.start({ installed: true });
    expect(core.agentTargets.get('ups')).toEqual(targets);
  });

  it('says what a power cut affects, and shows it on the devices it powers', async () => {
    const { core, sample, act } = added();
    await core.start();
    await act('add', { ...RACK, powers: [10, 11, 99] });
    const rack = (over: Record<string, Json> = {}) => ({
      units: [unit({ name: 'rack', target: 'rack-ups', ...over })],
    });
    await sample('jump', rack());
    await sample('jump', rack({ state: 'onBattery', chargePct: 96, runtimeSec: 2300 }));
    expect(core.notifications).toEqual([
      expect.objectContaining({
        title: 'Rack UPS is on battery',
        body: '96% charge, 38 min left. It powers nas, pve-01.',
        subject: 'ups:rack-ups',
      }),
    ]);
    expect(core.published[0]).toMatchObject({
      type: 'power.lost',
      payload: { unit: 'rack-ups', name: 'Rack UPS', host: 'jump-1', powers: ['nas', 'pve-01'] },
    });
    expect(core.metrics.every((m) => m.tags!.ups === 'rack-ups' && !m.deviceId)).toBe(true);
    const on = async (id: number, agentId: string | null) =>
      ((await core.deviceSection('device', { id, agentId })) as DeviceData).units.map((u) => u.id);
    expect(await on(10, null)).toEqual(['rack-ups']);
    expect(await on(1, 'jump')).toEqual(['rack-ups']);
    expect(await on(2, 'pi')).toEqual([]);
  });

  it('has nothing for the page of a device that neither reads a UPS nor runs on one', async () => {
    const { core, act } = added();
    await core.start();
    const empty = async (id: number, agentId: string | null) =>
      ((await core.deviceSection('device', { id, agentId })) as DeviceData).empty;
    expect(await empty(1, 'jump')).toBe(true);
    await act('add', { ...RACK, powers: [10] });
    expect(await empty(1, 'jump')).toBe(false); // reads it, though there's no reading yet
    expect(await empty(10, null)).toBe(false); // runs on it
    expect(await empty(2, 'pi')).toBe(true);
  });

  it('keeps an added UPS that stops answering, with the reason', async () => {
    const { core, sample, page, act } = added();
    await core.start();
    await act('add', RACK);
    await act('add', { name: 'Desk', agentId: 'jump', source: 'apcupsd' });
    await sample('jump', {
      units: [unit({ name: 'rack', target: 'rack-ups' }), unit({ name: 'ups', target: 'desk' })],
    });
    await sample('jump', {
      units: [unit({ name: 'ups', target: 'desk' })],
      failed: [{ target: 'rack-ups', error: 'NUT (nas:3493): connection refused' }],
    });
    const [desk, rack] = (await page()).entries;
    expect(desk).toMatchObject({ id: 'desk', problem: null });
    expect(rack).toMatchObject({ problem: 'NUT (nas:3493): connection refused' });
    expect(rack!.view).toMatchObject({ state: 'online', title: 'Rack UPS' });
  });

  it('moves to another device, and ignores what the old one still sends', async () => {
    const { core, sample, page, act } = added();
    await core.start();
    await act('add', RACK);
    await sample('jump', { units: [unit({ target: 'rack-ups' })] });
    expect(await act('update', { id: 'rack-ups', agentId: 'pi' })).toMatchObject({ ok: true });
    expect(Object.keys(core.agentTargets.get('ups')!)).toEqual(['pi']);
    await sample('jump', { units: [unit({ target: 'rack-ups', chargePct: 1 })] });
    expect((await page()).entries[0]).toMatchObject({ reader: 'pi', view: null });
    await sample('pi', { units: [unit({ target: 'rack-ups' })] });
    expect((await page()).entries[0]!.view).toMatchObject({ host: 'pi', chargePct: 100 });

    // A new name alone keeps the reading.
    await act('update', { id: 'rack-ups', name: 'Basement' });
    expect((await page()).entries[0]).toMatchObject({ name: 'Basement', address: 'nas:3493' });
    expect((await page()).entries[0]!.view).toMatchObject({ title: 'Basement' });
  });

  it('removes one', async () => {
    const { core, sample, page, act } = added();
    await core.start();
    await act('add', RACK);
    await sample('jump', { units: [unit({ target: 'rack-ups' })] });
    expect(await act('remove', { id: 'rack-ups' })).toMatchObject({ ok: true });
    expect(core.agentTargets.get('ups')).toEqual({});
    expect((await page()).entries).toEqual([]);
    expect([...core.kv.keys()]).toEqual([]);
    expect(core.statuses.at(-1)).toEqual({ subject: 'ups:rack-ups', state: 'unknown' });
  });

  it('says why one cannot be added', async () => {
    const { core, act } = added();
    await core.start();
    await act('add', RACK);
    const why = async (over: Record<string, Json>) =>
      (await act('add', { ...RACK, unit: 'other', ...over })).message;
    expect(await why({ unit: 'rack' })).toMatch(/already added, as Rack UPS/);
    expect(await why({ agentId: 'lock' })).toMatch(/vault refuses to read a UPS/);
    expect(await why({ agentId: 'old' })).toMatch(/too old/);
    expect(await why({ agentId: 'nobody' })).toMatch(/Choose the device/);
    expect(await why({ address: 'http://nas' })).toMatch(/isn't an address/);
    expect(await why({ name: ' ' })).toMatch(/name/);
    expect(await why({ unit: 'a b' })).toMatch(/only letters/);
    expect(core.agentTargets.get('ups')!.jump).toHaveLength(1);
  });
});

describe('the pure parts', () => {
  it('reads addresses the way people type them', () => {
    const at = (s: string) => parseAddress(s, 'nut');
    expect(at(' ')).toEqual({ address: '' });
    expect(at('nas')).toEqual({ address: 'nas:3493' });
    expect(parseAddress('10.0.0.5', 'apcupsd')).toEqual({ address: '10.0.0.5:3551' });
    expect(at('nas.lan:1234')).toEqual({ address: 'nas.lan:1234' });
    expect(at('fd00::5')).toEqual({ address: '[fd00::5]:3493' });
    expect(at('[fd00::5]:99')).toEqual({ address: '[fd00::5]:99' });
    for (const bad of ['nas:0', 'nas:99999', 'nas/x', 'tcp://nas', 'a b', '-nas'])
      expect(at(bad)).toHaveProperty('error');
  });

  it('makes ids from names', () => {
    expect(newId('Rack UPS', [])).toBe('rack-ups');
    expect(newId('Rack UPS', ['rack-ups'])).toBe('rack-ups-2');
    expect(newId('电源', [])).toBe('ups');
  });

  it('reads only what is a UPS reading', () => {
    expect(parseUnits(null)).toEqual([]);
    expect(parseUnits({ units: 'none' })).toEqual([]);
    const units = parseUnits({
      units: [
        unit({ chargePct: 150, state: 'melting', flags: ['OL', 7] }),
        unit({ name: 'bad name' }),
        unit(), // the same name again
        unit({ name: 'b' }),
      ],
    } as unknown as Json);
    expect(units.map((u) => u.name)).toEqual(['ups', 'b']);
    expect(units[0]).toMatchObject({ chargePct: null, state: 'unknown', flags: ['OL'] });
  });

  it('knows what is news', () => {
    expect(newsOf(undefined, 'online')).toEqual([]);
    expect(newsOf(undefined, 'lowBattery')).toEqual(['power.lost', 'battery.depleted']);
    expect(newsOf('online', 'onBattery')).toEqual(['power.lost']);
    expect(newsOf('onBattery', 'lowBattery')).toEqual(['battery.depleted']);
    expect(newsOf('lowBattery', 'onBattery')).toEqual([]);
    expect(newsOf('lowBattery', 'online')).toEqual(['power.restored']);
    expect(newsOf('onBattery', 'unknown')).toEqual([]);
    expect(newsOf('unknown', 'online')).toEqual([]);
    expect(newsOf('online', 'online')).toEqual([]);
  });

  it('writes runtimes the way people say them', () => {
    expect(runtime(null)).toBe('—');
    expect(runtime(50)).toBe('50 s');
    expect(runtime(2520)).toBe('42 min');
    expect(runtime(3900)).toBe('1 h 5 min');
  });
});
