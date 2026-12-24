import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeRecorder, H264, H265, nalusOf, rtp } from '../test/rtsp.js';
import { Depacketizer, type AccessUnit, type VideoCodec } from './depacketize.js';
import { fragment, initSegment } from './fmp4.js';
import { playRtsp, videoTrack, type RtspHandlers } from './rtsp.js';
import { VIDEO_LIMITS, VideoStreams, type VideoViewer } from './streams.js';

const collect = (codec: VideoCodec, packets: Buffer[]) => {
  const units: AccessUnit[] = [];
  const d = new Depacketizer(codec, {}, (u) => units.push(u));
  packets.forEach((p) => d.push(p));
  return { units, sets: d.sets };
};

describe('pictures from RTP packets', () => {
  const nalus = nalusOf(H264);
  const [sps, pps, key] = [7, 8, 5].map((t) => nalus.find((n) => (n[0]! & 0x1f) === t)!) as [
    Buffer,
    Buffer,
    Buffer,
  ];

  it('H.264: parameter sets in one packet, a picture in pieces', () => {
    const len = (n: Buffer) => Buffer.from([n.length >> 8, n.length & 255]);
    const stap = Buffer.concat([Buffer.from([0x78]), len(sps), sps, len(pps), pps]);
    const cut = 5;
    const fu = (flags: number, data: Buffer) =>
      Buffer.concat([Buffer.from([(key[0]! & 0xe0) | 28, flags | 5]), data]);
    const { units, sets } = collect('h264', [
      rtp(stap, 1000, false),
      rtp(fu(0x80, key.subarray(1, cut)), 1000, false),
      rtp(fu(0x40, key.subarray(cut)), 1000),
    ]);
    expect(units).toEqual([{ nalus: [key], time: 0, key: true }]);
    expect(sets).toEqual({ sps, pps });
  });

  it('ends a picture at a new time when nothing marked its end, past the 32-bit wrap', () => {
    const other = Buffer.from([0x41, 1, 2, 3]);
    const { units } = collect('h264', [
      rtp(key, 0xfffffff0, false),
      rtp(other, 0x10, false),
      rtp(other, 0x20),
    ]);
    expect(units.map((u) => [u.time, u.key])).toEqual([
      [0, true],
      [0x20, false],
      [0x30, false],
    ]);
  });

  it('H.265: a picture in pieces, and what the browser needs to know', () => {
    const all = nalusOf(H265);
    const type = (n: Buffer) => (n[0]! >> 1) & 0x3f;
    const picture = all.find((n) => type(n) < 32)!;
    const fu = (flags: number, data: Buffer) =>
      Buffer.concat([
        Buffer.from([(picture[0]! & 0x81) | (49 << 1), picture[1]!, flags | type(picture)]),
        data,
      ]);
    const { units, sets } = collect('h265', [
      ...all.filter((n) => type(n) >= 32 && type(n) <= 34).map((n) => rtp(n, 0, false)),
      rtp(fu(0x80, picture.subarray(2, 9)), 0, false),
      rtp(fu(0x40, picture.subarray(9)), 0),
    ]);
    expect(units).toEqual([{ nalus: [picture], time: 0, key: true }]);
    const { info } = initSegment('h265', sets);
    expect(info).toMatchObject({ width: 64, height: 48 });
    expect(info.mime).toMatch(/codecs="hvc1\.\d+\.[0-9A-F]+\.L\d+/);
  });

  it('skips broken packets', () => {
    const junk = [Buffer.alloc(3), rtp(Buffer.from([0x7c]), 0), rtp(Buffer.from([0x78, 9]), 0)];
    expect(collect('h264', junk).units).toEqual([]);
    expect(collect('h265', junk).units).toEqual([]);
  });

  it('MP4: the size, the codec, and boxes that add up', () => {
    const { info, data } = initSegment('h264', { sps, pps });
    expect(info).toMatchObject({ width: 64, height: 48 });
    expect(info.mime).toBe(`video/mp4; codecs="avc1.${sps.toString('hex', 1, 4).toUpperCase()}"`);
    const f = fragment(1, { nalus: [key], time: 0, key: true }, 0, 3000);
    const boxes = (b: Buffer) => {
      const out: string[] = [];
      let at = 0;
      for (; at < b.length; at += b.readUInt32BE(at))
        out.push(b.toString('latin1', at + 4, at + 8));
      expect(at).toBe(b.length);
      return out;
    };
    expect(boxes(data)).toEqual(['ftyp', 'moov']);
    expect(boxes(f)).toEqual(['moof', 'mdat']);
    // `trun` points at the first byte of the picture.
    const trun = f.indexOf('trun');
    expect(f.readUInt32BE(trun + 12)).toBe(f.indexOf('mdat') + 4);
  });
});

describe('session descriptions', () => {
  const sdp = (...lines: string[]) => ['v=0', ...lines].join('\r\n');
  it('says what is wrong with video it cannot read', () => {
    expect(() => videoTrack(sdp('m=audio 0 RTP/AVP 0'))).toThrow(/no video track/);
    expect(() => videoTrack(sdp('m=video 0 RTP/AVP 26', 'a=rtpmap:26 JPEG/90000'))).toThrow(
      /neither H.264 nor H.265/,
    );
    expect(() => videoTrack(sdp('m=video 0 RTP/SAVP 96', 'a=rtpmap:96 H264/90000'))).toThrow(
      /SRTP/,
    );
  });
});

describe('a recorder', () => {
  const cleanup: (() => unknown)[] = [];
  afterEach(async () => {
    for (const f of cleanup.splice(0).reverse()) await f();
  });
  const recorder = async (o?: Parameters<typeof fakeRecorder>[0]) => {
    const r = await fakeRecorder(o);
    cleanup.push(() => r.close());
    return r;
  };
  type Recorder = Awaited<ReturnType<typeof recorder>>;
  const address = (r: Recorder, over: { ca?: string[]; path?: string } = {}) => ({
    url: new URL(`rtsps://localhost:${r.port}/${over.path ?? 'secret-path'}`),
    ca: over.ca ?? [r.cert],
    lookup: undefined,
  });
  const streamsOf = () => {
    const s = new VideoStreams();
    cleanup.push(() => s.stop());
    return s;
  };
  const viewer = (buffered = () => 0) => {
    const got = { starts: 0, data: [] as Buffer[], end: null as string | null };
    const to: VideoViewer = {
      start: () => void got.starts++,
      data: (c) => void got.data.push(c),
      buffered,
      end: (m) => void (got.end = m),
    };
    return { got, to };
  };
  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 200 && !ok(); i++) await sleep(20);
    expect(ok()).toBe(true);
  };

  it('is asked once for everyone who watches, and let go after the last one', async () => {
    const r = await recorder();
    const streams = streamsOf();
    const a = viewer();
    const b = viewer();
    const stopA = streams.watch(address(r), a.to);
    await until(() => a.got.data.length > 4);
    const stopB = streams.watch(address(r), b.to);
    // Who joins gets the format and the pictures since the last key picture at once.
    expect(b.got.starts).toBe(1);
    expect(b.got.data.length).toBeGreaterThan(1);
    expect(b.got.data[0]!.includes('moov')).toBe(true);
    expect(streams.stats).toEqual({ sources: 1, viewers: 2 });
    expect(r.connections()).toBe(1);
    stopA();
    stopB();
    await until(() => r.open() === 0);
    expect(streams.stats).toEqual({ sources: 0, viewers: 0 });
    expect(r.requests.at(-1)).toMatch(/^TEARDOWN/);
    expect(a.got.end).toBeNull();
  }, 15_000);

  it('skips pictures for a viewer who is behind, until a key picture', async () => {
    const r = await recorder();
    let behind = false;
    const slow = viewer(() => (behind ? VIDEO_LIMITS.viewerBufferBytes + 1 : 0));
    streamsOf().watch(address(r), slow.to);
    await until(() => slow.got.data.length > 3);
    behind = true;
    await sleep(100);
    const n = slow.got.data.length;
    await sleep(100);
    expect(slow.got.data.length).toBe(n);
    behind = false;
    await until(() => slow.got.data.length > n);
    // Flags of a key picture.
    expect(slow.got.data[n]!.includes(Buffer.from([2, 0, 0, 0]))).toBe(true);
  });

  it('tells viewers when the connection is lost', async () => {
    const r = await recorder();
    const streams = streamsOf();
    const v = viewer();
    streams.watch(address(r), v.to);
    await until(() => v.got.data.length > 2);
    r.drop();
    await until(() => v.got.end !== null);
    expect(v.got.end).toMatch(/closed the video connection/);
    expect(streams.stats.sources).toBe(0);
  });

  const failure = (o: Parameters<typeof playRtsp>[0]) =>
    new Promise<string>((resolve) => {
      const on: RtspHandlers = {
        onTrack() {},
        onPacket() {},
        onEnd: (e) => resolve(e?.message ?? ''),
      };
      playRtsp(o, on);
    });

  it('always checks the certificate, its name included', async () => {
    const r = await recorder();
    const other = await recorder({ name: 'elsewhere.test' });
    expect(await failure({ ...address(r), ca: [other.cert] })).toMatch(/doesn't trust/);
    expect(await failure(address(other))).toMatch(/for another name/);
    expect(r.requests).toEqual([]);
    expect(other.requests).toEqual([]);
  });

  it('signs in where a camera asks for it, whose certificate names a serial number', async () => {
    for (const auth of ['digest', 'basic'] as const) {
      const r = await recorder({ auth, name: '01P00A000000001' });
      const as = { username: 'bblp', password: 'pass-word', serverName: '01P00A000000001' };
      const { got, to } = viewer();
      const stop = streamsOf().watch({ ...address(r), ...as }, to);
      await until(() => got.data.length > 2);
      stop();
      const wrong = await failure({ ...address(r), ...as, password: 'other-word' });
      expect(wrong).toMatch(/refused the camera's name and password/);
      expect(wrong).not.toContain('other-word');
      expect(await failure({ ...address(r), serverName: as.serverName })).toMatch(/refused/);
      expect(await failure({ ...address(r), ...as, serverName: '01P00A000000002' })).toMatch(
        /for another name/,
      );
    }
  });

  it('never says the path, which is a secret', async () => {
    const r = await recorder();
    const message = await failure(address(r, { path: 'old-hidden-path' }));
    expect(message).toMatch(/no such video stream/);
    expect(message).not.toContain('hidden');
    const srtp = await recorder({ profile: 'RTP/SAVP' });
    expect(await failure(address(srtp))).toMatch(/SRTP/);
  });
});
