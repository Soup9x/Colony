import { createHash } from 'node:crypto';
import tls from 'node:tls';
import type { ParameterSets, VideoCodec } from './depacketize.js';

/**
 * A small RTSP client (RFC 2326) that only plays: the video track of one address, over TLS,
 * with the media interleaved on the same connection. That is what UniFi Protect and other
 * recorders serve, and it needs one outgoing connection and no open ports.
 */
export interface RtspOptions {
  /** `rtsps://host:port/path`. The path may be a secret: it is never logged or in an error. */
  url: URL;
  ca?: string[];
  lookup: tls.ConnectionOptions['lookup'];
  /** The name the certificate has to be for, when it isn't the host's. */
  serverName?: string;
  maxVersion?: 'TLSv1.2';
  /** Given only to a server that asks, never logged or in an error. */
  username?: string;
  password?: string;
  /** Give up when nothing arrives for this long. */
  idleMs?: number;
}

export interface RtspHandlers {
  onTrack(track: { codec: VideoCodec; sets: ParameterSets }): void;
  onPacket(rtp: Buffer): void;
  /** Called once, also after `stop()`, then without an error. */
  onEnd(error: Error | null): void;
}

export class VideoError extends Error {}

const MAX_HEAD = 64 * 1024;

export function playRtsp(opts: RtspOptions, on: RtspHandlers): { stop(): void } {
  const { url } = opts;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const where = `${url.hostname}:${url.port}`;
  const idleMs = opts.idleMs ?? 10_000;
  let ended = false;
  let cseq = 0;
  let session = '';
  let playing = false;
  let keepAlive: ReturnType<typeof setInterval> | undefined;
  let buffered: Buffer = Buffer.alloc(0);
  const waiting = new Map<number, (r: Reply) => void>();

  const socket = tls.connect({
    host,
    port: Number(url.port),
    // Always checked, name included: no caller, and so no module, can turn this off.
    rejectUnauthorized: true,
    ...(opts.serverName
      ? { servername: opts.serverName }
      : /^[\d.]+$|:/.test(host)
        ? {}
        : { servername: host }),
    // As for sdk.http.fetch: a certificate that was given is trusted itself.
    ...(opts.ca ? { ca: opts.ca, allowPartialTrustChain: true } : {}),
    ...(opts.maxVersion ? { maxVersion: opts.maxVersion } : {}),
    ...(opts.lookup ? { lookup: opts.lookup } : {}),
  } as tls.ConnectionOptions);

  const end = (error: Error | null) => {
    if (ended) return;
    ended = true;
    clearInterval(keepAlive);
    socket.destroy();
    on.onEnd(error);
  };
  const fail = (message: string) => end(new VideoError(message));

  socket.setTimeout(idleMs, () => fail(`${where} stopped sending video.`));
  socket.on('error', (e: NodeJS.ErrnoException) => fail(explain(e, where)));
  socket.on('close', () => fail(`${where} closed the video connection.`));
  socket.on('data', (chunk: Buffer) => {
    if (ended) return;
    buffered = buffered.length ? Buffer.concat([buffered, chunk]) : chunk;
    try {
      read();
    } catch (err) {
      end(err instanceof Error ? err : new VideoError(String(err)));
    }
  });

  /** Take whole messages off the front: `$ channel length data`, or an RTSP reply. */
  function read() {
    let at = 0;
    while (!ended && at < buffered.length) {
      if (buffered[at] === 0x24) {
        if (buffered.length < at + 4) break;
        const next = at + 4 + buffered.readUInt16BE(at + 2);
        if (buffered.length < next) break;
        // Channel 0 is the video; 1 is its RTCP.
        if (buffered[at + 1] === 0) on.onPacket(buffered.subarray(at + 4, next));
        at = next;
        continue;
      }
      const stop = buffered.indexOf('\r\n\r\n', at, 'latin1');
      if (stop < 0) {
        if (buffered.length - at > MAX_HEAD) throw new VideoError(`${where} doesn't speak RTSP.`);
        break;
      }
      const lines = buffered.toString('utf8', at, stop).split('\r\n');
      const headers = new Map<string, string>();
      const challenges: string[] = [];
      for (const l of lines.slice(1)) {
        const colon = l.indexOf(':');
        if (colon <= 0) continue;
        const name = l.slice(0, colon).toLowerCase();
        headers.set(name, l.slice(colon + 1).trim());
        if (name === 'www-authenticate') challenges.push(l.slice(colon + 1).trim());
      }
      const length = Number(headers.get('content-length') ?? 0);
      if (!(length >= 0 && length <= MAX_HEAD)) throw new VideoError(`${where} sent too much.`);
      if (buffered.length < stop + 4 + length) break;
      const body = buffered.toString('utf8', stop + 4, stop + 4 + length);
      at = stop + 4 + length;
      const status = /^RTSP\/1\.\d (\d{3})/.exec(lines[0]!);
      // A request from the server (rare); nothing here answers those.
      if (!status) {
        if (!/ RTSP\/1\.\d$/.test(lines[0]!)) throw new VideoError(`${where} doesn't speak RTSP.`);
        continue;
      }
      const id = Number(headers.get('cseq'));
      waiting.get(id)?.({ status: Number(status[1]), headers, challenges, body });
      waiting.delete(id);
    }
    buffered = at ? buffered.subarray(at) : buffered;
  }

  /** Set once the server has asked for a name and password. */
  let authorize: ((method: string, target: string) => string) | null = null;

  async function request(
    method: string,
    target: string,
    headers: Record<string, string> = {},
  ): Promise<Reply> {
    const reply = await send(method, target, headers);
    if (reply.status !== 401 || opts.password === undefined) return reply;
    // It asks for the first time, or its nonce has run out.
    const next = authorization(reply.challenges, opts.username ?? '', opts.password);
    if (!next) return reply;
    authorize = next;
    return send(method, target, headers);
  }

  function send(method: string, target: string, headers: Record<string, string>) {
    const id = ++cseq;
    const lines = [
      `${method} ${target} RTSP/1.0`,
      `CSeq: ${id}`,
      'User-Agent: Colony',
      ...(session ? [`Session: ${session}`] : []),
      ...(authorize ? [`Authorization: ${authorize(method, target)}`] : []),
      ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
    ];
    const reply = new Promise<Reply>((resolve) => waiting.set(id, resolve));
    socket.write(`${lines.join('\r\n')}\r\n\r\n`);
    return reply;
  }

  async function start() {
    const base = url.toString();
    const described = await request('DESCRIBE', base, { Accept: 'application/sdp' });
    if (described.status === 404)
      throw new VideoError(`${where} has no such video stream. It may have been turned off.`);
    if (described.status === 401)
      throw new VideoError(`${where} refused the camera's name and password.`);
    if (described.status !== 200)
      throw new VideoError(`${where} refused the video stream (RTSP ${described.status}).`);
    const track = videoTrack(described.body);
    const from = described.headers.get('content-base') ?? base;
    const setup = await request('SETUP', controlUrl(from, track.control, url), {
      Transport: 'RTP/AVP/TCP;unicast;interleaved=0-1',
    });
    if (setup.status !== 200)
      throw new VideoError(`${where} refused to send video (RTSP ${setup.status}).`);
    const [id = '', ...params] = (setup.headers.get('session') ?? '').split(';');
    session = id.trim();
    const timeout = Number(/timeout=(\d+)/.exec(params.join(';'))?.[1] ?? 60);
    on.onTrack({ codec: track.codec, sets: track.sets });
    const play = await request('PLAY', base, { Range: 'npt=0.000-' });
    if (play.status !== 200)
      throw new VideoError(`${where} refused to play the video (RTSP ${play.status}).`);
    if (ended) return;
    playing = true;
    keepAlive = setInterval(
      () => void request('OPTIONS', base),
      Math.min(Math.max(timeout / 2, 5), 30) * 1000,
    );
  }

  socket.once('secureConnect', () => {
    start().catch((err: unknown) => end(err instanceof Error ? err : new Error(String(err))));
  });

  return {
    stop() {
      if (ended) return;
      // Tell the server, so that it doesn't keep the session until it times out.
      if (!playing || !socket.writable) return end(null);
      ended = true;
      clearInterval(keepAlive);
      void request('TEARDOWN', url.toString());
      socket.end();
      setTimeout(() => socket.destroy(), 1000).unref();
      on.onEnd(null);
    },
  };
}

