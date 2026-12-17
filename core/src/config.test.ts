import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('works with no environment at all (manual Compose path)', () => {
    const c = loadConfig({});
    expect(c.databaseUrl).toBe('postgres://colony:colony-internal@db:5432/colony');
    expect(c.listenPort).toBe(8080);
    expect(c.dataDir).toBe('/data');
    expect(c.safeMode).toBe(false);
  });

  it('prefers COLONY_DATABASE_URL and parses booleans', () => {
    const c = loadConfig({
      COLONY_DATABASE_URL: 'postgres://a:b@h:1/x',
      COLONY_SAFE_MODE: '1',
      COLONY_DB_PASSWORD: 'p@ss',
    });
    expect(c.databaseUrl).toBe('postgres://a:b@h:1/x');
    expect(c.safeMode).toBe(true);
  });

  it('url-encodes password parts and treats empty values as unset', () => {
    const c = loadConfig({ COLONY_DB_PASSWORD: 'p@ss/w', COLONY_MASTER_KEY: '' });
    expect(c.databaseUrl).toContain('p%40ss%2Fw');
    expect(c.masterKeyEnv).toBeUndefined();
  });

  it('rejects invalid values with a readable message', () => {
    expect(() => loadConfig({ COLONY_LISTEN_PORT: '99999' })).toThrow(/COLONY_LISTEN_PORT/);
  });
});
