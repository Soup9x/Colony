/**
 * As much of MQTT 3.1.1 as listening to a printer takes: sign in, subscribe, publish and stay
 * alive, all at QoS 0. The printer is the server.
 */
export interface Packet {
  type: 'connack' | 'publish' | 'suback' | 'pingresp' | 'other';
  /** connack: 0 is welcome. suback: 0x80 is refused. */
  code: number;
  topic: string;
  payload: Buffer;
}

const MAX_PACKET = 4 * 1024 * 1024;

function packet(first: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const length: number[] = [];
  let n = body.length;
  do {
    const byte = n % 128;
    n = Math.floor(n / 128);
    length.push(n ? byte | 0x80 : byte);
  } while (n);
  return Buffer.concat([Buffer.from([first, ...length]), body]);
}

function text(s: string): Buffer {
  const b = Buffer.from(s, 'utf8');
  const head = Buffer.alloc(2);
  head.writeUInt16BE(b.length);
  return Buffer.concat([head, b]);
}

export function connect(clientId: string, user: string, password: string, keepAliveSec: number) {
  const alive = Buffer.alloc(2);
  alive.writeUInt16BE(keepAliveSec);
  // Protocol level 4; user name, password, clean session.
  const head = [text('MQTT'), Buffer.from([4, 0xc2]), alive];
  return packet(0x10, ...head, text(clientId), text(user), text(password));
}
export const subscribe = (topic: string) =>
  packet(0x82, Buffer.from([0, 1]), text(topic), Buffer.from([0]));
export const publish = (topic: string, payload: string) =>
  packet(0x30, text(topic), Buffer.from(payload, 'utf8'));
export const PING = Buffer.from([0xc0, 0]);
export const DISCONNECT = Buffer.from([0xe0, 0]);

/** Puts whole packets together from pieces cut anywhere. Throws at what isn't MQTT. */
export class PacketReader {
  private chunks: Buffer[] = [];
  private size = 0;
  /** Nothing to look at before there is this much. */
  private need = 2;

  push(chunk: Uint8Array): Packet[] {
    this.chunks.push(Buffer.from(chunk));
    this.size += chunk.length;
    if (this.size < this.need) return [];
    let all = Buffer.concat(this.chunks, this.size);
    const out: Packet[] = [];
    this.need = 2;
    while (all.length >= 2) {
      let length = 0;
      let at = 1;
      let more = true;
      for (let scale = 1; more && at < all.length; scale *= 128) {
        if (at > 4) throw new Error('This is not MQTT.');
        length += (all[at]! & 0x7f) * scale;
        more = (all[at]! & 0x80) !== 0;
        at++;
      }
      if (more) break;
      if (length > MAX_PACKET) throw new Error('The printer sent too much at once.');
      if (all.length < at + length) {
        this.need = at + length;
        break;
      }
      out.push(read(all[0]!, all.subarray(at, at + length)));
      all = all.subarray(at + length);
    }
    this.chunks = [all];
    this.size = all.length;
    return out;
  }
}

function read(first: number, body: Buffer): Packet {
  const p: Packet = { type: 'other', code: 0, topic: '', payload: Buffer.alloc(0) };
  switch (first >> 4) {
    case 2:
      return { ...p, type: 'connack', code: body[1] ?? 255 };
    case 3: {
      const end = 2 + (body.length >= 2 ? body.readUInt16BE(0) : 0);
      const qos = (first >> 1) & 3;
      const topic = body.toString('utf8', 2, end);
      return { ...p, type: 'publish', topic, payload: body.subarray(end + (qos ? 2 : 0)) };
    }
    case 9:
      return { ...p, type: 'suback', code: body[2] ?? 0x80 };
    case 13:
      return { ...p, type: 'pingresp' };
  }
  return p;
}
