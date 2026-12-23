import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ColonyEvent, Manifest } from '@colony/sdk';
import { CORE_EVENT_NAMES } from '@colony/sdk/core-events';
import { recordActivity, searchActivity } from '../activity/activity.js';
import { createManagerHarness } from '../test/modules.js';
import { TEST_DB_URL } from '../test/db.js';
import { CORE_EVENT_TYPES, EventBus, matches } from './events.js';
import { NOTIFY_LIMITS, NotifyService } from './notify.js';
import { worst } from './status.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('event bus', () => {
  const manifest = {
    id: 'docker',
    version: '1.0.0',
    events: [
      {
        type: 'container.stopped',
        schema: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
      },
      { type: 'container.started' },
    ],
  } as unknown as Manifest;

  it('matches exact types, prefixes and *', () => {
    expect(matches('container.stopped', 'container.stopped')).toBe(true);
    expect(matches('container.*', 'container.stopped')).toBe(true);
    expect(matches('container.*', 'containers.stopped')).toBe(false);
    expect(matches('*', 'anything.happened')).toBe(true);
  });

  it('only accepts declared types and validates payloads', async () => {
    const bus = new EventBus(() => [manifest]);
    const seen: ColonyEvent[] = [];
    bus.subscribe('container.*', (e) => void seen.push(e));
    expect(() => bus.publish({ type: 'container.exploded', source: 'module:docker' })).toThrow(
      /not declared/,
    );
    expect(() =>
      bus.publish({ type: 'container.stopped', source: 'module:docker', payload: { nope: 1 } }),
    ).toThrow(/must have required property 'name'/);
    expect(() => bus.publish({ type: 'container.stopped', source: 'module:other' })).toThrow(
      /not declared/,
    );
    expect(() => bus.publish({ type: 'made.up', source: 'core' })).toThrow(/Undeclared core event/);
    bus.publish({
      type: 'container.stopped',
      source: 'module:docker',
      subject: 'container:web',
      payload: { name: 'web' },
    });
    bus.publish({ type: 'container.started', source: 'module:docker' });
    await flush();
    expect(seen.map((e) => e.type)).toEqual(['container.stopped', 'container.started']);
    expect(seen[0]).toMatchObject({
      source: 'module:docker',
      subject: 'container:web',
      payload: { name: 'web' },
    });
    expect(
      bus
        .declared()
        .filter((d) => d.source === 'module:docker')
        .map((d) => d.type),
    ).toEqual(['container.stopped', 'container.started']);
  });

  it("doesn't let a module publish the core's event types, whatever it declares", () => {
    const forger = {
      id: 'forger',
      version: '1.0.0',
      events: [{ type: 'device.deleted' }, { type: 'alert.fired' }],
    } as unknown as Manifest;
    const bus = new EventBus(() => [forger]);
    for (const type of ['device.deleted', 'alert.fired'])
      expect(() => bus.publish({ type, source: 'module:forger' }), type).toThrow(
        /belongs to the core/,
      );
    // The SDK's list (which the fake core uses too) is the core's own.
    expect([...CORE_EVENT_NAMES].sort()).toEqual(Object.keys(CORE_EVENT_TYPES).sort());
  });

  it('isolates failing subscribers and supports unsubscribe', async () => {
    const errors: unknown[] = [];
    const bus = new EventBus(
      () => [],
      (err) => void errors.push(err),
    );
    const good = vi.fn();
    bus.subscribe('*', () => {
      throw new Error('sync boom');
    });
    bus.subscribe('*', async () => {
      throw new Error('async boom');
    });
    const off = bus.subscribe('job.*', good);
    expect(() => bus.publish({ type: 'job.completed', source: 'core', payload: {} })).not.toThrow();
    await flush();
    expect(good).toHaveBeenCalledOnce();
    expect(errors).toHaveLength(2);
    off();
    bus.publish({ type: 'job.completed', source: 'core', payload: {} });
    await flush();
    expect(good).toHaveBeenCalledOnce();
  });

  it('rolls up to the worst state, ignoring unknown', () => {
    expect(worst([])).toBe('unknown');
    expect(worst(['unknown', 'up'])).toBe('up');
    expect(worst(['up', 'degraded', 'unknown'])).toBe('degraded');
    expect(worst(['down', 'degraded'])).toBe('down');
  });
});

