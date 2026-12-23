import { createHash } from 'node:crypto';
import tls from 'node:tls';
import type { AddressInfo } from 'node:net';
import { createSelfSigned } from '../agents/cert.js';

/** Four 64x48 pictures of H.264 (Annex B), every second one a key picture, made with ffmpeg. */
export const H264 =
  'AAAAAWdCwAqmERHsBEAAAAMAQAAABQPEiYRgAAAAAWjIQgOSyAAAAWWIggf4ixQABB1jgACBXHAAEL6+++uuuuuuuvAAAAABQZocDvGwAAAAAWdCwAqmERHsBEAAAAMAQAAABQPEiYRgAAAAAWjIQgOSyAAAAWWIgQCHiMUAAQdY4AAgVxwABC+vvvrrrrrrrrwAAAABQZocDfGw';
/** SEI-free H.265: one 64x48 key picture with its parameter sets. */
export const H265 =
  'AAAAAUABDAH//wQIAAADAJ4IAAADAAAelZgJAAAAAUIBAQQIAAADAJ4IAAADAAAekAQQYssrNcmV4C3AgIABAAADAAEAAAMACggAAAABRAHBcxgxCJAAAAEoAa8FWP6DWoKFbwoj0SjtDma5KS6d+f8uMQ7+vTw/5zn9QiuNO2uvKYckXzMxT0bbbibh/mUdlCrUMHpDaDdX3CsSF5RU8JkXrzzVUtAElPD8tCm0vNc8Ku4534PvyGjao5NdArsT0+tPVDT5GtSnY/0sZJQyfpX2Fezn7x8Q2AlprPq/yf0tWiaqhxzEDxZ7hnc7qZug+uO2VNd7SSps07uVi/qVY4EYKETxXJICLbhbG4+/wT1nBSOlV8LFBncCUIv93g==';

export function nalusOf(base64: string): Buffer[] {
  const b = Buffer.from(base64, 'base64');
  const starts: [from: number, data: number][] = [];
  for (let i = 0; i + 3 <= b.length; i++) {
    if (b[i] || b[i + 1] || b[i + 2] !== 1) continue;
    starts.push([i && !b[i - 1] ? i - 1 : i, i + 3]);
  }
  return starts.map(([, data], n) => b.subarray(data, starts[n + 1]?.[0] ?? b.length));
}

export function rtp(payload: Buffer, time: number, marker = true): Buffer {
  const head = Buffer.alloc(12);
  head[0] = 0x80;
  head[1] = 96 | (marker ? 0x80 : 0);
  head.writeUInt32BE(time >>> 0, 4);
  return Buffer.concat([head, payload]);
}

const md5 = (s: string) => createHash('md5').update(s).digest('hex');
/** Is this request signed by bblp with the password "pass-word"? */
function signedIn(req: string, kind: 'digest' | 'basic'): boolean {
  const sent = /^Authorization: (.*)$/m.exec(req)?.[1]?.trim() ?? '';
  if (kind === 'basic') return sent === `Basic ${btoa('bblp:pass-word')}`;
  const [method, uri] = req.split(' ');
  const hash = md5(`${md5('bblp:LIVE555:pass-word')}:n0nce:${md5(`${method}:${uri}`)}`);
  return sent.includes(`uri="${uri}"`) && sent.includes(`response="${hash}"`);
}

/** A recorder with one camera, over TLS: just enough RTSP, sending the pictures in a loop. */
export async function fakeRecorder(
  opts: { profile?: string; name?: string; auth?: 'digest' | 'basic' } = {},
) {
  const own = createSelfSigned(new Date(), { dnsNames: [opts.name ?? 'localhost'] });
  const requests: string[] = [];
  const open = new Set<tls.TLSSocket>();
  let connections = 0;
  const slices = nalusOf(H264).filter((n) => ![7, 8].includes(n[0]! & 0x1f));
  const [sps, pps] = [7, 8].map((t) =>
    nalusOf(H264)
      .find((n) => (n[0]! & 0x1f) === t)!
      .toString('base64'),
  );
  const server = tls.createServer({ key: own.key, cert: own.cert }, (socket) => {
    connections++;
    open.add(socket);
    let timer: ReturnType<typeof setInterval> | undefined;
    socket.on('error', () => {});
    socket.on('close', () => {
      open.delete(socket);
      clearInterval(timer);
    });
    socket.on('data', (d) => {
      for (const req of d.toString().split('\r\n\r\n').filter(Boolean)) {
        requests.push(req);
        const cseq = /CSeq: (\d+)/.exec(req)?.[1];
        const answer = (status: string, headers = '', body = '') =>
          socket.write(
            `RTSP/1.0 ${status}\r\nCSeq: ${cseq}\r\n${headers}${body ? `Content-Length: ${body.length}\r\n` : ''}\r\n${body}`,
          );
        if (opts.auth && !signedIn(req, opts.auth)) {
          answer(
            '401 Unauthorized',
            opts.auth === 'basic'
              ? 'WWW-Authenticate: Basic realm="LIVE555"\r\n'
              : 'WWW-Authenticate: Digest realm="LIVE555", nonce="n0nce"\r\n',
          );
          continue;
        }
        if (req.startsWith('DESCRIBE')) {
          if (!req.includes('/secret-path')) {
            answer('404 Not Found');
            continue;
          }
          answer(
            '200 OK',
            '',
            [
              'v=0',
              'm=audio 0 RTP/AVP 97',
              'a=control:audio',
              `m=video 0 ${opts.profile ?? 'RTP/AVP'} 96`,
              'a=rtpmap:96 H264/90000',
              `a=fmtp:96 packetization-mode=1;sprop-parameter-sets=${sps},${pps}`,
              'a=control:trackID=1',
              '',
            ].join('\r\n'),
          );
        } else if (req.startsWith('SETUP')) answer('200 OK', 'Session: abc;timeout=60\r\n');
        else if (req.startsWith('PLAY')) {
          answer('200 OK');
          let n = 0;
          timer = setInterval(() => {
            const packet = rtp(slices[n % slices.length]!, 0xffffff00 + n * 3000);
            n++;
            const head = Buffer.from([0x24, 0, 0, 0]);
            head.writeUInt16BE(packet.length, 2);
            socket.write(Buffer.concat([head, packet]));
          }, 15);
        } else answer('200 OK');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: (server.address() as AddressInfo).port,
    cert: own.cert,
    requests,
    connections: () => connections,
    open: () => open.size,
    /** Drop everyone, as when the recorder restarts. */
    drop: () => open.forEach((s) => s.destroy()),
    close: () => {
      open.forEach((s) => s.destroy());
      return new Promise<void>((r) => server.close(() => r()));
    },
  };
}
