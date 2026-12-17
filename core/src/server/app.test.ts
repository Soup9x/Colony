import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';
import { buildApp, type AppState } from './app.js';

function fakePool(ok = true) {
  return {
    query: async () => (ok ? { rows: [] } : Promise.reject(new Error('down'))),
  } as unknown as pg.Pool;
}

async function app(state: AppState, ok = true) {
  return buildApp({
    config: loadConfig({ COLONY_LOG_LEVEL: 'silent' }),
    pool: fakePool(ok),
    state,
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
