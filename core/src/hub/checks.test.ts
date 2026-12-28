import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { createTestDatabase, TEST_DB_URL } from '../test/db.js';
import { CHECK_LIMITS, CheckService, ProbeQueue, type Probe } from './checks.js';

describe('ProbeQueue', () => {
  it('keeps the cap whoever adds, and starts the next task as soon as one ends', async () => {
    const q = new ProbeQueue(3);
    let active = 0;
    let peak = 0;
    let ran = 0;
    const task = async () => {
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      ran++;
    };
    await Promise.all(Array.from({ length: 40 }, (_, i) => q.add(`c${i}`, task)));
    expect(ran).toBe(40);
    expect(peak).toBe(3);
    expect(q.size).toBe(0);
  });

  it('adds an id once, survives failures and forgets what is waiting', async () => {
    const q = new ProbeQueue(1);
    const ran: string[] = [];
    let release!: () => void;
    const first = q.add('a', () => new Promise<void>((r) => (release = r)));
    const b = q.add('b', async () => void ran.push('b old'));
    // Waiting: the newer task wins. Running: left alone.
    expect(q.add('b', async () => void ran.push('b new'))).toBe(b);
    expect(q.add('a', async () => void ran.push('a again'))).toBe(first);
    const bad = q.add('c', async () => {
      throw new Error('boom');
    });
    const last = q.add('d', async () => void ran.push('d'));
    expect(q.size).toBe(4);
    await Promise.resolve();
    release();
    await Promise.all([first, b, bad, last]);
    expect(ran).toEqual(['b new', 'd']);

    const hold = q.add('e', () => new Promise<void>((r) => (release = r)));
    const dropped = q.add('f', async () => void ran.push('f'));
    q.clear();
    await dropped;
    expect(q.has('f')).toBe(false);
    await Promise.resolve();
    release();
    await hold;
    expect(ran).toEqual(['b new', 'd']);
  });
});

