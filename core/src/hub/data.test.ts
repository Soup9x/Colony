import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ColonyEvent } from '@colony/sdk';
import { createManagerHarness } from '../test/modules.js';
import { TEST_DB_URL } from '../test/db.js';
import { pickResolution } from './metrics.js';

const SYS = { actorType: 'system' as const };

describe('metric resolution', () => {
  it('uses raw for short recent ranges, then 5m, then 1h', () => {
    const now = Date.now();
    expect(pickResolution(new Date(now - 3600_000), new Date(now))).toBe('raw');
    expect(pickResolution(new Date(now - 2 * 86_400_000), new Date(now))).toBe('5m');
    expect(pickResolution(new Date(now - 30 * 86_400_000), new Date(now))).toBe('1h');
    // Raw data older than its retention is gone: use the aggregate.
    expect(
      pickResolution(new Date(now - 20 * 86_400_000), new Date(now - 20 * 86_400_000 + 3600_000)),
    ).toBe('5m');
  });
});

describe.runIf(TEST_DB_URL)('devices and metrics (integration)', () => {
  let h: Awaited<ReturnType<typeof createManagerHarness>>;
  beforeAll(async () => {
    h = await createManagerHarness();
  });
  afterAll(async () => h?.close());

  it('manages devices with tags, parents, types and validated fields', async () => {
    const events: ColonyEvent[] = [];
    h.bus.subscribe('device.*', (e) => void events.push(e));
    const sw = await h.devices.create(
      { name: 'Core switch', typeId: 'core.network', tags: ['Rack', 'rack', 'network'] },
      SYS,
    );
    expect(sw.tags).toEqual(['rack', 'network']);
    const nas = await h.devices.create(
      { name: 'nas', address: '10.0.0.5', parentId: sw.id, typeId: 'core.nas' },
      SYS,
    );
    const vm = await h.devices.create({ name: 'media-vm', parentId: nas.id, tags: ['media'] }, SYS);

    await expect(h.devices.update(sw.id, { parentId: vm.id }, SYS)).rejects.toMatchObject({
      code: 'cycle',
    });
    await expect(h.devices.update(sw.id, { parentId: sw.id }, SYS)).rejects.toMatchObject({
      code: 'cycle',
    });
    await expect(h.devices.create({ name: 'x', parentId: 99_999 }, SYS)).rejects.toThrow(
      /doesn't exist/,
    );
    await expect(h.devices.create({ name: 'x', typeId: 'nope.thing' }, SYS)).rejects.toThrow(
      /Unknown device type/,
    );
    await expect(h.devices.create({ name: '' }, SYS)).rejects.toMatchObject({ code: 'invalid' });

    expect((await h.devices.list({ tag: 'rack' })).map((d) => d.name)).toEqual(['Core switch']);
    expect((await h.devices.list({ q: '10.0.0' })).map((d) => d.name)).toEqual(['nas']);
    expect((await h.devices.list({ parentId: null })).map((d) => d.name)).toContain('Core switch');

    // Removing a parent keeps its children (they move up a level).
    await h.devices.delete(nas.id, SYS);
    expect((await h.devices.get(vm.id))?.parentId).toBeNull();
    await new Promise((r) => setTimeout(r, 0));
    expect(events.map((e) => e.type)).toEqual([
      'device.created',
      'device.created',
      'device.created',
      'device.deleted',
    ]);
  });

  it('validates custom fields of module device types', async () => {
    const { readPackage } = await import('../modules/package.js');
    const { makePackage, testManifest } = await import('../test/packages.js');
    await h.manager.install(
      readPackage(
        makePackage(
          testManifest({
            id: 'plexy',
            deviceTypes: [
              {
                id: 'server',
                name: 'Plex server',
                fieldsSchema: {
                  type: 'object',
                  required: ['port'],
                  properties: {
                    port: { type: 'integer', maximum: 65535 },
                    tls: { type: 'boolean', default: false },
                  },
                },
              },
            ],
          }),
        ),
      ),
      { source: 'upload', approve: false, actor: SYS },
    );
    expect(h.devices.types().find((t) => t.id === 'plexy.server')).toMatchObject({
      name: 'Plex server',
      source: 'module:plexy',
    });
    await expect(
      h.devices.create({ name: 'plex', typeId: 'plexy.server', fields: { port: 'x' } }, SYS),
    ).rejects.toThrow(/fields\/port must be integer/);
    const d = await h.devices.create(
      { name: 'plex', typeId: 'plexy.server', fields: { port: 32400 } },
      SYS,
    );
    expect(d.fields).toEqual({ port: 32400, tls: false });
    // Switching type resets fields unless new ones are given.
    expect((await h.devices.update(d.id, { typeId: 'core.server' }, SYS)).fields).toEqual({});
  });

  it('writes metrics and queries them raw and through the 5m/1h aggregates', async () => {
    const dev = await h.devices.create({ name: 'metrics-host' }, SYS);
    const recent = Date.now() - 30 * 60_000;
    const samples = [];
    // Three days ago: 2 hours of one sample per minute, value = minute index.
    const old = Date.now() - 3 * 86_400_000;
    const oldStart = old - (old % 3600_000);
    for (let i = 0; i < 120; i++)
      samples.push({
        key: 'cpu.load',
        value: i,
        deviceId: dev.id,
        time: new Date(oldStart + i * 60_000).toISOString(),
      });
    // Recent: 10 samples a minute apart.
    for (let i = 0; i < 10; i++)
      samples.push({
        key: 'cpu.load',
        value: 100 + i,
        deviceId: dev.id,
        time: new Date(recent + i * 60_000).toISOString(),
        tags: { core: String(i % 2) },
      });
    expect(await h.metrics.write('stats', samples)).toBe(130);

    // Raw: last hour.
    const raw = await h.metrics.query({
      key: 'cpu.load',
      deviceId: dev.id,
      from: new Date(Date.now() - 3600_000),
    });
    expect(raw.map((p) => p.value)).toEqual([100, 101, 102, 103, 104, 105, 106, 107, 108, 109]);
    expect(
      (
        await h.metrics.query({
          key: 'cpu.load',
          deviceId: dev.id,
          from: new Date(Date.now() - 3600_000),
          tags: { core: '1' },
        })
      ).map((p) => p.value),
    ).toEqual([101, 103, 105, 107, 109]);

    // Aggregates (real-time before materialization, and again after a refresh).
    const range = {
      key: 'cpu.load',
      deviceId: dev.id,
      from: new Date(oldStart),
      to: new Date(oldStart + 2 * 3600_000),
    };
    const check = async () => {
      const m5 = await h.metrics.query({ ...range, resolution: '5m' });
      expect(m5).toHaveLength(24);
      expect(m5[0]).toEqual({ time: new Date(oldStart).toISOString(), value: 2 }); // avg of 0..4
      expect((await h.metrics.query({ ...range, resolution: '5m', agg: 'max' }))[1]?.value).toBe(9);
      const h1 = await h.metrics.query({ ...range, resolution: '1h' });
      expect(h1.map((p) => p.value)).toEqual([29.5, 89.5]);
      expect(
        (await h.metrics.query({ ...range, resolution: '1h', agg: 'last' })).map((p) => p.value),
      ).toEqual([59, 119]);
      expect(
        (await h.metrics.query({ ...range, resolution: '1h', agg: 'min' })).map((p) => p.value),
      ).toEqual([0, 60]);
    };
    await check();
    await h.pool.query(`CALL refresh_continuous_aggregate('metrics.samples_5m', NULL, now())`);
    await h.pool.query(`CALL refresh_continuous_aggregate('metrics.samples_1h', NULL, now())`);
    await check();
    // A 30-day range picks the hourly aggregate on its own.
    expect(
      (
        await h.metrics.query({
          key: 'cpu.load',
          deviceId: dev.id,
          from: new Date(Date.now() - 30 * 86_400_000),
        })
      ).length,
    ).toBeGreaterThanOrEqual(2);

    expect(await h.metrics.latest(dev.id, ['cpu.load', 'nope'])).toEqual({
      'cpu.load': { time: expect.any(String), value: 109 },
    });
    // Module filter.
    expect(
      await h.metrics.query({
        key: 'cpu.load',
        deviceId: dev.id,
        from: new Date(Date.now() - 3600_000),
        module: 'other',
      }),
    ).toEqual([]);
  });

  it('rejects bad samples', async () => {
    await expect(h.metrics.write('m', [{ key: 'bad key!', value: 1 }])).rejects.toThrow(
      /invalid key/,
    );
    await expect(h.metrics.write('m', [{ key: 'ok', value: Number.NaN }])).rejects.toThrow(
      /finite/,
    );
    await expect(h.metrics.write('m', [{ key: 'ok', value: 1, deviceId: 424242 }])).rejects.toThrow(
      /Unknown device/,
    );
    await expect(
      h.metrics.write('m', [{ key: 'ok', value: 1, time: new Date(Date.now() + 86_400_000) }]),
    ).rejects.toThrow(/future/);
    await expect(
      h.metrics.write(
        'm',
        Array.from({ length: 1001 }, () => ({ key: 'ok', value: 1 })),
      ),
    ).rejects.toThrow(/At most 1000/);
  });

  it('gives modules devices (with permission) and metrics through the SDK', async () => {
    const { readPackage } = await import('../modules/package.js');
    const { makePackage, testManifest } = await import('../test/packages.js');
    const backend = `export default { widgets: {
      call: async (o, { sdk }) => { try { const [a, f] = o.fn.split('.'); return { ok: (await sdk[a][f](...o.args)) ?? null }; } catch (e) { return { error: e.code, message: e.message }; } },
    } };`;
    const install = (id: string, permissions: object) =>
      h.manager.install(
        readPackage(makePackage(testManifest({ id, permissions }), { 'backend.js': backend })),
        { source: 'upload', approve: true, actor: SYS },
      );
    await install('reader', { devices: 'read' });
    await install('blind', {});
    const sdk = (id: string, fn: string, ...args: unknown[]) =>
      h.manager.supervisor
        .worker(id)!
        .call('widget', { provider: 'call', options: { fn, args } as never, widgetId: 't' });

    const dev = await h.devices.create({ name: 'sdk-host', tags: ['sdk'] }, SYS);
    expect(await sdk('reader', 'devices.list', { tag: 'sdk' })).toEqual({
      ok: [
        {
          id: dev.id,
          name: 'sdk-host',
          address: null,
          icon: null,
          tags: ['sdk'],
          parentId: null,
          typeId: null,
          fields: {},
        },
      ],
    });
    expect(await sdk('reader', 'devices.get', dev.id)).toMatchObject({ ok: { name: 'sdk-host' } });
    expect(await sdk('blind', 'devices.list')).toMatchObject({ error: 'ERR_PERMISSION' });

    expect(
      await sdk('blind', 'metrics.write', [{ key: 'temp', value: 41.5, deviceId: dev.id }]),
    ).toEqual({ ok: null });
    expect(await sdk('blind', 'metrics.write', [{ key: 'temp', value: 'hot' }])).toMatchObject({
      error: 'ERR_INVALID',
    });
    const from = new Date(Date.now() - 600_000).toISOString();
    expect(
      await sdk('blind', 'metrics.query', { key: 'temp', deviceId: dev.id, from }),
    ).toMatchObject({ ok: [{ value: 41.5 }] });
    // Another module sees it only when asking for that module (or any module).
    expect(await sdk('reader', 'metrics.query', { key: 'temp', deviceId: dev.id, from })).toEqual({
      ok: [],
    });
    expect(
      await sdk('reader', 'metrics.query', {
        key: 'temp',
        deviceId: dev.id,
        from,
        module: 'blind',
      }),
    ).toMatchObject({ ok: [{ value: 41.5 }] });
    expect(
      await sdk('reader', 'metrics.query', { key: 'temp', deviceId: dev.id, from, module: '*' }),
    ).toMatchObject({ ok: [{ value: 41.5 }] });
  });
});
