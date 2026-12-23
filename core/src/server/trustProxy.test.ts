import fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { connectionInfo, proxyTrust } from './trustProxy.js';

/** What `req.ip` is for a request from `peer` carrying this X-Forwarded-For. */
async function seen(
  env: boolean | string,
  extra: string[],
  peer: string,
  forwardedFor?: string,
): Promise<string> {
  const app = fastify({ trustProxy: proxyTrust(env, () => extra) });
  app.get('/', (req) => req.ip);
  const headers = forwardedFor ? { 'x-forwarded-for': forwardedFor } : {};
  return (await app.inject({ url: '/', remoteAddress: peer, headers })).body;
}

describe('trusted proxies', () => {
  it('ignores forwarded addresses unless the sender is trusted', async () => {
    expect(await seen(false, [], '172.18.0.1', '203.0.113.9')).toBe('172.18.0.1');
    expect(await seen(false, ['172.18.0.9'], '172.18.0.1', '203.0.113.9')).toBe('172.18.0.1');
    expect(await seen('10.0.0.0/8', [], '192.168.1.5', '203.0.113.9')).toBe('192.168.1.5');
  });

  it("takes the visitor's address from a trusted one, listed or from the environment", async () => {
    expect(await seen(false, ['172.18.0.1'], '172.18.0.1', '203.0.113.9')).toBe('203.0.113.9');
    expect(await seen(false, ['172.18.0.0/16'], '::ffff:172.18.0.1', '2001:db8::7')).toBe(
      '2001:db8::7',
    );
    expect(await seen('10.0.0.0/8', ['172.18.0.1'], '172.18.0.1', '203.0.113.9')).toBe(
      '203.0.113.9',
    );
    expect(await seen(true, [], '172.18.0.1', '203.0.113.9')).toBe('203.0.113.9');
  });

  it("doesn't believe what a visitor put in the header before the proxy added theirs", async () => {
    const forged = '198.51.100.1, 203.0.113.9';
    for (const env of [true, '172.18.0.0/16'])
      expect(await seen(env, [], '172.18.0.1', forged)).toBe('203.0.113.9');
    expect(await seen(false, ['172.18.0.1'], '172.18.0.1', forged)).toBe('203.0.113.9');
    // Two proxies on the LAN in a row still work with COLONY_TRUST_PROXY=1.
    expect(await seen(true, [], '172.18.0.1', `${forged}, 192.168.1.4`)).toBe('203.0.113.9');
  });

  it('follows changes to the list, and says how the asker is connected', async () => {
    let list: string[] = [];
    const trust = proxyTrust(false, () => list);
    const app = fastify({ trustProxy: trust });
    app.get('/', (req) => connectionInfo(req, trust));
    const ask = async () =>
      (
        await app.inject({
          url: '/',
          remoteAddress: '172.18.0.1',
          headers: { 'x-forwarded-for': '203.0.113.9', 'cf-ray': 'x' },
        })
      ).json();
    expect(await ask()).toEqual({
      address: '172.18.0.1',
      peer: '172.18.0.1',
      forwarded: true,
      trusted: false,
      cloudflare: true,
    });
    list = ['172.18.0.1'];
    expect(await ask()).toMatchObject({ address: '203.0.113.9', trusted: true });
  });
});
