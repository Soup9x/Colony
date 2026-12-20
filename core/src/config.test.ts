import fastify from 'fastify';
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

  it('trusts no proxy, any proxy, or only the listed ones', async () => {
    const trust = (v?: string) =>
      loadConfig(v === undefined ? {} : { COLONY_TRUST_PROXY: v }).trustProxy;
    expect([trust(), trust('0'), trust(''), trust('no')]).toEqual([false, false, false, false]);
    expect([trust('1'), trust('true')]).toEqual([true, true]);
    expect(trust(' 172.18.0.5, 10.0.0.0/8 ,fd00::/8')).toBe('172.18.0.5,10.0.0.0/8,fd00::/8');
    for (const bad of ['proxy.lan', '10.0.0.0/33', '1.2.3', '10.0.0.1,,', '2']) {
      expect(() => trust(bad), bad).toThrow(/COLONY_TRUST_PROXY/);
    }

    // What the list means to the server: forwarded addresses count only from those peers.
    const app = fastify({ trustProxy: trust('10.0.0.0/8') });
    app.get('/', (req) => req.ip);
    const ip = async (remoteAddress: string) =>
      (await app.inject({ url: '/', remoteAddress, headers: { 'x-forwarded-for': '203.0.113.9' } }))
        .body;
    expect(await ip('10.1.2.3')).toBe('203.0.113.9');
    expect(await ip('192.168.1.50')).toBe('192.168.1.50');
  });

  it('rejects invalid values with a readable message', () => {
    expect(() => loadConfig({ COLONY_LISTEN_PORT: '99999' })).toThrow(/COLONY_LISTEN_PORT/);
  });
});
