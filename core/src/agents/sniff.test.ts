import http from 'node:http';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSelfSigned, describe as describeCert } from './cert.js';
import { createSniffingServer } from './sniff.js';

describe('single-port TLS sniffing', () => {
  const cert = describeCert(...(Object.values(createSelfSigned()) as [string, string]));
  const app = http.createServer((req, res) => {
    res.end(`${req.url} ${'encrypted' in req.socket ? 'tls' : 'plain'}`);
  });
  const front = createSniffingServer({ http: app, tls: cert });
  let port = 0;
  beforeAll(async () => {
    await new Promise<void>((r) => front.listen(0, '127.0.0.1', r));
    port = (front.address() as AddressInfo).port;
  });
  afterAll(() => {
    front.close();
    app.closeAllConnections();
  });

  const get = (mod: typeof http | typeof https, url: string, opts: https.RequestOptions = {}) =>
    new Promise<string>((resolve, reject) => {
      mod
        .get(url, { ...opts, agent: false }, (res) => {
          let body = '';
          res.on('data', (c: Buffer) => (body += c.toString()));
          res.on('end', () => resolve(body));
        })
        .on('error', reject);
    });

  it('serves plain HTTP and TLS on the same port', async () => {
    expect(await get(http, `http://127.0.0.1:${port}/a`)).toBe('/a plain');
    expect(await get(https, `https://127.0.0.1:${port}/b`, { rejectUnauthorized: false })).toBe(
      '/b tls',
    );
  });

  it('drops a client that never finishes its request headers', async () => {
    const slow = http.createServer(
      { headersTimeout: 500, connectionsCheckingInterval: 100 },
      (_req, res) => res.end('ok'),
    );
    const f = createSniffingServer({ http: slow, tls: null });
    await new Promise<void>((r) => f.listen(0, '127.0.0.1', r));
    try {
      const answer = await new Promise<string>((resolve, reject) => {
        const c = net.connect((f.address() as AddressInfo).port, '127.0.0.1', () =>
          c.write('GET / HTTP/1.1\r\nHost: x\r\n'),
        );
        let out = '';
        c.on('data', (d: Buffer) => (out += d.toString()));
        c.on('close', () => resolve(out));
        c.on('error', reject);
      });
      expect(answer).toMatch(/^HTTP\/1\.1 408/);
    } finally {
      f.close();
      slow.closeAllConnections();
    }
  }, 5000);

  it('presents the certificate agents pin', async () => {
    const seen = await new Promise<string>((resolve, reject) => {
      const req = https.get(
        `https://127.0.0.1:${port}/`,
        { rejectUnauthorized: false, agent: false },
        (res) => {
          const peer = (res.socket as TLSSocket).getPeerX509Certificate();
          res.resume();
          resolve(peer!.fingerprint256.replaceAll(':', '').toLowerCase());
        },
      );
      req.on('error', reject);
    });
    expect(seen).toBe(cert.fingerprint);
  });
});