describe.runIf(TEST_DB_URL)('CheckService (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  let svc: CheckService;
  const published: { type: string; payload: unknown }[] = [];
  let next: Probe = { state: 'up', httpStatus: 200, responseMs: 5, connectMs: 1, reason: null };
  let runs = 0;
  let asked: string | null = null;

  beforeAll(async () => {
    t = await createTestDatabase();
    await runMigrations({
      databaseUrl: t.url,
      dataDir: '/tmp',
      coreVersion: '1.0.0',
      log: { info() {} },
    });
    db = createDb(t.url);
    svc = new CheckService(
      db.db,
      { publish: (e) => void published.push({ type: e.type, payload: e.payload }) as never },
      async (_url, dnsServer) => {
        runs++;
        asked = dnsServer;
        return next;
      },
    );
  });
  afterAll(async () => {
    await db?.pool.end();
    await t?.drop();
  });

  /** Until the checks that `ensure` queued have run and are stored, however slow the machine is. */
  const settle = () => vi.waitFor(() => expect(svc['queue'].size).toBe(0), { timeout: 4000 });

  it('creates a check, runs it at once, and reports state changes as events', async () => {
    const first = await svc.ensure('apps', 'sonarr', {
      url: 'http://sonarr.lan:8989',
      intervalSec: 5,
    });
    // Clamped to the minimum interval; normalized URL.
    expect(first).toMatchObject({
      url: 'http://sonarr.lan:8989/',
      intervalSec: CHECK_LIMITS.minIntervalSec,
      state: 'unknown',
    });
    await settle();
    expect(await svc.get('apps', 'sonarr')).toMatchObject({
      state: 'up',
      httpStatus: 200,
      responseMs: 5,
    });
    expect(published).toEqual([
      { type: 'check.updated', payload: { module: 'apps', key: 'sonarr', state: 'up' } },
    ]);

    // Same URL again: no new run. Not due yet: the tick skips it.
    const before = runs;
    await svc.ensure('apps', 'sonarr', { url: 'http://sonarr.lan:8989/' });
    await svc.tick();
    expect(runs).toBe(before);

    // Due later: runs; down is an event, the same state again isn't.
    next = {
      state: 'down',
      httpStatus: null,
      responseMs: null,
      connectMs: null,
      reason: 'Connection refused',
    };
    await svc.tick(new Date(Date.now() + 61_000));
    expect(await svc.get('apps', 'sonarr')).toMatchObject({
      state: 'down',
      reason: 'Connection refused',
    });
    await svc.tick(new Date(Date.now() + 200_000));
    expect(published.filter((e) => e.type === 'check.updated')).toHaveLength(2);
  });

  it('keeps modules apart, validates URLs and drops checks nobody uses', async () => {
    expect(await svc.get('other', 'sonarr')).toBeNull();
    await expect(svc.ensure('apps', 'x', { url: 'ftp://nas.lan/' })).rejects.toThrow('http(s)');
    await expect(svc.ensure('apps', 'x', { url: 'http://u:p@nas.lan/' })).rejects.toThrow(
      'user name or password',
    );
    await svc.ensure('apps', 'old', { url: 'http://old.lan/' });
    await svc.tick(new Date(Date.now() + CHECK_LIMITS.unusedMs + 60_000));
    expect(await svc.list('apps')).toEqual([]);
  });

  it('takes ping, port and DNS checks, and starts over when the kind changes', async () => {
    next = { state: 'up', httpStatus: null, responseMs: 1, connectMs: null, reason: null };
    await svc.ensure('pulse', 'nas', { url: 'PING://NAS.lan' });
    await settle();
    expect(await svc.get('pulse', 'nas')).toMatchObject({ url: 'ping://nas.lan', state: 'up' });
    next = { ...next, state: 'unknown', responseMs: null, reason: 'Not allowed' };
    expect(await svc.ensure('pulse', 'nas', { url: 'tcp://nas.lan:22' })).toMatchObject({
      state: 'unknown',
      checkedAt: null,
    });
    await settle();
    // Checked, without a verdict: due again after the interval, not at once.
    const r = await svc.get('pulse', 'nas');
    expect(r).toMatchObject({ state: 'unknown', reason: 'Not allowed' });
    expect(r!.checkedAt).not.toBeNull();
    await expect(svc.ensure('pulse', 'x', { url: 'tcp://nas.lan' })).rejects.toThrow(
      'needs a port',
    );
    await svc.removeAll('pulse');
  });

  it('runs a check when asked, without waiting for its turn', async () => {
    next = { state: 'up', httpStatus: 200, responseMs: 1, connectMs: 1, reason: null };
    await svc.ensure('pulse', 'now', { url: 'http://now.lan/' });
    await settle();
    const before = (await svc.get('pulse', 'now'))!;
    const ran = runs;
    next = { ...next, state: 'down', httpStatus: null, responseMs: null, reason: 'Timed out' };
    const r = (await svc.runNow('pulse', 'now'))!;
    expect(runs).toBe(ran + 1);
    expect(r).toMatchObject({ state: 'down', reason: 'Timed out' });
    expect(r.checkedAt! >= before.checkedAt!).toBe(true);
    // Its interval starts again: it isn't due.
    await svc.tick();
    expect(runs).toBe(ran + 1);
    // Only a module's own checks.
    expect(await svc.runNow('apps', 'now')).toBeNull();
    await svc.removeAll('pulse');
  });

  it('starts over with another DNS server, and hands it to the probe', async () => {
    next = { state: 'up', httpStatus: 200, responseMs: 1, connectMs: 1, reason: null };
    const check = { url: 'http://nas.lan/' };
    await svc.ensure('pulse', 'web', check);
    await settle();
    expect(asked).toBeNull();
    expect(
      await svc.ensure('pulse', 'web', { ...check, dnsServer: ' 192.168.1.2:53 ' }),
    ).toMatchObject({ state: 'unknown', checkedAt: null, dnsServer: '192.168.1.2' });
    await settle();
    expect(asked).toBe('192.168.1.2');
    const before = runs;
    await svc.ensure('pulse', 'web', { ...check, dnsServer: '192.168.1.2' });
    await settle();
    expect(runs).toBe(before);
    // Without one again: back to Colony's own.
    expect(await svc.ensure('pulse', 'web', check)).toMatchObject({ dnsServer: null });
    await settle();
    expect(asked).toBeNull();
    await expect(svc.ensure('pulse', 'web', { ...check, dnsServer: 'pihole' })).rejects.toThrow(
      'IP address',
    );
    await svc.removeAll('pulse');
  });

  it('removes all of a module on uninstall', async () => {
    await svc.ensure('gone', 'a', { url: 'http://a.lan/' });
    await svc.removeAll('gone');
    expect(await svc.list('gone')).toEqual([]);
  });
});
