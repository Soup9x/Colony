import { once } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSelfSigned } from '../agents/cert.js';
import { moduleFetch, type Resolver, type StreamSink } from './http.js';

/** The guard refuses loopback, so the test server listens on this machine's LAN address. */
const lan = Object.values(networkInterfaces())
  .flat()
  .find((a) => a && a.family === 'IPv4' && !a.internal)?.address;

/** Bytes that are not valid UTF-8, as in any picture. */
const PICTURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x80]);

describe.skipIf(!lan)('sdk.http.fetch', () => {
  const seen: { host: string; url: string; method: string; auth: string | undefined }[] = [];
  const server = http.createServer((req, res) => {
    seen.push({
      host: req.headers.host ?? '',
      url: req.url ?? '',
      method: req.method ?? '',
      auth: req.headers.authorization,
    });
    const to = new URL(req.url ?? '/', 'http://x').searchParams.get('to');
    if (req.url === '/picture') {
      return res.writeHead(200, { 'content-type': 'image/png' }).end(PICTURE);
    }
    if (to) return res.writeHead(req.url?.startsWith('/307') ? 307 : 302, { location: to }).end();
    res.writeHead(200, { 'content-type': 'text/plain' }).end(`hello from ${req.headers.host}`);
  });
  let port = 0;
  /** Every `*.test` name is this machine; `inside.test` is the loopback interface. */
  const resolver: Resolver = (hostname, cb) =>
    cb(null, [{ address: hostname === 'inside.test' ? '127.0.0.1' : lan!, family: 4 }]);
  const at = (host: string, path = '/') => `http://${host}:${port}${path}`;
  const via = (host: string, to: string, kind = '') =>
    at(host, `/${kind}?to=${encodeURIComponent(to)}`);

  beforeAll(async () => {
    server.listen(0, lan);
    await once(server, 'listening');
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.close();
  });

  it('follows a redirect between allowed hosts, without the credentials for the first', async () => {
    seen.length = 0;
    const r = await moduleFetch(
      { url: via('a.test', at('b.test', '/feed')), headers: { authorization: 'Bearer x' } },
      [`a.test:${port}`, `b.test:${port}`],
      resolver,
    );
    expect(r.body).toBe(`hello from b.test:${port}`);
    expect(seen.map((s) => s.auth)).toEqual(['Bearer x', undefined]);
  });

  it('returns a file unharmed as base64', async () => {
    const get = (encoding?: 'base64') =>
      moduleFetch(
        { url: at('a.test', '/picture'), ...(encoding ? { encoding } : {}) },
        [`a.test:${port}`],
        resolver,
      );
    expect((await get('base64')).body).toBe(PICTURE.toString('base64'));
    expect(Buffer.from((await get()).body)).not.toEqual(PICTURE);
  });

  it('refuses a redirect to a host a fixed allowlist does not name', async () => {
    await expect(
      moduleFetch({ url: via('a.test', at('elsewhere.test')) }, [`a.test:${port}`], resolver),
    ).rejects.toMatchObject({
      code: 'ERR_PERMISSION',
      message: expect.stringContaining(`elsewhere.test:${port} (redirected from a.test:${port})`),
    });
  });

  it('follows a feed the admin entered in a widget wherever it redirects', async () => {
    const allow = [`feed.test:${port}`, 'api.example.com'];
    const opts = { openRedirectsFrom: [`feed.test:${port}`] };
    const r = await moduleFetch(
      { url: via('feed.test', via('cdn.test', at('other.test', '/feed.xml'))) },
      allow,
      resolver,
      opts,
    );
    expect(r.status).toBe(200);
    expect(r.body).toBe(`hello from other.test:${port}`);

    // ...but not to this machine itself, by name or by address,
    for (const target of [at('inside.test'), at('127.0.0.1'), at('[::1]'), at('169.254.169.254')])
      await expect(
        moduleFetch({ url: via('feed.test', target) }, allow, resolver, opts),
      ).rejects.toMatchObject({ code: 'ERR_PERMISSION' });
    // not for requests that send something,
    await expect(
      moduleFetch(
        { url: via('feed.test', at('other.test'), '307'), method: 'POST', body: 'x' },
        allow,
        resolver,
        opts,
      ),
    ).rejects.toMatchObject({ code: 'ERR_PERMISSION' });
    // and not when the request started at one of the module's fixed hosts.
    await expect(
      moduleFetch(
        { url: via('fixed.test', at('other.test')) },
        [...allow, `fixed.test:${port}`],
        resolver,
        opts,
      ),
    ).rejects.toMatchObject({ code: 'ERR_PERMISSION' });
    // The first address is never outside the allowlist.
    await expect(
      moduleFetch({ url: at('other.test') }, allow, resolver, opts),
    ).rejects.toMatchObject({ code: 'ERR_PERMISSION' });
  });

  it('lets a host move a request from http to https, whatever port the allowlist names', async () => {
    const plain = http.createServer((req, res) =>
      res
        .writeHead(301, {
          location:
            req.url === '/away' ? 'https://b.test/feed' : `https://${req.headers.host}/feed`,
        })
        .end(),
    );
    // Port 80 needs privileges this test may not have; then there is nothing to check.
    const listening = await new Promise<boolean>((resolve) => {
      plain.once('error', () => resolve(false));
      plain.listen(80, lan, () => resolve(true));
    });
    if (!listening) return;
    try {
      // Nothing listens on 443 here: getting as far as connecting is the point.
      await expect(
        moduleFetch({ url: 'http://feed.test/' }, ['feed.test:80'], resolver),
      ).rejects.toMatchObject({ code: 'ERR_HTTP' });
      // Another host is still another host.
      await expect(
        moduleFetch({ url: 'http://feed.test/away' }, ['feed.test:80'], resolver),
      ).rejects.toMatchObject({ code: 'ERR_PERMISSION' });
    } finally {
      plain.close();
    }
  });
});

