import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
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
