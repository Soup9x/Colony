import type { AttentionList, Manifest } from '@colony/sdk';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { agents, integrations } from '../db/schema/index.js';
import { readPackage } from '../modules/package.js';
import { createTestApp } from '../test/app.js';
import { TEST_DB_URL } from '../test/db.js';
import { makePackage, testManifest } from '../test/packages.js';
import { attentionItems } from './attention.js';

describe('what a module says needs attention', () => {
  it('drops what is malformed and any address a browser should not open', () => {
    expect(() => attentionItems({})).toThrow();
    expect(
      attentionItems([
        null,
        { key: 'a' },
        { key: '', title: 'no key' },
        {
          key: 'b',
          title: ' B ',
          severity: 'loud',
          since: 'yesterday',
          href: 'javascript:alert(1)',
        },
        { key: 'c', title: 'C', severity: 'critical', href: '//evil.example', html: '<b>' },
        { key: 'd', title: 'D', since: '2026-12-23T07:00:00Z', href: '/devices/1' },
        { key: 'e', title: 'x'.repeat(500), href: 'https://nas.lan' },
      ]),
    ).toEqual([
      { key: 'b', title: 'B', severity: 'warning' },
      { key: 'c', title: 'C', severity: 'critical' },
      {
        key: 'd',
        title: 'D',
        severity: 'warning',
        since: '2026-12-23T07:00:00.000Z',
        href: '/devices/1',
      },
      { key: 'e', title: 'x'.repeat(200), severity: 'warning', href: 'https://nas.lan' },
    ]);
  });
});

/** Says what its settings tell it to. */
const TELLER = `export default {
  onEnable(sdk) {
    return sdk.status.set({ subject: 'teller:one', state: 'down', reason: 'One: from the status' });
  },
  services: {
    teller: { sees: (_args, { integrations }) => integrations.map((i) => i.name + ' ' + i.type) },
  },
  async attention({ sdk, integrations }) {
    const s = await sdk.settings.get();
    if (s.fail) throw new Error('no idea');
    return [
      { key: 'one', title: 'One is down', severity: 'critical', subject: 'teller:one' },
      { key: 'disk', title: 'Disk is 91% full', subject: 'device:' + s.device, metric: 'host.disk' },
      { key: 'seen', title: 'Sees ' + integrations.map((i) => i.name + ' ' + i.secrets.token).join() },
    ];
  },
};`;
const ASKER = `export default { widgets: { run: (o, { sdk }) => sdk.attention.list() } };`;