describe.runIf(TEST_DB_URL)('hub services (integration)', () => {
  let h: Awaited<ReturnType<typeof createManagerHarness>>;
  beforeAll(async () => {
    h = await createManagerHarness();
  });
  afterAll(async () => h?.close());

  it('records status transitions once, with rollups through parents', async () => {
    const events: ColonyEvent[] = [];
    const off = h.bus.subscribe('status.changed', (e) => void events.push(e));
    expect(await h.status.set({ subject: 'device:1', source: 'module:ping', state: 'up' })).toBe(
      true,
    );
    expect(await h.status.set({ subject: 'device:1', source: 'module:ping', state: 'up' })).toBe(
      false,
    );
    await h.status.set({
      subject: 'container:web',
      source: 'module:docker',
      state: 'down',
      reason: 'Exited (1)',
      parent: 'device:1',
    });
    await h.status.set({
      subject: 'container:db',
      source: 'module:docker',
      state: 'unknown',
      parent: 'device:1',
    });
    await h.status.set({
      subject: 'device:1',
      source: 'module:snmp',
      state: 'degraded',
      reason: 'Disk 91% full',
    });

    const dev = await h.status.get('device:1');
    expect(dev.state).toBe('down');
    expect(dev.reason).toBe('Exited (1)');
    expect(dev.reports).toHaveLength(4);
    expect((await h.status.get('container:db')).state).toBe('unknown');
    expect((await h.status.get('device:999')).state).toBe('unknown');

    const problems = await h.status.problems();
    expect(problems.map((p) => [p.subject, p.state])).toEqual([
      ['container:web', 'down'],
      ['device:1', 'degraded'],
    ]);

    await flush();
    // New unknown subjects aren't news; the repeated 'up' isn't either.
    expect(events.map((e) => (e.payload as { subject: string }).subject)).toEqual([
      'device:1',
      'container:web',
      'device:1',
    ]);
    const log = await searchActivity(h.db, { action: 'status.changed', subject: 'container:web' });
    expect(log.items[0]?.details).toEqual({ from: null, to: 'down', reason: 'Exited (1)' });
    off();
    await expect(
      h.status.set({ subject: 'bad subject', source: 'core', state: 'up' }),
    ).rejects.toThrow(/Invalid status subject/);

    // A subject with no reports of its own still rolls up its children (a device whose
    // only report comes from its agent).
    await h.status.set({ subject: 'agent:x', source: 'core', state: 'up', parent: 'device:7' });
    expect((await h.status.get('device:7')).state).toBe('up');
  });

  it('runs jobs with progress, retries and failure events', async () => {
    const events: ColonyEvent[] = [];
    h.bus.subscribe('job.*', (e) => void events.push(e));
    let attempts = 0;
    await h.jobs.define(
      'core.test-ok',
      { owner: 'core', title: 'Test job', retries: 0 },
      async (data, ctx) => {
        await ctx.progress(0.5, 'halfway');
        return { echoed: data };
      },
    );
    await h.jobs.define(
      'core.test-flaky',
      { owner: 'core', title: 'Flaky', retries: 1 },
      async () => {
        attempts++;
        throw new Error(`attempt ${attempts} failed`);
      },
    );
    const ok = await h.jobs.enqueue(
      'core.test-ok',
      { n: 1 },
      { actor: { type: 'user', id: 'u1' } },
    );
    const bad = await h.jobs.enqueue('core.test-flaky', null);
    await expect
      .poll(async () => (await h.jobs.get(ok))?.state, { timeout: 15_000 })
      .toBe('completed');
    expect(await h.jobs.get(ok)).toMatchObject({
      progress: 1,
      message: 'halfway',
      result: { echoed: { n: 1 } },
      attempts: 1,
      actorId: 'u1',
    });
    await expect
      .poll(async () => (await h.jobs.get(bad))?.state, { timeout: 30_000, interval: 500 })
      .toBe('failed');
    expect(attempts).toBe(2);
    expect(await h.jobs.get(bad)).toMatchObject({ attempts: 2, error: 'attempt 2 failed' });
    expect(events.map((e) => e.type)).toEqual(['job.completed', 'job.failed']);
    await expect(h.jobs.enqueue('core.nope', null)).rejects.toThrow(/Unknown job queue/);

    const later = await h.jobs.enqueue('core.test-ok', null, { delaySec: 3600 });
    expect(await h.jobs.cancel(later)).toBe(true);
    expect((await h.jobs.get(later))?.state).toBe('cancelled');
    expect(await h.jobs.cancel(later)).toBe(false);
    expect((await h.jobs.list({ owner: 'core' })).length).toBe(3);
  }, 60_000);

  it('searches the activity log by words, filters and pages', async () => {
    for (let i = 0; i < 5; i++) {
      await recordActivity(h.db, {
        actorType: 'user',
        actorId: 'alice',
        action: 'device.update',
        subject: `device:${i}`,
        result: 'ok',
        details: { name: `nas-${i}`, note: 'Replaced fan' },
      });
    }
    await recordActivity(h.db, {
      actorType: 'user',
      actorId: 'bob',
      action: 'auth.login',
      result: 'denied',
    });
    expect((await searchActivity(h.db, { q: 'replaced FAN' })).items).toHaveLength(5);
    expect((await searchActivity(h.db, { q: 'repl' })).items).toHaveLength(5); // prefix
    expect((await searchActivity(h.db, { q: 'nas-3' })).items.map((r) => r.subject)).toEqual([
      'device:3',
    ]);
    expect((await searchActivity(h.db, { q: "fan' & | !:* (" })).items).toHaveLength(5); // operators are stripped
    expect(
      (await searchActivity(h.db, { action: 'auth.', result: 'denied' })).items.map(
        (r) => r.actorId,
      ),
    ).toEqual(['bob']);
    expect(
      (await searchActivity(h.db, { subject: 'device:', actorId: 'alice' })).items,
    ).toHaveLength(5);

    const p1 = await searchActivity(h.db, { actorId: 'alice', limit: 2 });
    expect(p1.items.map((r) => r.subject)).toEqual(['device:4', 'device:3']);
    const p2 = await searchActivity(h.db, { actorId: 'alice', limit: 2, before: p1.next! });
    expect(p2.items.map((r) => r.subject)).toEqual(['device:2', 'device:1']);
    const p3 = await searchActivity(h.db, { actorId: 'alice', limit: 2, before: p2.next! });
    expect(p3.items.map((r) => r.subject)).toEqual(['device:0']);
    expect(p3.next).toBeNull();
  });

  it('records notifications with dedup, cooldown and a rate limit', async () => {
    let now = 1_000_000;
    const n = new NotifyService(h.db, { now: () => now });
    expect(
      await n.send('module:x', { title: 'Disk full', subject: 'device:1', severity: 'warning' }),
    ).toMatchObject({ result: 'sent' });
    expect(await n.send('module:x', { title: 'Disk full', subject: 'device:1' })).toMatchObject({
      result: 'deduplicated',
    });
    expect(await n.send('module:x', { title: 'Disk full', subject: 'device:2' })).toMatchObject({
      result: 'sent',
    });
    now += NOTIFY_LIMITS.cooldownMs;
    expect(await n.send('module:x', { title: 'Disk full', subject: 'device:1' })).toMatchObject({
      result: 'sent',
    });
    now += 60_000;
    const results = [];
    for (let i = 0; i < NOTIFY_LIMITS.perSourcePerMinute + 2; i++)
      results.push((await n.send('module:spam', { title: `n${i}` })).result);
    expect(results.filter((r) => r === 'rate_limited')).toHaveLength(2);
    const log = await searchActivity(h.db, { action: 'notification.sent', actorId: 'module:x' });
    expect(log.items).toHaveLength(3);
    expect(log.items.at(-1)?.details).toEqual({
      title: 'Disk full',
      severity: 'warning',
      channels: [],
    });
  });

  it('lets modules notify through the SDK', async () => {
    const { readPackage } = await import('../modules/package.js');
    const { makePackage, testManifest } = await import('../test/packages.js');
    await h.manager.install(
      readPackage(
        makePackage(testManifest({ id: 'pinger' }), {
          'backend.js':
            "export default { widgets: { go: async (o, { sdk }) => { await sdk.notify({ title: 'Host down', subject: 'device:5', severity: 'critical' }); return 'ok'; } } };",
        }),
      ),
      { source: 'upload', approve: false, actor: { actorType: 'system' } },
    );
    expect(
      await h.manager.supervisor
        .worker('pinger')!
        .call('widget', { provider: 'go', options: {}, widgetId: 't' }),
    ).toBe('ok');
    const log = await searchActivity(h.db, {
      action: 'notification.sent',
      actorId: 'module:pinger',
    });
    expect(log.items[0]).toMatchObject({
      actorType: 'module',
      subject: 'device:5',
      details: { title: 'Host down', severity: 'critical' },
    });
  });
});
