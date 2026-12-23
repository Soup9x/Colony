import type { AccessUnit, ParameterSets, VideoCodec } from './depacketize.js';

/**
 * Just enough of fragmented MP4 (ISO/IEC 14496-12 and -15) for a browser's Media Source to play
 * a camera: an init segment, then one fragment per picture. The pictures are passed on as they
 * are, never decoded or re-encoded. Cameras send no B-frames, so pictures are in display order.
 */
export const TIMESCALE = 90_000;

export interface TrackInfo {
  /** For `MediaSource.isTypeSupported`. */
  mime: string;
  width: number;
  height: number;
}

const u8 = (...v: number[]) => Buffer.from(v);
const u16 = (...v: number[]) => {
  const b = Buffer.alloc(v.length * 2);
  v.forEach((x, i) => b.writeUInt16BE(x, i * 2));
  return b;
};
const u32 = (...v: number[]) => {
  const b = Buffer.alloc(v.length * 4);
  v.forEach((x, i) => b.writeUInt32BE(x >>> 0, i * 4));
  return b;
};
function box(type: string, ...parts: Buffer[]): Buffer {
  const size = parts.reduce((n, p) => n + p.length, 8);
  return Buffer.concat([u32(size), Buffer.from(type, 'latin1'), ...parts], size);
}
const hex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

/** Without the 0x03 bytes that keep start codes out of a NAL unit. */
function unescape(nalu: Buffer): Buffer {
  const out: number[] = [];
  let zeros = 0;
  for (const b of nalu) {
    if (zeros >= 2 && b === 3) {
      zeros = 0;
      continue;
    }
    zeros = b === 0 ? zeros + 1 : 0;
    out.push(b);
  }
  return Buffer.from(out);
}

class Bits {
  private at = 0;
  constructor(private readonly b: Buffer) {}
  bit(): number {
    const byte = this.b[this.at >> 3];
    if (byte === undefined) throw new Error('The camera described its video wrongly.');
    return (byte >> (7 - (this.at++ & 7))) & 1;
  }
  bits(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 2 + this.bit();
    return v;
  }
  skip(n: number) {
    this.at += n;
  }
  /** Exp-Golomb, unsigned. */
  ue(): number {
    let zeros = 0;
    while (!this.bit())
      if (++zeros > 32) throw new Error('The camera described its video wrongly.');
    return 2 ** zeros - 1 + this.bits(zeros);
  }
  se(): number {
    const v = this.ue();
    return v & 1 ? (v + 1) / 2 : -v / 2;
  }
}

function h264Info(sps: Buffer): TrackInfo {
  const r = new Bits(unescape(sps.subarray(1)));
  const profile = r.bits(8);
  r.skip(16);
  r.ue();
  let chroma = 1;
  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
    chroma = r.ue();
    if (chroma === 3) r.skip(1);
    r.ue();
    r.ue();
    r.skip(1);
    if (r.bit()) {
      for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
        if (!r.bit()) continue;
        let last = 8;
        let next = 8;
        for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
          if (next) next = (last + r.se() + 256) % 256;
          last = next || last;
        }
      }
    }
  }
  r.ue();
  const order = r.ue();
  if (order === 0) r.ue();
  else if (order === 1) {
    r.skip(1);
    r.se();
    r.se();
    for (let n = r.ue(); n > 0; n--) r.se();
  }
  r.ue();
  r.skip(1);
  const mbWidth = r.ue() + 1;
  const mapHeight = r.ue() + 1;
  const frames = r.bit();
  if (!frames) r.skip(1);
  r.skip(1);
  let [left, right, top, bottom] = [0, 0, 0, 0];
  if (r.bit()) [left, right, top, bottom] = [r.ue(), r.ue(), r.ue(), r.ue()];
  const cropX = chroma === 1 || chroma === 2 ? 2 : 1;
  const cropY = (chroma === 1 ? 2 : 1) * (2 - frames);
  return {
    mime: `video/mp4; codecs="avc1.${hex(sps[1]!)}${hex(sps[2]!)}${hex(sps[3]!)}"`,
    width: mbWidth * 16 - (left + right) * cropX,
    height: (2 - frames) * mapHeight * 16 - (top + bottom) * cropY,
  };
}

interface H265Info extends TrackInfo {
  /** general_profile_space … general_level_idc: 12 bytes, as hvcC wants them. */
  profile: Buffer;
  chroma: number;
  lumaDepth: number;
  chromaDepth: number;
  layers: number;
  nested: number;
}

function h265Info(sps: Buffer): H265Info {
  const raw = unescape(sps.subarray(2));
  const r = new Bits(raw);
  r.skip(4);
  const layers = r.bits(3);
  const nested = r.bit();
  const profile = Buffer.from(raw.subarray(1, 13));
  if (profile.length < 12) throw new Error('The camera described its video wrongly.');
  r.skip(96);
  const present = Array.from({ length: layers }, () => [r.bit(), r.bit()] as const);
  if (layers) r.skip((8 - layers) * 2);
  for (const [p, l] of present) r.skip((p ? 88 : 0) + (l ? 8 : 0));
  r.ue();
  const chroma = r.ue();
  if (chroma === 3) r.skip(1);
  let width = r.ue();
  let height = r.ue();
  if (r.bit()) {
    const [left, right, top, bottom] = [r.ue(), r.ue(), r.ue(), r.ue()];
    width -= (left + right) * (chroma === 1 || chroma === 2 ? 2 : 1);
    height -= (top + bottom) * (chroma === 1 ? 2 : 1);
  }
  const lumaDepth = r.ue() + 8;
  const chromaDepth = r.ue() + 8;

  // "hvc1.1.6.L120.90": profile, compatibility flags in reverse, tier and level, constraints.
  const space = ['', 'A', 'B', 'C'][profile[0]! >> 6]!;
  let compat = 0;
  for (let i = 0; i < 32; i++) if ((profile[1 + (i >> 3)]! >> (7 - (i & 7))) & 1) compat += 2 ** i;
  const constraints = [...profile.subarray(5, 11)];
  while (constraints.length && constraints.at(-1) === 0) constraints.pop();
  const codec = [
    'hvc1',
    `${space}${profile[0]! & 0x1f}`,
    compat.toString(16).toUpperCase(),
    `${profile[0]! & 0x20 ? 'H' : 'L'}${profile[11]!}`,
    ...constraints.map((c) => c.toString(16).toUpperCase()),
  ].join('.');
  return {
    mime: `video/mp4; codecs="${codec}"`,
    width,
    height,
    profile,
    chroma,
    lumaDepth,
    chromaDepth,
    layers: layers + 1,
    nested,
  };
}