interface Reply {
  status: number;
  headers: Map<string, string>;
  challenges: string[];
  body: string;
}

/**
 * How to answer a server's `WWW-Authenticate` (RFC 2069 and 2617 without qop, which is what
 * cameras use): Digest where it is offered, else Basic.
 */
export function authorization(
  challenges: string[],
  username: string,
  password: string,
): ((method: string, target: string) => string) | null {
  const digest = challenges.find((c) => /^digest /i.test(c));
  if (digest) {
    const param = (name: string) => new RegExp(`[ ,]${name}="([^"]*)"`, 'i').exec(digest)?.[1];
    const algorithm = /[ ,]algorithm="?([\w-]+)/i.exec(digest)?.[1]?.toLowerCase() ?? 'md5';
    const realm = param('realm');
    const nonce = param('nonce');
    if (algorithm === 'md5' && realm !== undefined && nonce !== undefined) {
      const md5 = (s: string) => createHash('md5').update(s).digest('hex');
      const opaque = param('opaque');
      return (method, target) => {
        const response = md5(
          `${md5(`${username}:${realm}:${password}`)}:${nonce}:${md5(`${method}:${target}`)}`,
        );
        return (
          `Digest username="${username}", realm="${realm}", nonce="${nonce}", ` +
          `uri="${target}", response="${response}"` +
          (opaque === undefined ? '' : `, opaque="${opaque}"`)
        );
      };
    }
  }
  if (!challenges.some((c) => /^basic\b/i.test(c))) return null;
  const basic = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  return () => basic;
}

