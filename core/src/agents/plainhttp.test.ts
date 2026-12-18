import { request as httpsRequest } from 'node:https';
import type { AddressInfo } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../test/app.js';
import { checkAddress } from './address.js';
import { createSelfSigned, describe as describeCert } from './cert.js';
import { createSniffingServer } from './sniff.js';

const TEST_DB_URL = process.env.COLONY_TEST_DATABASE_URL;

/** POST over TLS, accepting only the certificate with `fingerprint` (as the agent does). */
function pinnedPost(port: number, path: string, body: unknown, fingerprint: string | null) {
  return new Promise<{ status: number; body: unknown; fingerprint: string }>((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = httpsRequest(
      {
        host: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        },
        // With a pin, CA checks are replaced by the exact-certificate check below; without
        // one, Node's normal verification applies (and must refuse a self-signed cert).
        rejectUnauthorized: fingerprint === null,
      },
      (res) => {
        let data = '';
        res.on('data', (c: Buffer) => (data += c.toString()));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: data ? JSON.parse(data) : null,
            fingerprint: seen,
          }),
        );
      },
    );
    let seen = '';
    req.on('socket', (s) =>
      (s as TLSSocket).on('secureConnect', () => {
        seen = (s as TLSSocket).getPeerCertificate().fingerprint256.replace(/:/g, '').toLowerCase();
        if (fingerprint !== null && seen !== fingerprint) req.destroy(new Error('pin mismatch'));
      }),
    );
    req.on('error', reject);
    req.end(payload);
  });
}

/**
 * The setup from the bug report: Colony is reached over plain HTTP on the LAN, and an agent
 * enrolls over TLS on that same port, trusting Colony's self-signed certificate only through
 * the fingerprint the install command carries.
 */
describe.runIf(TEST_DB_URL)(
  'enrolling against a self-signed Colony reached over plain HTTP',
  () => {
    let t: Awaited<ReturnType<typeof createTestApp>>;
    let admin: TestClient;
    let port = 0;
    let front: ReturnType<typeof createSniffingServer>;
    const pem = createSelfSigned();
    const cert = describeCert(pem.key, pem.cert);

    beforeAll(async () => {
      t = await createTestApp({}, { agentCert: cert });
      await t.app.ready();
      front = createSniffingServer({ http: t.app.server, tls: cert });
      await new Promise<void>((r) => front.listen(0, '127.0.0.1', () => r()));
      port = (front.address() as AddressInfo).port;
      admin = new TestClient(t.app);
      await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
      await admin.post('/api/v1/setup/admin', {
        code: t.setupCode,
        username: 'admin',
        password: 'correct horse battery staple 9',
      });
    });
    afterAll(async () => {
      front?.close();
      t.app.server.closeAllConnections();
      await t?.close();
    });

    it('serves the web UI over plain HTTP and the agent certificate over TLS on one port', async () => {
      const plain = await fetch(`http://127.0.0.1:${port}/readyz`);
      expect(plain.ok).toBe(true);
      // The address check sees it too (what the UI uses to warn about a dead address).
      expect(await checkAddress(`http://127.0.0.1:${port}`)).toMatchObject({
        resolves: true,
        responds: true,
        problem: null,
      });
    });

    it('enrolls with the fingerprint from the UI, and only with it', async () => {
      const conn = await admin.get('/api/v1/agents/connection');
      expect(conn.body.fingerprint).toBe(cert.fingerprint);
      const token = (await admin.post('/api/v1/agents/tokens', {})).body.token as string;
      const enroll = { token, hostname: 'win-1', os: 'windows', arch: 'amd64', version: '1.0.0' };

      // Normal certificate checks refuse Colony's self-signed certificate.
      await expect(pinnedPost(port, '/agent/enroll', enroll, null)).rejects.toThrow(
        /self.signed|unable to verify/i,
      );
      // A different pin is refused before anything is sent.
      await expect(pinnedPost(port, '/agent/enroll', enroll, 'ab'.repeat(32))).rejects.toThrow(
        /pin mismatch/,
      );

      const res = await pinnedPost(port, '/agent/enroll', enroll, cert.fingerprint);
      expect(res.fingerprint).toBe(cert.fingerprint);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ agentId: expect.stringMatching(/^ag_/) });
    });

    it('reports a dead address instead of handing it out silently', async () => {
      expect(await checkAddress('https://colony.does-not-exist.invalid')).toMatchObject({
        resolves: false,
        responds: false,
        problem: expect.stringContaining("doesn't resolve"),
      });
      expect(await checkAddress('ftp://x')).toMatchObject({ responds: false });
      const r = await admin.post('/api/v1/agents/check-address', {
        url: `http://127.0.0.1:${port}`,
      });
      expect(r.body).toMatchObject({ responds: true });
    });
  },
);