/** The parameter sets are all there, so an init segment can be made. */
export function complete(codec: VideoCodec, s: ParameterSets): boolean {
  return Boolean(s.sps && s.sps.length > 4 && s.pps && (codec === 'h264' || s.vps));
}

/** The init segment, and what the browser has to know about the track. */
export function initSegment(
  codec: VideoCodec,
  s: ParameterSets,
): { info: TrackInfo; data: Buffer } {
  const sps = s.sps!;
  const pps = s.pps!;
  let info: TrackInfo;
  let config: Buffer;
  if (codec === 'h264') {
    info = h264Info(sps);
    config = box(
      'avcC',
      u8(1, sps[1]!, sps[2]!, sps[3]!, 0xff, 0xe1),
      u16(sps.length),
      sps,
      u8(1),
      u16(pps.length),
      pps,
    );
  } else {
    const h = h265Info(sps);
    info = { mime: h.mime, width: h.width, height: h.height };
    const sets = [s.vps!, sps, pps];
    config = box(
      'hvcC',
      u8(1),
      h.profile,
      u16(0xf000),
      u8(0xfc, 0xfc | h.chroma, 0xf8 | (h.lumaDepth - 8), 0xf8 | (h.chromaDepth - 8)),
      u16(0),
      // Lengths of 4 bytes.
      u8((h.layers << 3) | (h.nested << 2) | 3, sets.length),
      ...sets.flatMap((n) => [u8(0x80 | ((n[0]! >> 1) & 0x3f)), u16(1, n.length), n]),
    );
  }
  const { width, height } = info;
  const entry = box(
    codec === 'h264' ? 'avc1' : 'hvc1',
    u32(0),
    u16(0, 1),
    u32(0, 0, 0, 0),
    u16(width, height),
    u32(0x480000, 0x480000, 0),
    u16(1),
    Buffer.alloc(32),
    u16(0x18, 0xffff),
    config,
  );
  const empty = u32(0, 0);
  const stbl = box(
    'stbl',
    box('stsd', u32(0, 1), entry),
    box('stts', empty),
    box('stsc', empty),
    box('stsz', u32(0, 0, 0)),
    box('stco', empty),
  );
  const mdia = box(
    'mdia',
    box('mdhd', u32(0, 0, 0, TIMESCALE, 0), u16(0x55c4, 0)),
    box('hdlr', u32(0, 0), Buffer.from('vide'), u32(0, 0, 0), Buffer.from('Colony\0')),
    box(
      'minf',
      box('vmhd', u32(1), u16(0, 0, 0, 0)),
      box('dinf', box('dref', u32(0, 1), box('url ', u32(1)))),
      stbl,
    ),
  );
  const tkhd = box(
    'tkhd',
    u32(3, 0, 0, 1, 0, 0, 0, 0),
    u16(0, 0, 0, 0),
    MATRIX,
    u32(width * 65536, height * 65536),
  );
  const mvhd = box(
    'mvhd',
    u32(0, 0, 0, TIMESCALE, 0, 0x10000),
    u16(0x100, 0),
    u32(0, 0),
    MATRIX,
    Buffer.alloc(24),
    u32(2),
  );
  return {
    info,
    data: Buffer.concat([
      box('ftyp', Buffer.from('iso5'), u32(512), Buffer.from('iso5iso6mp41')),
      box('moov', mvhd, box('trak', tkhd, mdia), box('mvex', box('trex', u32(0, 1, 1, 0, 0, 0)))),
    ]),
  };
}

/** One picture as a fragment. `start` and `duration` are in 90 kHz ticks. */
export function fragment(
  sequence: number,
  unit: AccessUnit,
  start: number,
  duration: number,
): Buffer {
  const parts = unit.nalus.flatMap((n) => [u32(n.length), n]);
  const size = parts.reduce((n, p) => n + p.length, 0);
  // Key picture: depends on nothing. Others: depend on another, not a sync sample.
  const flags = unit.key ? 0x02000000 : 0x01010000;
  const moof = (offset: number) =>
    box(
      'moof',
      box('mfhd', u32(0, sequence)),
      box(
        'traf',
        box('tfhd', u32(0x020000, 1)),
        box('tfdt', u32(0x01000000, Math.floor(start / 2 ** 32), start % 2 ** 32)),
        // Offset of the data, then this sample's duration, size and flags.
        box('trun', u32(0x000701, 1, offset, duration, size, flags)),
      ),
    );
  const header = moof(moof(0).length + 8);
  return Buffer.concat([header, u32(size + 8), Buffer.from('mdat'), ...parts]);
}
