import { readFileSync } from 'node:fs';
import type { AgentInfo, Json, Manifest } from '@colony/sdk';
import { createFakeCore } from '@colony/sdk/testing';
import { describe, expect, it } from 'vitest';
import module, { type DeviceData, type HistoryData, type StatusData } from './backend.ts';
import { newsOf, parseUnits, runtime } from './units.ts';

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
  it('shows a UPS with its numbers, and says how to turn it on when there is none', async () => {
    const { core, sample } = setup();
    await core.start();
    expect(await core.widget('status')).toEqual({
      unit: null,
      waiting: [
        { host: 'rack-01', error: null },
        { host: 'closet-pi', error: null },
      ],
    });
    await sample(
      'closet',
      null,
      'no UPS daemon answered: NUT (127.0.0.1:3493): connection refused',
    );
    const w = (await core.widget('status')) as StatusData;
    expect(w.waiting[1]!.error).toContain('no UPS daemon answered');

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
      body: '96% charge, 38 min left',
      severity: 'warning',
    });
    expect(core.statuses.at(-1)).toMatchObject({ state: 'degraded' });

    await sample('rack', [
      unit({ state: 'lowBattery', flags: ['OB', 'LB'], chargePct: 9, runtimeSec: 120 }),
    ]);
    expect(core.published.map((e) => e.type)).toEqual(['power.lost', 'battery.depleted']);
    expect(core.notifications[1]).toMatchObject({
      severity: 'critical',
      body: '9% charge, 2 min left',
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

describe('the pure parts', () => {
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
