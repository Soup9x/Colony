import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp } from '../test/app.js';
import { TEST_DB_URL } from '../test/db.js';

/**
 * docs/REVERSE_PROXY.md promises: with COLONY_TRUST_PROXY=1 the forwarded host passes the
 * same-origin check and HTTPS gets a Secure cookie; without it, forwarded headers are ignored.
 */
const PASSWORD = 'correct horse battery';
const behindProxy = {
  host: 'colony:8080',
  'x-forwarded-host': 'colony.example.lan',
  'x-forwarded-proto': 'https',
  origin: 'https://colony.example.lan',
};

describe.runIf(TEST_DB_URL)('reverse proxy', () => {
  describe('with COLONY_TRUST_PROXY=1', () => {
    let t: Awaited<ReturnType<typeof createTestApp>>;
    beforeAll(async () => {
      t = await createTestApp({ COLONY_TRUST_PROXY: '1' });
    });
    afterAll(async () => t?.close());

    it('accepts writes from the public origin and marks the cookie Secure', async () => {
      const res = await t.app.inject({
        method: 'POST',
        url: '/api/v1/setup/admin',
        headers: behindProxy,
        payload: { code: t.setupCode, username: 'admin', password: PASSWORD },
      });
      expect(res.statusCode).toBe(200);
      const cookie = res.cookies.find((c) => c.name === 'colony_sid');
      expect(cookie?.secure).toBe(true);
    });
  });

  describe('without trusting the proxy', () => {
    let t: Awaited<ReturnType<typeof createTestApp>>;
    beforeAll(async () => {
      t = await createTestApp();
    });
    afterAll(async () => t?.close());

    it('ignores forwarded headers, so a mismatched origin is blocked', async () => {
      const res = await t.app.inject({
        method: 'POST',
        url: '/api/v1/setup/verify-code',
        headers: behindProxy,
        payload: { code: t.setupCode },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe('bad_origin');
    });
  });
});