/** The first H.264 or H.265 track of a session description (SDP). */
export function videoTrack(sdp: string): {
  codec: VideoCodec;
  control: string;
  sets: ParameterSets;
} {
  const media = sdp.split(/\r?\n(?=m=)/).slice(1);
  const videos = media.filter((m) => m.startsWith('m=video'));
  for (const m of videos) {
    const [first = '', ...lines] = m.split(/\r?\n/);
    const attr = (name: string) =>
      lines.find((l) => l.startsWith(`a=${name}:`))?.slice(name.length + 3);
    const encoding = lines
      .map((l) => /^a=rtpmap:\d+ ([A-Za-z0-9]+)\/90000/.exec(l)?.[1]?.toUpperCase())
      .find(Boolean);
    const codec = encoding === 'H264' ? 'h264' : encoding === 'H265' ? 'h265' : null;
    if (!codec) continue;
    if (/ RTP\/SAVPF? /.test(first))
      throw new VideoError(
        "This video is encrypted once more inside TLS (SRTP), which Colony can't read.",
      );
    const fmtp = attr('fmtp') ?? '';
    const param = (name: string) => {
      const v = new RegExp(`${name}=([^;\\s]+)`).exec(fmtp)?.[1];
      return v ? v.split(',').map((x) => Buffer.from(x, 'base64')) : [];
    };
    const sets: ParameterSets = {};
    if (codec === 'h264') {
      const [sps, pps] = param('sprop-parameter-sets');
      if (sps?.length && pps?.length) Object.assign(sets, { sps, pps });
    } else {
      const [vps, sps, pps] = ['vps', 'sps', 'pps'].map((s) => param(`sprop-${s}`)[0]);
      if (vps?.length && sps?.length && pps?.length) Object.assign(sets, { vps, sps, pps });
    }
    return { codec, control: attr('control') ?? '*', sets };
  }
  throw new VideoError(
    videos.length
      ? "The camera's video is neither H.264 nor H.265."
      : 'The camera sent no video track.',
  );
}

/** Where to SETUP the track. Always on the connection's own server. */
function controlUrl(base: string, control: string, url: URL): string {
  if (control === '*' || !control) return url.toString();
  if (/^rtsps?:\/\//i.test(control)) return control;
  return `${base.replace(/\/$/, '')}/${control}`;
}

/** What went wrong with the connection. The module's words follow the codes in it. */
function explain(e: NodeJS.ErrnoException, where: string): string {
  if (e.code === 'ERR_PERMISSION') return e.message;
  if (e.code === 'ERR_TLS_CERT_ALTNAME_INVALID')
    return `The certificate for video at ${where} is for another name.`;
  if (/CERT|SIGNATURE|ISSUER/.test(e.code ?? ''))
    return `Colony doesn't trust the certificate for video at ${where} (${e.code}). It may be another one than the web page's: add it under the certificate to trust.`;
  return `Couldn't reach the video at ${where}: ${e.code ?? 'the connection failed'}.`;
}
