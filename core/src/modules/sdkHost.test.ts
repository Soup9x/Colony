import { createServer, type Server } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { createServer as createPlainTlsServer, type TLSSocket } from 'node:tls';
import type { AddressInfo } from 'node:net';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSelfSigned } from '../agents/cert.js';
import { secrets } from '../db/schema/index.js';
import { createModuleHarness } from '../test/modules.js';
import { TEST_DB_URL } from '../test/db.js';
import { hostAllowed, isSensitiveAddress } from './http.js';

/** Module code that runs `body` (with `sdk` in scope) and returns {ok, value} or {error, code}. */
const backend = (body: string) => `export default { widgets: { run: async (opts, { sdk }) => {
  try { return { ok: true, value: await (async () => { ${body} })() }; }
  catch (e) { return { ok: false, code: e.code, error: e.message }; }
} } };`;

describe('host allowlist matching', () => {
  it('matches exact hosts, wildcards and ports', () => {
    const u = (s: string) => new URL(s);
    expect(hostAllowed(u('https://api.example.com/x'), ['api.example.com'])).toBe(true);
    expect(hostAllowed(u('https://api.example.com:8443/x'), ['api.example.com'])).toBe(true);
    expect(hostAllowed(u('https://evil.com/api.example.com'), ['api.example.com'])).toBe(false);
    expect(hostAllowed(u('https://api.example.com.evil.com/'), ['api.example.com'])).toBe(false);
    expect(hostAllowed(u('http://nas.lan/'), ['*.lan'])).toBe(true);
    expect(hostAllowed(u('http://lan/'), ['*.lan'])).toBe(false);
    expect(hostAllowed(u('http://xlan/'), ['*.lan'])).toBe(false);
    expect(hostAllowed(u('https://nas.local:8443/'), ['nas.local:8443'])).toBe(true);
    expect(hostAllowed(u('https://nas.local/'), ['nas.local:8443'])).toBe(false);
  });

  it('flags loopback, link-local and unspecified addresses', () => {
    for (const a of [
      '127.0.0.1',
      '127.5.5.5',
      '0.0.0.0',
      '169.254.169.254',
      '::1',
      '::',
      'fe80::1',
      '::ffff:127.0.0.1',
    ]) {
      expect(isSensitiveAddress(a), a).toBe(true);
    }
    for (const a of ['192.168.1.10', '10.0.0.1', '172.17.0.2', '8.8.8.8', 'fd00::1']) {
      expect(isSensitiveAddress(a), a).toBe(false);
    }
  });
});

