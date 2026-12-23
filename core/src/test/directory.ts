import { createHash, createHmac } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createServer as createPlainServer, type AddressInfo, type Socket } from 'node:net';
import { createServer, TLSSocket } from 'node:tls';
import { BerReader, BerWriter } from 'ldapts';
import { hidePassword } from '../auth/external/radius.js';

/** Stand-ins for a RADIUS and an LDAP server: just enough protocol for the sign-in tests. */

export type RadiusBehavior = {
  secret?: string;
  /** Leave Message-Authenticator out of answers, like servers from before 2024. */
  unsigned?: boolean;
  code?: number;
};

export async function fakeRadius(people: Record<string, string>, behavior: RadiusBehavior = {}) {
  const secret = Buffer.from(behavior.secret ?? 'radius-secret');
  const socket = createSocket('udp4');
  let requests = 0;
  socket.on('message', (msg, from) => {
    requests++;
    const authenticator = msg.subarray(4, 20);
    const attrs = new Map<number, Buffer>();
    for (let i = 20; i < msg.length; i += msg[i + 1]!)
      attrs.set(msg[i]!, msg.subarray(i + 2, i + msg[i + 1]!));
    // The request must be signed too.
    const unsignedCopy = Buffer.from(msg);
    unsignedCopy.fill(0, 22, 38);
    const mac = createHmac('md5', secret).update(unsignedCopy).digest();
    if (!mac.equals(attrs.get(80)!)) return; // wrong secret: silence, as the RFC says
    const password = people[attrs.get(1)!.toString()];
    const right =
      password !== undefined &&
      hidePassword(Buffer.from(password), secret, authenticator).equals(attrs.get(2)!);
    const code = behavior.code ?? (right ? 2 : 3);
    const body = behavior.unsigned ? Buffer.alloc(0) : Buffer.alloc(18);
    if (body.length) body.set([80, 18]);
    const head = Buffer.from([code, msg[1]!, 0, 20 + body.length]);
    if (body.length)
      createHmac('md5', secret)
        .update(Buffer.concat([head, authenticator, body]))
        .digest()
        .copy(body, 2);
    const signature = createHash('md5')
      .update(Buffer.concat([head, authenticator, body, secret]))
      .digest();
    socket.send(Buffer.concat([head, signature, body]), from.port, from.address);
  });
  await new Promise<void>((r) => socket.bind(0, '127.0.0.1', r));
  return {
    port: socket.address().port,
    requests: () => requests,
    close: () => new Promise<void>((r) => socket.close(() => r())),
  };
}

/**
 * `entries`: DN → password and the user name the search finds it by. With `startTls` it
 * listens in the clear and refuses everything but STARTTLS until the connection is encrypted.
 */
export async function fakeLdap(
  tls: { key: string; cert: string },
  entries: Record<string, { password: string; username?: string }>,
  opts: { startTls?: boolean } = {},
) {
  const serve = (socket: Socket) => {
    const reply = (id: number, op: number, code: number) => {
      const w = new BerWriter();
      w.startSequence();
      w.writeInt(id);
      w.startSequence(op);
      w.writeEnumeration(code);
      w.writeString('');
      w.writeString('');
      w.endSequence();
      w.endSequence();
      socket.write(w.buffer);
    };
    socket.on('error', () => {});
    const onData = (data: Buffer) => {
      const r = new BerReader(data);
      r.readSequence();
      const id = r.readInt()!;
      const op = r.readSequence();
      if (op === 0x77) {
        socket.off('data', onData);
        reply(id, 0x78, 0);
        serve(new TLSSocket(socket, { isServer: true, ...tls }));
        return;
      }
      if (!(socket instanceof TLSSocket)) return reply(id, op! + 1, 13); // confidentialityRequired
      if (op === 0x60) {
        r.readInt();
        const dn = r.readString()!;
        const password = r.readString(0x80);
        return reply(id, 0x61, entries[dn]?.password === password ? 0 : 49);
      }
      if (op === 0x63) {
        // Not a filter parser: an entry matches when its name is in the request as a value.
        for (const [dn, e] of Object.entries(entries)) {
          if (!e.username) continue;
          const value = Buffer.from(e.username.toLowerCase());
          const needle = Buffer.concat([Buffer.from([4, value.length]), value]);
          if (!Buffer.from(data.toString('latin1').toLowerCase(), 'latin1').includes(needle))
            continue;
          const w = new BerWriter();
          w.startSequence();
          w.writeInt(id);
          w.startSequence(0x64);
          w.writeString(dn);
          w.startSequence();
          w.startSequence();
          w.writeString('sAMAccountName');
          w.startSequence(0x31);
          w.writeString(e.username);
          w.endSequence();
          w.endSequence();
          w.endSequence();
          w.endSequence();
          w.endSequence();
          socket.write(w.buffer);
        }
        return reply(id, 0x65, 0);
      }
      socket.end(); // unbind
    };
    socket.on('data', onData);
  };
  const server = opts.startTls ? createPlainServer(serve) : createServer(tls, serve);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: (server.address() as AddressInfo).port,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}
