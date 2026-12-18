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

describe('default access', () => {
  it('closes unknown API routes but not the UI fallback', async () => {
    const a = await app({ ready: true });
    expect((await a.inject('/api/v1/whatever')).statusCode).toBe(401);
    // No web dir in tests: non-API paths get a plain 404, not a 401.
    expect(
      (await a.inject({ url: '/board/home', headers: { accept: 'text/html' } })).statusCode,
    ).toBe(404);
  });
});