describe.runIf(TEST_DB_URL)('SDK host (integration, real sandboxed workers)', () => {
  let h: Awaited<ReturnType<typeof createModuleHarness>>;
  let server: Server;
  let port = 0;
  const hits: string[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      hits.push(req.url ?? '');
      if (req.url === '/redirect-out') {
        res.writeHead(302, { location: 'http://evil.example/' }).end();
      } else if (req.url === '/redirect-in') {
        res.writeHead(302, { location: '/json' }).end();
      } else if (req.url === '/stream') {
        res.writeHead(200).write('one ');
        setTimeout(() => res.write('two '), 30);
        setTimeout(() => res.end('three'), 60);
      } else if (req.url === '/endless') {
        res.writeHead(200).write('tick ');
        const more = setInterval(() => res.write('tick '), 20);
        res.on('close', () => clearInterval(more));
      } else if (req.url === '/big') {
        res.writeHead(200);
        res.end(Buffer.alloc(6 * 1024 * 1024, 120));
      } else {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ hi: 'there', method: req.method }));
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
    // "sneaky.example" resolves to loopback: a DNS-rebinding style attempt.
    h = await createModuleHarness({
      resolver: (host, cb) =>
        host === 'sneaky.example' || host === 'localhost'
          ? cb(null, [{ address: '127.0.0.1', family: 4 }])
          : cb(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }), []),
    });
  });
  afterAll(async () => {
    await h?.close();
    server?.close();
  });

  describe('kv', () => {
    it('stores JSON per module, lists by prefix, expires and isolates modules', async () => {
      const a = await h.start(
        'kva',
        backend(`
          await sdk.kv.set('cfg:a', { n: 1 });
          await sdk.kv.set('cfg:b', [1, 2]);
          await sdk.kv.set('cfg%x', 'literal percent');
          await sdk.kv.set('tmp', 1, { ttlSec: 1 });
          const got = await sdk.kv.get('cfg:a');
          const list = await sdk.kv.list('cfg:');
          await sdk.kv.delete('cfg:b');
          return { got, list: list.map((x) => x.key), after: await sdk.kv.get('cfg:b'), missing: await sdk.kv.get('nope') };
        `),
      );
      expect(await a()).toStrictEqual({
        ok: true,
        // Missing values are undefined in the module (as the SDK types say), so the reply
        // carries no `after` or `missing`.
        value: { got: { n: 1 }, list: ['cfg:a', 'cfg:b'] },
      });

      const b = await h.start(
        'kvb',
        backend(`return { a: await sdk.kv.get('cfg:a'), all: await sdk.kv.list() };`),
      );
      expect(await b()).toStrictEqual({ ok: true, value: { all: [] } });

      await new Promise((r) => setTimeout(r, 1100));
      const later = await h.start('kva', backend(`return sdk.kv.get('tmp');`));
      expect(await later()).toStrictEqual({ ok: true });
    });

    it('enforces size limits and validates arguments', async () => {
      const run = await h.start(
        'kvlimits',
        backend(`return sdk.kv.set('big', 'x'.repeat(300 * 1024));`),
      );
      expect(await run()).toMatchObject({ ok: false, code: 'ERR_TOO_LARGE' });
      const bad = await h.start('kvbad', backend(`return sdk.kv.get('');`));
      expect(await bad()).toMatchObject({ ok: false, code: 'ERR_INVALID' });
    });
  });

  describe('secrets', () => {
    it('is denied without the secrets permission', async () => {
      const run = await h.start('nosecrets', backend(`return sdk.secrets.set('token', 'abc');`));
      expect(await run()).toMatchObject({
        ok: false,
        code: 'ERR_PERMISSION',
        error: expect.stringContaining('"secrets"'),
      });
      const get = await h.start('nosecrets', backend(`return sdk.secrets.get('token');`));
      expect(await get()).toMatchObject({ ok: false, code: 'ERR_PERMISSION' });
    });

    it('stores secrets encrypted and scoped to the module', async () => {
      const run = await h.start(
        'vault',
        backend(`await sdk.secrets.set('token', 'hunter2'); return sdk.secrets.get('token');`),
        { secrets: true },
      );
      expect(await run()).toEqual({ ok: true, value: 'hunter2' });
      const [row] = await h.db
        .select()
        .from(secrets)
        .where(and(eq(secrets.owner, 'module:vault'), eq(secrets.name, 'token')));
      expect(row?.value).toMatch(/^v1:/);
      expect(row?.value).not.toContain('hunter2');

      const other = await h.start('othervault', backend(`return sdk.secrets.get('token');`), {
        secrets: true,
      });
      expect(await other()).toStrictEqual({ ok: true });

      // A row copied to another owner doesn't decrypt (AAD binds owner and name).
      await h.db
        .insert(secrets)
        .values({ owner: 'module:othervault', name: 'token', value: row!.value });
      expect(await other()).toMatchObject({ ok: false });
    });
  });

  describe('http', () => {
    it('is denied with no network permission', async () => {
      const run = await h.start(
        'offline',
        backend(`return sdk.http.fetch('http://127.0.0.1:${port}/json');`),
      );
      expect(await run()).toMatchObject({
        ok: false,
        code: 'ERR_PERMISSION',
        error: expect.stringContaining('"network"'),
      });
    });

    it("checks the certificate whatever the module asks for, and trusts only the admin's", async () => {
      const own = createSelfSigned(new Date(), { dnsNames: ['localhost'] });
      const auth: (string | undefined)[] = [];
      const tls = createTlsServer({ key: own.key, cert: own.cert }, (req, res) => {
        auth.push(req.headers.authorization);
        res.end('hi');
      });
      await new Promise<void>((done) => tls.listen(0, '127.0.0.1', done));
      try {
        const run = await h.start(
          'careless',
          backend(`return (await sdk.http.fetch(opts.url, opts.init)).body;`),
          { network: ['localhost'] },
        );
        const url = `https://localhost:${(tls.address() as AddressInfo).port}/`;
        const headers = { authorization: 'Bearer s3cret' };
        // The option of older module APIs: refused like any other, and it says why.
        expect(await run({ url, init: { headers, insecureTls: true } })).toMatchObject({
          ok: false,
          code: 'ERR_HTTP',
          error: expect.stringContaining('insecureTls was removed'),
        });
        expect(await run({ url, init: { headers } })).toMatchObject({
          ok: false,
          error: expect.stringMatching(/SELF_SIGNED_CERT$/),
        });
        // The secret never left.
        expect(auth).toEqual([]);
        expect(await run({ url, init: { headers, caCert: own.cert } })).toEqual({
          ok: true,
          value: 'hi',
        });
      } finally {
        tls.close();
      }
    });

    it('allows approved hosts only, re-checking redirects', async () => {
      const run = await h.start(
        'web',
        backend(
          `const r = await sdk.http.fetch(opts.url, opts.init); return { status: r.status, json: r.json() };`,
        ),
        { network: ['127.0.0.1'] },
      );
      expect(await run({ url: `http://127.0.0.1:${port}/json` })).toEqual({
        ok: true,
        value: { status: 200, json: { hi: 'there', method: 'GET' } },
      });
      expect(
        await run({ url: `http://127.0.0.1:${port}/json`, init: { method: 'POST', body: '{}' } }),
      ).toMatchObject({
        ok: true,
        value: { json: { method: 'POST' } },
      });
      expect(await run({ url: `http://127.0.0.1:${port}/redirect-in` })).toMatchObject({
        ok: true,
        value: { status: 200 },
      });
      expect(await run({ url: `http://127.0.0.1:${port}/redirect-out` })).toMatchObject({
        ok: false,
        code: 'ERR_PERMISSION',
        error: expect.stringContaining('evil.example'),
      });
      expect(await run({ url: 'https://example.com/' })).toMatchObject({
        ok: false,
        code: 'ERR_PERMISSION',
      });
      expect(await run({ url: 'file:///etc/passwd' })).toMatchObject({ ok: false });
      expect(await run({ url: `http://127.0.0.1:${port}/big` })).toMatchObject({
        ok: false,
        code: 'ERR_TOO_LARGE',
      });
    });

    it('streams an answer into the sandbox, and stops one when asked', async () => {
      const run = await h.start(
        'streamer',
        backend(`
          const got = [];
          const abort = new AbortController();
          const r = await sdk.http.stream(opts.url, { signal: abort.signal }, (text) => {
            got.push(text);
            if (opts.stopAt === got.length) abort.abort();
            if (opts.throwAt === got.length) throw new Error('enough');
          });
          return { got, status: r.status, body: r.body };
        `),
        { network: ['127.0.0.1'] },
      );
      expect(await run({ url: `http://127.0.0.1:${port}/stream` })).toEqual({
        ok: true,
        value: { got: ['one ', 'two ', 'three'], status: 200, body: '' },
      });
      const endless = `http://127.0.0.1:${port}/endless`;
      // More than fit at a time, one after another: each one stopped is let go.
      for (let i = 0; i < 5; i++) {
        expect(await run({ url: endless, stopAt: 2 })).toMatchObject({ code: 'ERR_ABORTED' });
      }
      expect(await run({ url: endless, throwAt: 1 })).toMatchObject({ ok: false, error: 'enough' });
      expect(await run({ url: 'http://elsewhere.example/' })).toMatchObject({
        code: 'ERR_PERMISSION',
      });
    });

    it('connects to a device over TLS, always checking its certificate', async () => {
      const own = createSelfSigned(new Date(), { dnsNames: ['SERIAL-1'] });
      const open = new Set<TLSSocket>();
      const device = createPlainTlsServer({ key: own.key, cert: own.cert }, (s) => {
        open.add(s);
        s.on('error', () => {});
        s.on('close', () => open.delete(s));
        // Speaks first, then says everything twice, and hangs up on "bye".
        s.write('hello ');
        s.on('data', (d: Buffer) =>
          String(d) === 'bye' ? s.end() : s.write(Buffer.concat([d, d])),
        );
      });
      await new Promise<void>((r) => device.listen(0, '127.0.0.1', r));
      const to = {
        host: 'localhost',
        port: (device.address() as AddressInfo).port,
        serverName: 'SERIAL-1',
        caCert: own.cert,
      };
      try {
        const run = await h.start(
          'device',
          backend(`
            let got = '';
            let c;
            await new Promise(async (resolve, reject) => {
              try {
                const connecting = sdk.tls.connect(opts.to, {
                  data(d) {
                    got += new TextDecoder().decode(d);
                    if (got === 'hello ') c.write(new Uint8Array([97, 98]));
                    if (got === 'hello abab') { if (opts.leave) { c.close(); resolve(); } else c.write('bye'); }
                  },
                  close: (e) => { got += e ? e.message : ' closed'; resolve(); },
                });
                for (const end = Date.now() + (opts.busyMs ?? 0); Date.now() < end; );
                c = await connecting;
              } catch (e) { reject(e); }
            });
            return got;
          `),
          { network: ['localhost'] },
        );
        expect(await run({ to })).toEqual({ ok: true, value: 'hello abab closed' });
        // The answer and the first data reach a busy module together: still in that order.
        expect(await run({ to, busyMs: 300 })).toEqual({ ok: true, value: 'hello abab closed' });
        expect(await run({ to, leave: true })).toEqual({ ok: true, value: 'hello abab' });
        for (let i = 0; i < 100 && open.size; i++) await new Promise((r) => setTimeout(r, 10));
        expect(open.size).toBe(0);
        expect(await run({ to: { ...to, caCert: undefined } })).toMatchObject({
          code: 'ERR_CERTIFICATE',
        });
        expect(await run({ to: { ...to, serverName: 'SERIAL-2' } })).toMatchObject({
          code: 'ERR_CERTIFICATE_NAME',
        });
        expect(await run({ to: { ...to, host: 'elsewhere.example' } })).toMatchObject({
          code: 'ERR_PERMISSION',
        });
        expect(await run({ to: { ...to, host: 'x@localhost' } })).toMatchObject({
          code: 'ERR_PERMISSION',
        });
        const rebind = await h.start(
          'rebind-tls',
          backend(`await sdk.tls.connect(opts.to, { data() {}, close() {} });`),
          { network: ['sneaky.example'] },
        );
        expect(await rebind({ to: { ...to, host: 'sneaky.example' } })).toMatchObject({
          code: 'ERR_PERMISSION',
          error: expect.stringContaining('loopback'),
        });
      } finally {
        open.forEach((s) => s.destroy());
        device.close();
      }
    });

    it('blocks approved names that resolve to loopback', async () => {
      const run = await h.start(
        'rebind',
        backend(`return sdk.http.fetch('http://sneaky.example:${port}/json');`),
        {
          network: ['sneaky.example'],
        },
      );
      expect(await run()).toMatchObject({
        ok: false,
        code: 'ERR_PERMISSION',
        error: expect.stringContaining('loopback'),
      });
    });

    it('rate-limits requests per module', async () => {
      const run = await h.start(
        'chatty',
        backend(`
          const codes = [];
          for (let i = 0; i < 30; i++) {
            try { await sdk.http.fetch('http://127.0.0.1:${port}/json'); codes.push('ok'); }
            catch (e) { codes.push(e.code); }
          }
          return codes;
        `),
        { network: ['127.0.0.1'] },
      );
      const r = (await run()) as { value: string[] };
      expect(r.value.filter((c) => c === 'ok').length).toBeGreaterThanOrEqual(20);
      expect(r.value).toContain('ERR_RATE_LIMIT');
    });

    it('counts files apart from other requests, with a limit too', async () => {
      const run = await h.start(
        'pictures',
        backend(`
          const get = async (n, encoding) => {
            const codes = [];
            for (let i = 0; i < n; i++) {
              try { await sdk.http.fetch('http://127.0.0.1:${port}/json', { encoding }); codes.push('ok'); }
              catch (e) { codes.push(e.code); }
            }
            return codes;
          };
          return { files: await get(120, 'base64'), others: await get(10) };
        `),
        { network: ['127.0.0.1'] },
      );
      const { value } = (await run()) as { value: { files: string[]; others: string[] } };
      expect(value.files.filter((c) => c === 'ok').length).toBeGreaterThanOrEqual(40);
      expect(value.files).toContain('ERR_RATE_LIMIT');
      expect(new Set(value.others)).toEqual(new Set(['ok']));
    });
  });

  describe('schedule', () => {
    it('fires callbacks inside the worker and cancels them', async () => {
      const run = await h.start(
        'ticker',
        backend(`
          let n = 0;
          const handle = sdk.schedule.every('1s', async () => { n++; await sdk.kv.set('ticks', n); });
          await new Promise((r) => setTimeout(r, 2300));
          handle.cancel();
          const at = n;
          await new Promise((r) => setTimeout(r, 1200));
          return { at, after: n, stored: await sdk.kv.get('ticks') };
        `),
      );
      const r = (await run()) as { value: { at: number; after: number; stored: number } };
      expect(r.value.at).toBeGreaterThanOrEqual(2);
      expect(r.value.after).toBe(r.value.at);
      expect(r.value.stored).toBe(r.value.at);
    });

    it('rejects bad specs and clears schedules when the worker stops', async () => {
      const run = await h.start(
        'sched2',
        backend(`
          sdk.schedule.cron('not a cron', () => {});
          sdk.schedule.every('500ms', () => {});
          sdk.schedule.cron('*/5 * * * *', () => {});
          await new Promise((r) => setTimeout(r, 200));
          return null;
        `),
      );
      await run();
      expect(h.scheduler.count('module:sched2')).toBe(1);
      expect(
        h.logs.some((l) => l.id === 'sched2' && /schedule.cron failed: Invalid cron/.test(l.e.msg)),
      ).toBe(true);
      expect(h.logs.some((l) => l.id === 'sched2' && /at least 1 second/.test(l.e.msg))).toBe(true);
      h.host.cleanup('sched2');
      expect(h.scheduler.count('module:sched2')).toBe(0);
    });
  });

  it('reports unknown SDK methods clearly', async () => {
    const run = await h.start('future', backend(`return sdk.devices.list();`));
    expect(await run()).toMatchObject({ ok: false, code: 'ERR_NOT_IMPLEMENTED' });
  });
});

describe('isSensitiveAddress, however the address is written', () => {
  it.each([
    '127.0.0.1',
    '127.255.0.9',
    '0.0.0.0',
    '169.254.169.254',
    '::1',
    '::',
    '0:0:0:0:0:0:0:1',
    '[::1]',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::FFFF:7F00:0001',
    '0:0:0:0:0:ffff:a9fe:a9fe',
    '::127.0.0.1',
    '64:ff9b::7f00:1',
    '64:ff9b::169.254.169.254',
    'fe80::1',
    'fe80::1%eth0',
    'febf::1',
  ])('blocks %s', (a) => expect(isSensitiveAddress(a)).toBe(true));

  it.each([
    '192.168.1.10',
    '10.0.0.1',
    '8.8.8.8',
    '::ffff:192.168.1.10',
    'fd00::1',
    '2001:db8::1',
    'fec0::1',
    'example.com',
  ])('allows %s', (a) => expect(isSensitiveAddress(a)).toBe(false));
});
