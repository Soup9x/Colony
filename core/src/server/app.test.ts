import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createLimiters } from '../auth/rateLimit.js';
import { loadConfig } from '../config.js';
import type { Db } from '../db/client.js';
import type { Hub } from '../hub/hub.js';
import { SecretBox } from '../secrets/secretBox.js';
import type { SettingsStore } from '../settings/settings.js';
import { buildApp, type AppState } from './app.js';

function fakePool(ok = true) {
  return {
    query: async () => (ok ? { rows: [] } : Promise.reject(new Error('down'))),
  } as unknown as pg.Pool;
}

async function app(state: AppState, ok = true) {
  const key = Buffer.alloc(32);
  return buildApp({
    config: loadConfig({ COLONY_LOG_LEVEL: 'silent' }),
    pool: fakePool(ok),
    db: {} as Db,
    state,
    masterKey: key,
    secretBox: new SecretBox(key),
    settings: {} as SettingsStore,
    limiters: createLimiters(),
    hub: {} as Hub,
  });
}

describe('health endpoints', () => {
  it('/healthz is always ok and carries the version header', async () => {
    const a = await app({ ready: false });
    const r = await a.inject('/healthz');
    expect(r.statusCode).toBe(200);
    expect(r.headers['x-colony-version']).toBeDefined();
  });

  it('/readyz is 503 while starting, 200 when ready, 503 if the DB is gone', async () => {
    expect((await (await app({ ready: false })).inject('/readyz')).statusCode).toBe(503);
    expect((await (await app({ ready: true })).inject('/readyz')).json()).toMatchObject({
      status: 'ready',
    });
    const down = await (await app({ ready: true }, false)).inject('/readyz');
    expect(down.statusCode).toBe(503);
    expect(down.json().status).toBe('database-unavailable');
  });
});

describe('while starting', () => {
  it('the API says so, and the UI and health checks still answer', async () => {
    const a = await app({ ready: false });
    const r = await a.inject('/api/v1/boards');
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ error: 'starting', retryAfter: 2 });
    expect(r.headers['retry-after']).toBe('2');
    expect((await a.inject('/%61pi/v1/auth/me')).statusCode).toBe(503);
    expect((await a.inject('/healthz')).statusCode).toBe(200);
    expect((await a.inject({ url: '/', headers: { accept: 'text/html' } })).statusCode).toBe(404);
  });
});

describe('default access', () => {
  it('closes unknown API routes but not the UI fallback', async () => {
    const a = await app({ ready: true });
    expect((await a.inject('/api/v1/whatever')).statusCode).toBe(401);
    // No web dir in tests: non-API paths get a plain 404, not a 401.
    expect(
      (await a.inject({ url: '/board/home', headers: { accept: 'text/html' } })).statusCode,
    ).toBe(404);
  });

  it('goes by the matched route, not by how the path was spelled', async () => {
    const a = await app({ ready: true });
    // The router decodes the path before matching, so each of these reaches a signed-in route.
    for (const url of ['/%61pi/v1/boards', '/a%70i/v1/boards', '/%61pi/v1/icons/sets']) {
      expect((await a.inject(url)).statusCode, url).toBe(401);
    }
    const r = await a.inject({
      method: 'POST',
      url: '/%61pi/v1/auth/2fa/backup-codes',
      headers: { origin: 'http://localhost', host: 'localhost' },
      payload: {},
    });
    expect([401, 403]).toContain(r.statusCode);
  });

  it('refuses a signed-out caller before reading the body', async () => {
    const a = await app({ ready: true });
    const headers = { origin: 'http://localhost', host: 'localhost' };
    // A body that can't be parsed (or is over the limit) would answer 400 or 413 if it were read.
    const bad = await a.inject({
      method: 'POST',
      url: '/api/v1/devices',
      headers: { ...headers, 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(bad.statusCode).toBe(401);
    for (const url of ['/api/v1/modules/upload', '/api/v1/uploads']) {
      const big = await a.inject({
        method: 'POST',
        url,
        headers: { ...headers, 'content-type': 'application/octet-stream' },
        payload: Buffer.alloc(21 * 1024 * 1024),
      });
      expect(big.statusCode, url).toBe(401);
      expect(big.json().error).toBe('unauthorized');
    }
    // Public routes still read theirs.
    const login = await a.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { ...headers, 'content-type': 'application/json' },
      payload: '{not json',
    });
    expect(login.statusCode).toBe(400);
  });
});
