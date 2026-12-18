import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { createTestDatabase, TEST_DB_URL } from '../test/db.js';
import { CHECK_LIMITS, CheckService, probe, type Probe } from './checks.js';

describe('probe', () => {
  let server: Server;
  let base = '';
  beforeAll(async () => {
    server = createServer((req, res) => {
      const code = Number(req.url?.slice(1)) || 200;
      res.writeHead(code).end('body nobody reads');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('is up for any answer below 500, with timings', async () => {
    for (const code of [200, 302, 401, 404]) {
      const r = await probe(`${base}/${code}`);
      expect(r).toMatchObject({ state: 'up', httpStatus: code, reason: null });
      expect(r.responseMs).toBeGreaterThanOrEqual(0);
      expect(r.connectMs).toBeGreaterThanOrEqual(0);
    }
  });

  it('is down for 5xx and when nothing answers', async () => {
    expect(await probe(`${base}/503`)).toMatchObject({
      state: 'down',
      httpStatus: 503,
      reason: 'HTTP 503',
    });
    // Port 9 (discard) on loopback is closed in test environments.
    expect(await probe('http://127.0.0.1:9/')).toMatchObject({
      state: 'down',
      httpStatus: null,
      connectMs: null,
      reason: 'Connection refused',
    });
  });
});

describe.runIf(TEST_DB_URL)('CheckService (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  let svc: CheckService;
  const published: { type: string; payload: unknown }[] = [];
  let next: Probe = { state: 'up', httpStatus: 200, responseMs: 5, connectMs: 1, reason: null };
  let runs = 0;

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
      async () => {
        runs++;
        return next;
      },
    );
  });
  afterAll(async () => {
    await db?.pool.end();
    await t?.drop();
  });

  const settle = () => new Promise((r) => setTimeout(r, 50));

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

  it('removes all of a module on uninstall', async () => {
    await svc.ensure('gone', 'a', { url: 'http://a.lan/' });
    await svc.removeAll('gone');
    expect(await svc.list('gone')).toEqual([]);
  });
});
