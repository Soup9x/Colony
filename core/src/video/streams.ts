import type { AccessUnit, VideoCodec } from './depacketize.js';
import { Depacketizer } from './depacketize.js';
import { complete, fragment, initSegment, TIMESCALE } from './fmp4.js';
import { playRtsp, VideoError, type RtspOptions } from './rtsp.js';

/**
 * Live video for boards. Each camera is opened once however many people look, only while
 * someone does, and passed on without decoding: H.264 or H.265 in, fragmented MP4 out.
 */
export const VIDEO_LIMITS = {
  /** Cameras open at once. */
  sources: 24,
  viewers: 100,
  /** Signed-out viewers from one address. */
  guestViewersPerIp: 16,
  /** No picture for this long after opening: give up. */
  firstPictureMs: 15_000,
  /** Kept open for someone who reloads. */
  lingerMs: 3_000,
  /** Pictures since the last key picture, for a viewer who joins. */
  gopBytes: 8 * 1024 * 1024,
  /** A viewer this far behind misses pictures until the next key picture. */
  viewerBufferBytes: 3 * 1024 * 1024,
} as const;

export interface VideoViewer {
  /** What follows can be played as `mime`; sent again when the video's format changes. */
  start(info: { mime: string; width: number; height: number }): void;
  data(chunk: Buffer): void;
  /** Bytes accepted by `data` that haven't left yet. */
  buffered(): number;
  /** The video ended; nothing follows. */
  end(message: string): void;
}

type Opener = typeof playRtsp;

interface Viewer {
  to: VideoViewer;
  /** Waits for a key picture, as it just joined or fell behind. */
  waiting: boolean;
}

class Source {
  readonly viewers = new Set<Viewer>();
  private readonly connection: { stop(): void };
  private codec: VideoCodec = 'h264';
  private depacketizer: Depacketizer | null = null;
  private init: ReturnType<typeof initSegment> | null = null;
  /** The parameter sets `init` was made from. */
  private made = '';
  private gop: Buffer[] = [];
  private gopBytes = 0;
  /** The newest picture: held back until the next one says how long it lasts. */
  private last: AccessUnit | null = null;
  private clock = 0;
  private sequence = 0;
  private closed = false;
  private readonly firstPicture: ReturnType<typeof setTimeout>;
  linger: ReturnType<typeof setTimeout> | undefined;

  constructor(
    open: Opener,
    opts: RtspOptions,
    private readonly onClosed: () => void,
  ) {
    this.firstPicture = setTimeout(
      () => this.close('The camera sent no picture.'),
      VIDEO_LIMITS.firstPictureMs,
    );
    this.connection = open(opts, {
      onTrack: ({ codec, sets }) => {
        this.codec = codec;
        this.depacketizer = new Depacketizer(codec, sets, (u) => this.picture(u));
      },
      onPacket: (p) => this.depacketizer?.push(p),
      onEnd: (err) =>
        this.close(
          err instanceof VideoError ? err.message : "The camera's video couldn't be read.",
        ),
    });
  }

  add(to: VideoViewer): Viewer {
    clearTimeout(this.linger);
    const v: Viewer = { to, waiting: true };
    this.viewers.add(v);
    if (this.init) {
      to.start(this.init.info);
      to.data(this.init.data);
      if (this.gop.length) {
        v.waiting = false;
        for (const f of this.gop) to.data(f);
      }
    }
    return v;
  }

  private picture(unit: AccessUnit) {
    if (unit.key) this.describe();
    if (!this.init) return;
    // NAL units are views into the network's buffers, which must not be kept.
    const own = { ...unit, nalus: unit.nalus.map((n) => Buffer.from(n)) };
    const prev = this.last;
    this.last = own;
    if (!prev) return;
    clearTimeout(this.firstPicture);
    // A camera's clock may jump: then a picture lasts as long as at 15 a second.
    const step = own.time - prev.time;
    const duration = step > 0 && step <= 10 * TIMESCALE ? step : TIMESCALE / 15;
    this.send(prev, fragment(++this.sequence, prev, this.clock, duration));
    this.clock += duration;
  }

  /** At a key picture: the format, when it is new. */
  private describe() {
    const sets = this.depacketizer!.sets;
    if (!complete(this.codec, sets)) return;
    const made = [sets.vps, sets.sps, sets.pps].map((s) => s?.toString('base64')).join();
    if (made === this.made) return;
    // The picture held back is of the old format, and is lost.
    this.last = null;
    this.gop = [];
    this.gopBytes = 0;
    this.init = initSegment(this.codec, sets);
    this.made = made;
    for (const v of this.viewers) {
      v.waiting = true;
      v.to.start(this.init.info);
      v.to.data(this.init.data);
    }
  }

  private send(unit: AccessUnit, data: Buffer) {
    if (unit.key) {
      this.gop = [];
      this.gopBytes = 0;
    }
    if (unit.key || this.gop.length) {
      this.gop.push(data);
      this.gopBytes += data.length;
      // Too much to keep: who joins now waits for the next key picture.
      if (this.gopBytes > VIDEO_LIMITS.gopBytes) this.gop = [];
    }
    for (const v of this.viewers) {
      if (unit.key) v.waiting = false;
      if (v.to.buffered() > VIDEO_LIMITS.viewerBufferBytes) v.waiting = true;
      if (!v.waiting) v.to.data(data);
    }
  }

  close(message: string) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.firstPicture);
    clearTimeout(this.linger);
    // `open` may end at once, before it returned.
    queueMicrotask(() => this.connection.stop());
    this.onClosed();
    const viewers = [...this.viewers];
    this.viewers.clear();
    for (const v of viewers) v.to.end(message);
  }
}

export class VideoStreams {
  private readonly sources = new Map<string, Source>();

  constructor(private readonly open: Opener = playRtsp) {}

  get stats() {
    let viewers = 0;
    for (const s of this.sources.values()) viewers += s.viewers.size;
    return { sources: this.sources.size, viewers };
  }

  /** Watch an address (already checked). Returns the function that stops. */
  watch(opts: RtspOptions, viewer: VideoViewer): () => void {
    const key = JSON.stringify([
      opts.url.toString(),
      opts.ca ?? null,
      opts.serverName ?? null,
      opts.maxVersion ?? null,
      opts.username ?? null,
      opts.password ?? null,
    ]);
    let source = this.sources.get(key);
    if (!source) {
      if (this.sources.size >= VIDEO_LIMITS.sources)
        throw new VideoError(`Colony shows at most ${VIDEO_LIMITS.sources} cameras at a time.`);
      const made = new Source(this.open, opts, () => {
        if (this.sources.get(key) === made) this.sources.delete(key);
      });
      this.sources.set(key, (source = made));
    }
    const from = source;
    const v = from.add(viewer);
    return () => {
      if (!from.viewers.delete(v) || from.viewers.size) return;
      from.linger = setTimeout(() => from.close(''), VIDEO_LIMITS.lingerMs);
    };
  }

  stop() {
    for (const s of [...this.sources.values()]) s.close('Colony is stopping.');
  }
}