describe.runIf(TEST_DB_URL)('attention over the whole of Colony', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let nas: number;
  let clock = Date.now();
  const hub = () => t.deps.hub;
  const actor = { actorType: 'system', actorId: null } as const;
  const install = async (over: Partial<Manifest>, backend: string) => {
    const pkg = readPackage(
      makePackage(testManifest(over), {
        'backend.js': backend,
        'frontend.js': '',
      }),
    );
    await hub().modules.install(pkg, { source: 'upload', approve: true, actor });
  };
  const ask = (id: string) =>
    hub()
      .modules.supervisor.worker(id)!
      .call('widget', { provider: 'run', options: {}, widgetId: 'w' }) as Promise<AttentionList>;
  /** Without what was shared a moment ago. */
  const list = () => {
    clock += 60_000;
    return hub().attention.list();
  };
  const titles = async () => (await list()).items.map((i) => i.title);

  beforeAll(async () => {
    t = await createTestApp();
    await t.startHub();
    (hub().attention as unknown as { now: () => number }).now = () => clock;
    nas = (await hub().devices.create({ name: 'nas' } as never, actor as never)).id;
    await install(
      {
        id: 'teller',
        name: 'Teller',
        provides: ['teller@1'],
        permissions: { secrets: true },
        settingsSchema: {
          type: 'object',
          properties: { device: { type: 'integer' }, fail: { type: 'boolean' } },
        },
        pages: [{ id: 'main', title: 'Main', element: 'colony-teller-main', nav: true }],
        integrationTypes: [
          {
            id: 'thing',
            name: 'Thing',
            configSchema: {
              type: 'object',
              properties: { token: { type: 'string', format: 'password' } },
            },
          },
        ],
      },
      TELLER,
    );
    await hub().modules.updateSettings('teller', { device: nas }, actor);
    await install({ id: 'asker', name: 'Asker', permissions: { attention: true } }, ASKER);
    await install({ id: 'nosy', name: 'Nosy' }, ASKER);
  }, 60_000);
  afterAll(() => t?.close());

  it('needs the permission', async () => {
    await expect(ask('nosy')).rejects.toThrow(/attention/);
    expect((await ask('asker')).items.map((i) => i.key)).toContain('teller:one');
  });

  it("takes a module's own words over the status it reported, worst first", async () => {
    const l = await list();
    expect(l.items.map((i) => [i.key, i.severity, i.source])).toEqual([
      ['teller:one', 'critical', 'Teller'],
      ['teller:disk', 'warning', 'Teller'],
      ['teller:seen', 'warning', 'Teller'],
    ]);
    expect(l).toMatchObject({ more: 0, unchecked: [] });
    expect(l.watching).toBeGreaterThan(0);
  });

  it('names a module that fails, and falls back on its status', async () => {
    await hub().modules.updateSettings('teller', { device: nas, fail: true }, actor);
    expect(await list()).toMatchObject({
      unchecked: ['Teller'],
      items: [{ title: 'One: from the status', href: '/m/teller/main', severity: 'critical' }],
    });
    await hub().modules.updateSettings('teller', { device: nas }, actor);
  });

  it('puts the core subjects in words, with a link', async () => {
    const [integration] = await t.deps.db
      .insert(integrations)
      .values({ moduleId: 'teller', type: 'teller.thing', name: 'My thing', config: {} })
      .returning();
    await t.deps.db
      .insert(agents)
      .values({ id: 'ag1', name: 'mh-dc01', credentialHash: 'x' } as never);
    const set = (subject: string, state: 'down' | 'degraded' | 'up') =>
      hub().status.set({ subject, source: 'core', state, reason: 'Because.' });
    await set('backup', 'down');
    await set('agent:ag1', 'down');
    await set('agent:gone', 'down');
    await set(`integration:${integration!.id}`, 'degraded');
    const byTitle = new Map((await list()).items.map((i) => [i.title, i]));
    expect(byTitle.get("Colony's last backup failed")).toMatchObject({ href: '/admin/backups' });
    expect(byTitle.get('mh-dc01 is offline')).toMatchObject({ href: '/admin/agents' });
    expect(byTitle.get('My thing has a problem')).toMatchObject({
      severity: 'warning',
      detail: 'Because.',
    });
    expect([...byTitle.keys()].filter((k) => k.startsWith('Sees My thing'))).toHaveLength(1);
    expect(byTitle.size).toBe(6); // and nothing about the agent that is gone
    // A service gets the integrations of its own module, and only those.
    const [other] = await t.deps.db
      .insert(integrations)
      .values({ moduleId: 'nosy', type: 'nosy.thing', name: 'Not mine', config: {} })
      .returning();
    const service = hub().modules.callService('teller@1', 'sees', null, { type: 'system' }, 5000);
    expect(await service).toEqual(['My thing teller.thing']);
    await t.deps.db.delete(integrations).where(eq(integrations.id, other!.id));
    for (const s of ['backup', 'agent:ag1', 'agent:gone', `integration:${integration!.id}`])
      await set(s, 'up');
    await t.deps.db.delete(integrations).where(eq(integrations.id, integration!.id));
  });

  it("lists firing alerts, except what's listed already and what is only info", async () => {
    const rule = (name: string, key: string, severity: 'info' | 'critical') =>
      hub().alerts.create(
        {
          name,
          kind: 'metric',
          enabled: true,
          scope: { kind: 'all' },
          severity,
          channelIds: [],
          condition: { key, op: 'above', threshold: 90, forMin: 0 },
        },
        actor,
      );
    await rule('Disk full', 'host.disk', 'critical');
    await rule('Hot', 'temp', 'critical');
    await rule('Busy', 'cpu', 'info');
    await hub().metrics.write(
      'core',
      ['host.disk', 'temp', 'cpu'].map((key) => ({ key, value: 95, deviceId: nas })),
    );
    await hub().alerts.evaluate();
    const found = (await list()).items.filter((i) => i.source === 'Alert rules');
    expect(found).toMatchObject([
      { title: 'nas: Hot', detail: 'temp is 95 (above 90).', href: `/devices/${nas}` },
    ]);
  });

  it('leaves out a device in maintenance', async () => {
    const now = Date.now();
    await hub().notify.createWindow(
      {
        name: 'Disk swap',
        startsAt: new Date(now - 60_000).toISOString(),
        endsAt: new Date(now + 3600_000).toISOString(),
        deviceIds: [nas],
      } as never,
      actor,
    );
    const left = await titles();
    expect(left).toContain('One is down');
    expect(left).not.toContain('Disk is 91% full');
    expect(left).not.toContain('nas: Hot');
  });

  it('says nothing about a module that is switched off', async () => {
    await hub().modules.disable('teller', actor);
    expect((await list()).items.filter((i) => i.source === 'Teller')).toEqual([]);
  });
});
