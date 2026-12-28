import { createSocket, type Socket } from 'node:dgram';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describe as reasonFor, probe, probePing, type RunPing } from './probe.js';

describe('web checks', () => {
  let server: Server;
  let base = '';
  beforeAll(async () => {
    server = createServer((req, res) => {
      const code = Number(req.url?.slice(1)) || 200;
      res.writeHead(code).end('body nobody reads');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('is up for any answer below 500, with timings', async () => {
    for (const code of [200, 302, 401, 404]) {
      const r = await probe(`${base}/${code}`);
      expect(r).toMatchObject({ state: 'up', httpStatus: code, reason: null });
      expect(r.responseMs).toBeGreaterThanOrEqual(0);
      expect(r.connectMs).toBeGreaterThanOrEqual(0);
    }
  });

  it('is down for 5xx and when nothing answers', async () => {
    expect(await probe(`${base}/503`)).toMatchObject({
      state: 'down',
      httpStatus: 503,
      reason: 'HTTP 503',
    });
    // Port 9 (discard) on loopback is closed in test environments.
    expect(await probe('http://127.0.0.1:9/')).toMatchObject({
      state: 'down',
      httpStatus: null,
      connectMs: null,
      reason: 'Connection refused',
    });
  });
});

describe('port checks', () => {
  it('is up when the port accepts a connection, down when it refuses', async () => {
    const server = createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const r = await probe(`tcp://127.0.0.1:${port}`);
    expect(r).toMatchObject({ state: 'up', httpStatus: null, reason: null });
    expect(r.responseMs).toBe(r.connectMs);
    await new Promise<void>((done) => server.close(() => done()));
    expect(await probe(`tcp://127.0.0.1:${port}`)).toMatchObject({
      state: 'down',
      responseMs: null,
      reason: 'Connection refused',
    });
  });
});

describe('ping checks', () => {
  /** Answers each run with the next result, and keeps the arguments. */
  const fake = (...results: { code: number | string; stdout?: string; stderr?: string }[]) => {
    const calls: string[][] = [];
    const run: RunPing = async (args) => {
      calls.push(args);
      return { stdout: '', stderr: '', ...results[Math.min(calls.length, results.length) - 1]! };
    };
    return { run, calls };
  };
  const REPLY = '64 bytes from 192.0.2.7: seq=0 ttl=64 time=12.612 ms';

  it('is up on a reply, with its round trip, and forgives one lost packet', async () => {
    const ok = fake({ code: 0, stdout: REPLY });
    expect(await probePing('192.0.2.7', { run: ok.run })).toMatchObject({
      state: 'up',
      responseMs: 13,
      connectMs: null,
    });
    expect(ok.calls).toEqual([['-c', '1', '-W', '3', '192.0.2.7']]);
    const second = fake({ code: 1 }, { code: 0, stdout: REPLY });
    expect(await probePing('192.0.2.7', { run: second.run })).toMatchObject({ state: 'up' });
    expect(second.calls).toHaveLength(2);
  });

  it('is down without one, and puts only an IP address on the command line', async () => {
    const none = fake({ code: 1 });
    expect(await probePing('localhost', { run: none.run })).toMatchObject({
      state: 'down',
      reason: 'No reply',
    });
    expect(none.calls[0]!.at(-1)).toMatch(/^(127\.0\.0\.1|::1)$/);
    const away = fake({ code: 1, stderr: 'ping: sendto: Network unreachable' });
    expect(await probePing('192.0.2.7', { run: away.run })).toMatchObject({
      reason: 'Host unreachable',
    });
  });

  it('is unknown, not down, when Colony itself cannot ping', async () => {
    for (const result of [
      { code: 'ENOENT' },
      { code: 1, stderr: 'ping: permission denied (are you root?)' },
      { code: 2, stderr: 'ping: socktype: SOCK_RAW: Operation not permitted' },
      {
        code: 1,
        stderr: "ping: can't create raw socket: Address family not supported by protocol",
      },
    ]) {
      const r = await probePing('192.0.2.7', { run: fake(result).run });
      expect(r.state).toBe('unknown');
      expect(r.reason).toBeTruthy();
    }
  });
});

describe('DNS checks', () => {
  let server: Socket;
  let at = '';
  /** A DNS server that knows one A record: nas.lan. `nodata.lan` exists without one. */
  beforeAll(async () => {
    server = createSocket('udp4');
    server.on('message', (q, from) => {
      let end = 12;
      const labels: string[] = [];
      while (q[end]) {
        labels.push(q.toString('latin1', end + 1, end + 1 + q[end]!));
        end += q[end]! + 1;
      }
      const question = q.subarray(12, end + 5);
      const name = labels.join('.').toLowerCase();
      const isA = q.readUInt16BE(end + 1) === 1;
      const found = ['nas.lan', 'home.lan'].includes(name) && isA;
      const rcode =
        name === 'refused.lan' ? 5 : ['nas.lan', 'home.lan', 'nodata.lan'].includes(name) ? 0 : 3;
      const head = Buffer.alloc(12);
      q.copy(head, 0, 0, 2);
      head.writeUInt16BE(0x8180 | rcode, 2);
      head.writeUInt16BE(1, 4);
      head.writeUInt16BE(found ? 1 : 0, 6);
      const answer = Buffer.from([
        0xc0,
        12,
        0,
        1,
        0,
        1,
        0,
        0,
        0,
        60,
        0,
        4,
        ...(name === 'home.lan' ? [127, 0, 0, 1] : [192, 0, 2, 7]),
      ]);
      server.send(
        Buffer.concat([head, question, ...(found ? [answer] : [])]),
        from.port,
        from.address,
      );
    });
    await new Promise<void>((r) => server.bind(0, '127.0.0.1', r));
    at = `127.0.0.1:${server.address().port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('is up when that server has the record', async () => {
    const r = await probe(`dns://${at}/nas.lan`);
    expect(r).toMatchObject({ state: 'up', reason: null, httpStatus: null });
    expect(r.responseMs).toBeGreaterThanOrEqual(0);
  });

  it('looks names up at the chosen server for web, port and ping checks', async () => {
    const web = createServer((req, res) => res.writeHead(req.headers.host ? 200 : 500).end());
    await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
    const { port } = web.address() as AddressInfo;
    // Only that server knows home.lan.
    const opts = { dnsServer: at };
    expect(await probe(`http://home.lan:${port}/`, opts)).toMatchObject({
      state: 'up',
      httpStatus: 200,
    });
    expect(await probe(`tcp://home.lan:${port}`, opts)).toMatchObject({ state: 'up' });
    // Names without a dot stay with Colony's own lookup; IP addresses need none.
    expect(await probe(`tcp://localhost:${port}`, opts)).toMatchObject({ state: 'up' });
    expect(await probe(`tcp://127.0.0.1:${port}`, opts)).toMatchObject({ state: 'up' });
    await new Promise<void>((done) => web.close(() => done()));

    for (const url of ['http://gone.lan/', 'tcp://gone.lan:22', 'ping://gone.lan'])
      expect(await probe(url, opts)).toMatchObject({
        state: 'down',
        reason: `The DNS server ${at} doesn't know this name`,
      });
    expect(await probe('ping://nodata.lan', opts)).toMatchObject({
      reason: `The DNS server ${at} has no address for this name`,
    });
    expect(
      await probe('http://home.lan/', { dnsServer: '127.0.0.1:9', timeoutMs: 900 }),
    ).toMatchObject({ state: 'down', reason: "The DNS server 127.0.0.1:9 didn't answer" });
  });

  it('goes on to the next server when one fails, but not when the name is unknown', async () => {
    // Never answers, and one that isn't there.
    const silent = createSocket('udp4');
    await new Promise<void>((r) => silent.bind(0, '127.0.0.1', r));
    const mute = `127.0.0.1:${silent.address().port}`;
    // Knows every name, so that asking it would show.
    let asked = 0;
    const second = createSocket('udp4');
    second.on('message', (q, from) => {
      asked++;
      const head = Buffer.from(q.subarray(0, 12));
      head.writeUInt16BE(0x8180, 2);
      head.writeUInt16BE(1, 6);
      head.writeUInt16BE(0, 10);
      let end = 12;
      while (q[end]) end += q[end]! + 1;
      const answer = Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 127, 0, 0, 1]);
      second.send(Buffer.concat([head, q.subarray(12, end + 5), answer]), from.port, from.address);
    });
    await new Promise<void>((r) => second.bind(0, '127.0.0.1', r));
    const all = `127.0.0.1:${second.address().port}`;
    const web = createServer((_req, res) => res.end());
    await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
    const { port } = web.address() as AddressInfo;
    try {
      for (const dead of [mute, '127.0.0.1:9'])
        expect(
          await probe(`http://home.lan:${port}/`, { dnsServer: `${dead}, ${at}`, timeoutMs: 1500 }),
        ).toMatchObject({ state: 'up' });
      expect(
        await probe('dns:///nas.lan', { dnsServer: `${mute}, ${at}`, timeoutMs: 1500 }),
      ).toMatchObject({ state: 'up' });
      expect(await probe(`tcp://gone.lan:${port}`, { dnsServer: `${at}, ${all}` })).toMatchObject({
        reason: `The DNS servers ${at}, ${all} don't know this name`,
      });
      expect(asked).toBe(0);
      expect(
        await probe(`tcp://refused.lan:${port}`, { dnsServer: `${at}, ${all}` }),
      ).toMatchObject({ state: 'up' });
      expect(asked).toBe(1);
      const started = performance.now();
      expect(
        await probe('ping://home.lan', { dnsServer: `${mute}, 127.0.0.1:9`, timeoutMs: 1500 }),
      ).toMatchObject({ reason: `None of the DNS servers ${mute}, 127.0.0.1:9 answered` });
      expect(performance.now() - started).toBeLessThan(3000);
    } finally {
      silent.close();
      second.close();
      web.close();
    }
  });

  it('is asked by DNS checks that name no server of their own', async () => {
    expect(await probe('dns:///nas.lan', { dnsServer: at })).toMatchObject({ state: 'up' });
    expect(await probe(`dns://${at}/nas.lan`, { dnsServer: '127.0.0.1:9' })).toMatchObject({
      state: 'up',
    });
  });

  it('is down, and says why, when it has not', async () => {
    const reason = async (path: string) => {
      const r = await probe(`dns://${at}/${path}`);
      expect(r.state).toBe('down');
      return r.reason;
    };
    expect(await reason('gone.lan')).toBe('Name not found');
    expect(await reason('nodata.lan')).toBe('No A record');
    expect(await reason('nas.lan?type=MX')).toBe('No MX record');
    expect(await reason('refused.lan')).toBe('The DNS server refused the question');
    // Nothing listens there.
    expect(await probe('dns://127.0.0.1:9/nas.lan', { timeoutMs: 900 })).toMatchObject({
      state: 'down',
      reason: "The DNS server didn't answer",
    });
  });
});

describe('a failed name lookup', () => {
  it("is described as the Colony server's own", () => {
    const reason = (code: string) => reasonFor(Object.assign(new Error(code), { code }));
    expect(reason('ENOTFOUND')).toBe("The Colony server's DNS doesn't know this name");
    expect(reason('EAI_AGAIN')).toBe("The Colony server's DNS didn't answer");
  });
});
