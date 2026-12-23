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
    expect(await probePing('192.0.2.7', 8000, ok.run)).toMatchObject({
      state: 'up',
      responseMs: 13,
      connectMs: null,
    });
    expect(ok.calls).toEqual([['-c', '1', '-W', '3', '192.0.2.7']]);
    const second = fake({ code: 1 }, { code: 0, stdout: REPLY });
    expect(await probePing('192.0.2.7', 8000, second.run)).toMatchObject({ state: 'up' });
    expect(second.calls).toHaveLength(2);
  });

  it('is down without one, and puts only an IP address on the command line', async () => {
    const none = fake({ code: 1 });
    expect(await probePing('localhost', 8000, none.run)).toMatchObject({
      state: 'down',
      reason: 'No reply',
    });
    expect(none.calls[0]!.at(-1)).toMatch(/^(127\.0\.0\.1|::1)$/);
    const away = fake({ code: 1, stderr: 'ping: sendto: Network unreachable' });
    expect(await probePing('192.0.2.7', 8000, away.run)).toMatchObject({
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
      const r = await probePing('192.0.2.7', 8000, fake(result).run);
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
      const found = name === 'nas.lan' && isA;
      const rcode = name === 'refused.lan' ? 5 : ['nas.lan', 'nodata.lan'].includes(name) ? 0 : 3;
      const head = Buffer.alloc(12);
      q.copy(head, 0, 0, 2);
      head.writeUInt16BE(0x8180 | rcode, 2);
      head.writeUInt16BE(1, 4);
      head.writeUInt16BE(found ? 1 : 0, 6);
      const answer = Buffer.from([0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 192, 0, 2, 7]);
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
    expect(await probe('dns://127.0.0.1:9/nas.lan', 900)).toMatchObject({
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
