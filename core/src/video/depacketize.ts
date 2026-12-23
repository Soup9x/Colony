/**
 * RTP packets → whole pictures ("access units") for H.264 (RFC 6184) and H.265 (RFC 7798).
 * The packets arrive over TCP, so in order and complete: there is no reordering here.
 */
export type VideoCodec = 'h264' | 'h265';

export interface ParameterSets {
  /** H.265 only. */
  vps?: Buffer;
  sps?: Buffer;
  pps?: Buffer;
}

export interface AccessUnit {
  /** The picture's NAL units, without the parameter sets. */
  nalus: Buffer[];
  /** RTP time in 90 kHz ticks, counted on past the 32-bit wrap. */
  time: number;
  key: boolean;
}

/** More than any camera's picture: a stream that claims more is broken. */
const MAX_PICTURE_BYTES = 16 * 1024 * 1024;

export class Depacketizer {
  /** The newest parameter sets, from the session description or the stream itself. */
  readonly sets: ParameterSets;
  private nalus: Buffer[] = [];
  private size = 0;
  private fragment: Buffer[] | null = null;
  private stamp: number | null = null;
  private time = 0;

  constructor(
    private readonly codec: VideoCodec,
    sets: ParameterSets,
    private readonly onPicture: (unit: AccessUnit) => void,
  ) {
    this.sets = { ...sets };
  }

  /** One RTP packet. Anything malformed is skipped. */
  push(packet: Buffer): void {
    if (packet.length < 12 || packet[0]! >> 6 !== 2) return;
    let at = 12 + (packet[0]! & 0x0f) * 4;
    if (packet[0]! & 0x10) {
      if (packet.length < at + 4) return;
      at += 4 + packet.readUInt16BE(at + 2) * 4;
    }
    let end = packet.length;
    if (packet[0]! & 0x20) end -= packet[end - 1]!;
    if (at >= end) return;

    const stamp = packet.readUInt32BE(4);
    if (this.stamp === null) this.stamp = stamp;
    else if (stamp !== this.stamp) {
      // A new time starts a new picture, also when the last packet of the old one wasn't marked.
      this.finish();
      this.time += (stamp - this.stamp) | 0;
      this.stamp = stamp;
    }
    const payload = packet.subarray(at, end);
    if (this.codec === 'h264') this.h264(payload);
    else this.h265(payload);
    if (packet[1]! & 0x80) this.finish();
  }

  private h264(p: Buffer) {
    const type = p[0]! & 0x1f;
    if (type >= 1 && type <= 23) this.add(p);
    else if (type === 24) this.aggregate(p, 1);
    else if (type === 28 && p.length > 2) {
      const header = Buffer.from([(p[0]! & 0xe0) | (p[1]! & 0x1f)]);
      this.piece(p[1]!, header, p.subarray(2));
    }
  }

  private h265(p: Buffer) {
    if (p.length < 3) return;
    const type = (p[0]! >> 1) & 0x3f;
    if (type < 48) this.add(p);
    else if (type === 48) this.aggregate(p, 2);
    else if (type === 49 && p.length > 3) {
      const header = Buffer.from([(p[0]! & 0x81) | ((p[2]! & 0x3f) << 1), p[1]!]);
      this.piece(p[2]!, header, p.subarray(3));
    }
  }

  /** Several small NAL units in one packet, each after its 16-bit length. */
  private aggregate(p: Buffer, from: number) {
    for (let at = from; at + 2 <= p.length;) {
      const length = p.readUInt16BE(at);
      at += 2;
      if (!length || at + length > p.length) return;
      this.add(p.subarray(at, at + length));
      at += length;
    }
  }

  /** A piece of a NAL unit; `flags` has the start (0x80) and end (0x40) bits. */
  private piece(flags: number, header: Buffer, data: Buffer) {
    if (flags & 0x80) this.fragment = [header];
    if (!this.fragment) return;
    this.fragment.push(data);
    this.size += data.length;
    if (this.size > MAX_PICTURE_BYTES)
      throw new Error('The camera sent a picture that is too big.');
    if (flags & 0x40) {
      const whole = Buffer.concat(this.fragment);
      this.fragment = null;
      this.size -= whole.length - header.length;
      this.add(whole);
    }
  }

  private add(nalu: Buffer) {
    if (!nalu.length) return;
    const set = parameterSet(this.codec, nalu);
    // Copied: a packet is a view into the socket's buffer.
    if (set) this.sets[set] = Buffer.from(nalu);
    // Access unit delimiters mean nothing in an MP4.
    else if (this.codec === 'h264' ? (nalu[0]! & 0x1f) !== 9 : ((nalu[0]! >> 1) & 0x3f) !== 35) {
      this.nalus.push(nalu);
      this.size += nalu.length;
      if (this.size > MAX_PICTURE_BYTES)
        throw new Error('The camera sent a picture that is too big.');
    }
  }

  private finish() {
    const nalus = this.nalus;
    this.nalus = [];
    this.fragment = null;
    this.size = 0;
    // Only what holds a slice is a picture; lone side messages (SEI) are dropped.
    if (!nalus.some((n) => isSlice(this.codec, n))) return;
    this.onPicture({ nalus, time: this.time, key: nalus.some((n) => isKey(this.codec, n)) });
  }
}

export function parameterSet(codec: VideoCodec, nalu: Buffer): keyof ParameterSets | null {
  if (codec === 'h264') {
    const type = nalu[0]! & 0x1f;
    return type === 7 ? 'sps' : type === 8 ? 'pps' : null;
  }
  const type = (nalu[0]! >> 1) & 0x3f;
  return type === 32 ? 'vps' : type === 33 ? 'sps' : type === 34 ? 'pps' : null;
}

const isSlice = (codec: VideoCodec, n: Buffer) => {
  if (codec === 'h264') return (n[0]! & 0x1f) >= 1 && (n[0]! & 0x1f) <= 5;
  return ((n[0]! >> 1) & 0x3f) < 32;
};
/** A picture decoding can start at: IDR for H.264, IRAP for H.265. */
const isKey = (codec: VideoCodec, n: Buffer) => {
  if (codec === 'h264') return (n[0]! & 0x1f) === 5;
  const type = (n[0]! >> 1) & 0x3f;
  return type >= 16 && type <= 23;
};
