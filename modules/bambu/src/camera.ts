import type { Sdk, TlsConnection, VideoSource } from '@colony/sdk';
import { BambuError, explain, target, type Printer } from './link.ts';

/**
 * The camera of the A1 and P1 series: over TLS on port 6000, after a sign-in of 80 bytes, the
 * printer sends one JPEG after another, about one a second. The connection is there while someone
 * looks. The other series have live video (RTSPS on port 322), which the core plays.
 */
const PICTURE_PORT = 6000;
const VIDEO_PORT = 322;
/** Nobody asked for a picture for this long: let go. */
const UNWATCHED_MS = 20_000;
const WAIT_MS = 8_000;
const MAX_JPEG = 2 * 1024 * 1024;

export const videoOf = (p: Printer): VideoSource => {
  const { host, caCert, serverName, maxVersion } = target(p, VIDEO_PORT);
  return {
    url: `rtsps://${host}:${VIDEO_PORT}/streaming/live/1`,
    username: 'bblp',
    password: p.code,
    ...(caCert ? { caCert } : {}),
    ...(serverName ? { serverName } : {}),
    ...(maxVersion ? { maxVersion } : {}),
  };
};

export function signIn(code: string): Buffer {
  const b = Buffer.alloc(80);
  b.writeUInt32LE(0x40, 0);
  b.writeUInt32LE(0x3000, 4);
  b.write('bblp', 16, 32, 'ascii');
  b.write(code, 48, 32, 'ascii');
  return b;
}

/** Pictures from pieces cut anywhere: a header of 16 bytes that starts with the size, a JPEG. */
export class PictureReader {
  private chunks: Buffer[] = [];
  private size = 0;
  private need = 16;

  /** The newest whole picture in what has arrived, or null. */
  push(chunk: Uint8Array): Buffer | null {
    this.chunks.push(Buffer.from(chunk));
    this.size += chunk.length;
    let newest: Buffer | null = null;
    if (this.size < this.need) return null;
    let all = Buffer.concat(this.chunks, this.size);
    for (;;) {
      this.need = 16;
      if (all.length < 16) break;
      const length = all.readUInt32LE(0);
      if (length < 4 || length > MAX_JPEG) throw new BambuError('The camera sent no picture.');
      this.need = 16 + length;
      if (all.length < this.need) break;
      const picture = all.subarray(16, this.need);
      // JPEG and nothing else: the page shows it as it is.
      if (picture.readUInt16BE(0) !== 0xffd8) throw new BambuError('The camera sent no picture.');
      newest = picture;
      all = all.subarray(this.need);
    }
    this.chunks = [all];
    this.size = all.length;
    return newest;
  }
}

export class Camera {
  private connection: TlsConnection | null = null;
  private newest: { picture: string; at: number } | null = null;
  private first: Promise<string> | null = null;
  private askedAt = 0;

  constructor(
    private readonly sdk: Sdk,
    private readonly printer: Printer,
  ) {}

  /** The newest picture as a data: URL; the first one takes a moment. */
  picture(): Promise<string> {
    this.askedAt = Date.now();
    if (this.connection && this.newest && Date.now() - this.newest.at < WAIT_MS)
      return Promise.resolve(this.newest.picture);
    this.first ??= this.open().finally(() => (this.first = null));
    return this.first;
  }

  /** Every half minute; for a camera that went quiet. False when nobody looks. */
  tick(): boolean {
    if (Date.now() - this.askedAt <= UNWATCHED_MS) return true;
    this.stop();
    return false;
  }

  stop() {
    this.connection?.close();
    this.connection = null;
    this.newest = null;
  }

  private open(): Promise<string> {
    this.stop();
    const reader = new PictureReader();
    return new Promise<string>((resolve, reject) => {
      let mine: TlsConnection | null = null;
      const fail = (err: Error) => {
        clearTimeout(timer);
        mine?.close();
        if (this.connection === mine) this.stop();
        reject(err);
      };
      const timer = setTimeout(
        () => fail(new BambuError('The camera sends no picture. It may be turned off.')),
        WAIT_MS,
      );
      this.sdk.tls
        .connect(target(this.printer, PICTURE_PORT), {
          data: (chunk) => {
            if (!mine || this.connection !== mine) return;
            try {
              const picture = reader.push(chunk);
              if (!picture) return;
              const url = `data:image/jpeg;base64,${picture.toString('base64')}`;
              this.newest = { picture: url, at: Date.now() };
              clearTimeout(timer);
              resolve(url);
              if (Date.now() - this.askedAt > UNWATCHED_MS) this.stop();
            } catch (err) {
              fail(err as Error);
            }
          },
          // It hangs up on a wrong code without a word.
          close: () => fail(new BambuError('The camera ended the connection.')),
        })
        .then(
          (c) => {
            mine = c;
            this.connection = c;
            c.write(signIn(this.printer.code));
          },
          (err: unknown) => fail(explain(err, this.printer)),
        );
    });
  }
}