describe.skipIf(!lan)('sdk.http.fetch caCert', () => {
  const own = createSelfSigned(new Date(), { dnsNames: ['stratum.test'] });
  const other = createSelfSigned(new Date(), { dnsNames: ['stratum.test'] });
  const server = https.createServer({ key: own.key, cert: own.cert }, (req, res) =>
    res.writeHead(200, { 'content-type': 'text/plain' }).end('verified'),
  );
  let port = 0;
  const resolver: Resolver = (_hostname, cb) => cb(null, [{ address: lan!, family: 4 }]);
  const url = (host = 'stratum.test') => `https://${host}:${port}/`;

  beforeAll(async () => {
    server.listen(0, lan);
    await once(server, 'listening');
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => {
    server.close();
  });

  it('refuses a self-signed certificate it was not given', async () => {
    await expect(moduleFetch({ url: url() }, ['stratum.test'], resolver)).rejects.toMatchObject({
      code: 'ERR_HTTP',
    });
  });

  it('trusts the certificate it is given', async () => {
    const res = await moduleFetch({ url: url(), caCert: own.cert }, ['stratum.test'], resolver);
    expect(res.body).toBe('verified');
  });

  it('still refuses a different certificate, and a name the certificate is not for', async () => {
    await expect(
      moduleFetch({ url: url(), caCert: other.cert }, ['stratum.test'], resolver),
    ).rejects.toMatchObject({ code: 'ERR_HTTP' });
    await expect(
      moduleFetch({ url: url('elsewhere.test'), caCert: own.cert }, ['elsewhere.test'], resolver),
    ).rejects.toMatchObject({ code: 'ERR_HTTP' });
  });

  it('trusts a given certificate that someone else issued, for its own name only', async () => {
    const issued = createSelfSigned(new Date(), { dnsNames: ['esxi.test'], issuer: 'Installer' });
    const esxi = https.createServer({ key: issued.key, cert: issued.cert }, (req, res) =>
      res.end('verified'),
    );
    esxi.listen(0, lan);
    await once(esxi, 'listening');
    const at = (host: string) => `https://${host}:${(esxi.address() as AddressInfo).port}/`;
    const get = (host: string, caCert?: string) =>
      moduleFetch({ url: at(host), ...(caCert ? { caCert } : {}) }, [host], resolver);
    try {
      expect((await get('esxi.test', issued.cert)).body).toBe('verified');
      for (const refused of [
        get('esxi.test'),
        get('esxi.test', own.cert),
        get('other.test', issued.cert),
      ]) {
        await expect(refused).rejects.toMatchObject({ code: 'ERR_HTTP' });
      }
    } finally {
      esxi.close();
    }
  });

  it('rejects text that is not a certificate', async () => {
    await expect(
      moduleFetch({ url: url(), caCert: 'not a cert' }, ['stratum.test'], resolver),
    ).rejects.toMatchObject({ code: 'ERR_INVALID' });
  });
});

describe.skipIf(!lan)('sdk.http.stream', () => {
  let closed: Promise<unknown> = Promise.resolve();
  const server = http.createServer((req, res) => {
    closed = once(res, 'close');
    if (req.url === '/busy') return res.writeHead(503).end('{"error":"busy"}');
    res.writeHead(200);
    if (req.url === '/silent') return res.flushHeaders();
    // "é" cut in half between two writes.
    const bytes = Buffer.from('café ');
    res.write(bytes.subarray(0, 4));
    setTimeout(() => {
      res.write(bytes.subarray(4));
      if (req.url === '/open') return;
      setTimeout(() => res.end('noir'), 30);
    }, 30);
  });
  const resolver: Resolver = (_hostname, cb) => cb(null, [{ address: lan!, family: 4 }]);
  const run = (path: string, stream: Partial<StreamSink> & Pick<StreamSink, 'onText'>) =>
    moduleFetch(
      { url: `http://ai.test:${(server.address() as AddressInfo).port}${path}` },
      ['ai.test'],
      resolver,
      { stream },
    );

  beforeAll(async () => {
    server.listen(0, lan);
    await once(server, 'listening');
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('hands over the text as it arrives, characters whole', async () => {
    const got: string[] = [];
    const r = await run('/', { onText: (t) => got.push(t) });
    expect(got).toEqual(['caf', 'é ', 'noir']);
    expect(r).toMatchObject({ status: 200, ok: true, body: '' });
  });

  it('returns the body of a refusal instead of streaming it', async () => {
    const got: string[] = [];
    const r = await run('/busy', { onText: (t) => got.push(t) });
    expect(r).toMatchObject({ status: 503, ok: false, body: '{"error":"busy"}' });
    expect(got).toEqual([]);
  });

  it('gives up on a server that falls silent', async () => {
    await expect(run('/silent', { onText() {}, idleTimeoutMs: 100 })).rejects.toMatchObject({
      code: 'ERR_TIMEOUT',
    });
  });

  it('stops when asked, and hangs up on the server', async () => {
    const abort = new AbortController();
    let text = '';
    await expect(
      run('/open', {
        signal: abort.signal,
        onText: (t) => {
          text += t;
          if (text === 'café ') abort.abort();
        },
      }),
    ).rejects.toMatchObject({ code: 'ERR_ABORTED' });
    await closed;
    expect(text).toBe('café ');
  });
});
