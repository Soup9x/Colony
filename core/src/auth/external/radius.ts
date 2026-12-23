import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { ExternalAuthError, type RadiusConfig } from './types.js';

/**
 * A small RADIUS client (RFC 2865, PAP), enough to ask "is this password right?".
 * RADIUS's own protection is MD5-based, so both sides must sign with Message-Authenticator
 * (RFC 3579): without it, someone on the network path can turn a "no" into a "yes"
 * (CVE-2024-3596, "BlastRADIUS"). An unsigned answer is refused.
 */

const ACCESS_REQUEST = 1;
const ACCESS_ACCEPT = 2;
const ACCESS_REJECT = 3;
const ACCESS_CHALLENGE = 11;
const USER_NAME = 1;
const USER_PASSWORD = 2;
const NAS_IDENTIFIER = 32;
const MESSAGE_AUTHENTICATOR = 80;
const RESEND_MS = 3_000;

const md5 = (...parts: Uint8Array[]) => {
  const h = createHash('md5');
  for (const p of parts) h.update(p);
  return h.digest();
};

function attribute(type: number, value: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from([type, value.length + 2]), value]);
}

/** RFC 2865 §5.2: the password XORed with a chain of MD5(secret + previous block). */
export function hidePassword(password: Buffer, secret: Buffer, authenticator: Buffer): Buffer {
  const padded = Buffer.alloc(Math.max(16, Math.ceil(password.length / 16) * 16));
  password.copy(padded);
  let previous = authenticator;
  for (let i = 0; i < padded.length; i += 16) {
    const pad = md5(secret, previous);
    for (let j = 0; j < 16; j++) padded[i + j]! ^= pad[j]!;
    previous = padded.subarray(i, i + 16);
  }
  return padded;
}

export function buildRequest(
  username: string,
  password: string,
  secret: Buffer,
): { packet: Buffer; authenticator: Buffer } {
  const name = Buffer.from(username, 'utf8');
  const pass = Buffer.from(password, 'utf8');
  if (name.length > 253 || pass.length > 128 || pass.length === 0)
    throw new ExternalAuthError('denied', 'The user name or password is too long for RADIUS.');
  const authenticator = randomBytes(16);
  const attributes = Buffer.concat([
    attribute(MESSAGE_AUTHENTICATOR, Buffer.alloc(16)), // first, as the CVE's fix recommends
    attribute(USER_NAME, name),
    attribute(USER_PASSWORD, hidePassword(pass, secret, authenticator)),
    attribute(NAS_IDENTIFIER, Buffer.from('colony')),
  ]);
  const head = Buffer.from([ACCESS_REQUEST, randomInt(256), 0, 0]);
  head.writeUInt16BE(20 + attributes.length, 2);
  const packet = Buffer.concat([head, authenticator, attributes]);
  createHmac('md5', secret).update(packet).digest().copy(packet, 22);
  return { packet, authenticator };
}

/** The answer's code, or why it can't be believed. */
export function readResponse(
  msg: Buffer,
  request: { packet: Buffer; authenticator: Buffer },
  secret: Buffer,
): { code: number } | { problem: 'other' | 'signature' | 'unsigned' } {
  if (msg.length < 20 || msg[1] !== request.packet[1]) return { problem: 'other' };
  const length = msg.readUInt16BE(2);
  if (length < 20 || length > msg.length) return { problem: 'other' };
  const packet = Buffer.from(msg.subarray(0, length));
  const attributes = packet.subarray(20);
  const expected = md5(packet.subarray(0, 4), request.authenticator, attributes, secret);
  if (!timingSafeEqual(expected, packet.subarray(4, 20))) return { problem: 'signature' };

  let signedAt = -1;
  for (let i = 20; i < length;) {
    const size = packet[i + 1] ?? 0;
    if (size < 2 || i + size > length) return { problem: 'other' };
    if (packet[i] === MESSAGE_AUTHENTICATOR) {
      if (size !== 18 || signedAt >= 0) return { problem: 'signature' };
      signedAt = i + 2;
    }
    i += size;
  }
  if (signedAt < 0) return { problem: 'unsigned' };
  const given = Buffer.from(packet.subarray(signedAt, signedAt + 16));
  packet.fill(0, signedAt, signedAt + 16);
  request.authenticator.copy(packet, 4);
  const mac = createHmac('md5', secret).update(packet).digest();
  if (!timingSafeEqual(mac, given)) return { problem: 'signature' };
  return { code: packet[0]! };
}

const PROBLEMS = {
  signature: "The RADIUS server's answer doesn't match the shared secret.",
  unsigned:
    "The RADIUS server doesn't sign its answers (Message-Authenticator). Update it, or turn " +
    'that on for this client: unsigned answers can be forged.',
} as const;

/** Ask the server. Resolves when it accepts; throws an ExternalAuthError otherwise. */
export async function radiusSignIn(
  config: RadiusConfig,
  secretText: string,
  person: { username: string; password: string },
): Promise<{ username: string }> {
  if (!secretText) throw new ExternalAuthError('config', 'The shared secret is missing.');
  const secret = Buffer.from(secretText, 'utf8');
  const request = buildRequest(person.username, person.password, secret);
  const address = await lookup(config.host).catch(() => {
    throw new ExternalAuthError('unreachable', `The name ${config.host} can't be found.`);
  });

  const code = await new Promise<number>((resolve, reject) => {
    const socket = createSocket(address.family === 6 ? 'udp6' : 'udp4');
    let problem: keyof typeof PROBLEMS | null = null;
    let resend: NodeJS.Timeout | undefined;
    const finish = (fn: () => void) => {
      clearTimeout(deadline);
      clearInterval(resend);
      socket.close();
      fn();
    };
    const fail = (message: string) =>
      finish(() => reject(new ExternalAuthError('unreachable', message)));
    const deadline = setTimeout(
      () =>
        fail(
          problem
            ? PROBLEMS[problem]
            : `No answer from ${config.host}:${config.port}. RADIUS servers stay silent when they ` +
                "don't know the client's address or the shared secret is wrong.",
        ),
      config.timeoutSec * 1000,
    );
    socket.on('error', (err: NodeJS.ErrnoException) =>
      fail(`No connection to ${config.host}:${config.port} (${err.code ?? 'error'}).`),
    );
    socket.on('message', (msg) => {
      const answer = readResponse(msg, request, secret);
      if ('code' in answer) return finish(() => resolve(answer.code));
      // Keep waiting: a forged packet must not be able to end a real sign-in.
      if (answer.problem !== 'other') problem = answer.problem;
    });
    // Connected, so the system only hands us packets from the server's own address and port.
    socket.connect(config.port, address.address, () => {
      const send = () => socket.send(request.packet, () => {});
      send();
      // The same packet again: servers recognise it and don't count it as a second attempt.
      resend = setInterval(send, RESEND_MS);
    });
  });

  if (code === ACCESS_ACCEPT) return { username: person.username.trim().toLowerCase() };
  if (code === ACCESS_CHALLENGE)
    throw new ExternalAuthError(
      'denied',
      "The RADIUS server asked for another code, which Colony can't pass on. Use a server that " +
        'confirms on the phone, or takes the code at the end of the password.',
    );
  if (code === ACCESS_REJECT)
    throw new ExternalAuthError('denied', 'The RADIUS server refused the user name or password.');
  throw new ExternalAuthError('unreachable', `The RADIUS server gave an unknown answer (${code}).`);
}
