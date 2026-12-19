import { crc32, deflateSync } from 'node:zlib';
import { RpcError } from '@colony/sdk/ipc';
import { guardedGet, type Resolver } from '../modules/http.js';

/**
 * "Use the site's icon": find a web app's icon from its address, for app tiles. Colony's
 * server fetches it (once, when an admin asks) and keeps a copy as an upload, so browsers
 * never load anything from the app and the tile keeps its icon when the app is down.
 *
 * Where it looks, best first: the page's `<link rel="apple-touch-icon">` (usually a 180 px
 * PNG), its `<link rel="icon">`s (largest first), then `/apple-touch-icon.png` and
 * `/favicon.ico`. It keeps the first one that is a PNG, JPEG, WebP or GIF, or an ICO (its
 * largest image, converted to PNG when it's a bitmap). SVG icons are skipped: uploads are
 * raster images only, and an SVG can carry scripts.
 *
 * Fetching uses the module network guard (never loopback or link-local, every redirect
 * checked) and verifies TLS certificates: what it reads ends up stored and shown. A site
 * with a self-signed certificate gets a clear error; pick a library icon or upload one.
 */

export const FAVICON_LIMITS = {
  pageBytes: 1024 * 1024,
  iconBytes: 1024 * 1024,
  timeoutMs: 8000,
  candidates: 6,
};

export class FaviconError extends Error {
  constructor(
    readonly code: 'invalid' | 'unreachable' | 'tls' | 'not_found' | 'sign_in',
    message: string,
  ) {
    super(message);
  }
}

export interface Image {
  ext: 'png' | 'jpg' | 'webp' | 'gif';
  bytes: Buffer;
}

const TLS_CODES =
  /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|ERR_TLS_CERT_ALTNAME_INVALID/;

/** The image type of `b`, by its first bytes (never by the server's content-type). */
export function sniffImage(b: Buffer): Image['ext'] | null {
  if (
    b.length >= 8 &&
    b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (
    b.length >= 12 &&
    b.toString('latin1', 0, 4) === 'RIFF' &&
    b.toString('latin1', 8, 12) === 'WEBP'
  )
    return 'webp';
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return 'gif';
  return null;
}

/**
 * The largest image in an ICO file, as a PNG: a PNG entry as it is, or a bitmap entry
 * (32-bit with alpha, 24-bit, or 1/4/8-bit with a palette, plus the transparency mask)
 * converted. Null when there's nothing it can read.
 */
export function pngFromIco(b: Buffer): Buffer | null {
  if (b.length < 6 || b.readUInt16LE(0) !== 0 || b.readUInt16LE(2) !== 1) return null;
  const count = Math.min(b.readUInt16LE(4), 64);
  const entries: { size: number; bpp: number; data: Buffer }[] = [];
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 16;
    if (at + 16 > b.length) break;
    const len = b.readUInt32LE(at + 8);
    const off = b.readUInt32LE(at + 12);
    if (len < 8 || off + len > b.length) continue;
    entries.push({
      size: b[at] || 256,
      bpp: b.readUInt16LE(at + 6),
      data: b.subarray(off, off + len),
    });
  }
  entries.sort((x, y) => y.size - x.size || y.bpp - x.bpp);
  for (const e of entries) {
    if (sniffImage(e.data) === 'png') return Buffer.from(e.data);
    const png = bmpToPng(e.data);
    if (png) return png;
  }
  return null;
}

/** An ICO bitmap entry (BITMAPINFOHEADER, XOR image + AND mask, bottom-up) as a PNG. */
function bmpToPng(d: Buffer): Buffer | null {
  if (d.length < 40 || d.readUInt32LE(0) < 40) return null;
  const head = d.readUInt32LE(0);
  const w = d.readInt32LE(4);
  const h = d.readInt32LE(8) / 2; // the height counts the mask too
  const bpp = d.readUInt16LE(14);
  const compression = d.readUInt32LE(16);
  if (w < 1 || w > 256 || !Number.isInteger(h) || h < 1 || h > 256) return null;
  if (![1, 4, 8, 24, 32].includes(bpp) || !(compression === 0 || (compression === 3 && bpp === 32)))
    return null;
  const colors = bpp <= 8 ? d.readUInt32LE(32) || 1 << bpp : 0;
  const palette = head + (compression === 3 ? 12 : 0);
  const pixels = palette + colors * 4;
  const stride = Math.ceil((w * bpp) / 32) * 4;
  const maskStride = Math.ceil(w / 32) * 4;
  const mask = pixels + stride * h;
  if (mask > d.length) return null;
  const hasMask = mask + maskStride * h <= d.length;

  const rgba = Buffer.alloc(w * h * 4);
  let anyAlpha = false;
  for (let y = 0; y < h; y++) {
    const row = pixels + (h - 1 - y) * stride;
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      let bgr: number;
      let a = 255;
      if (bpp === 32) {
        bgr = row + x * 4;
        a = d[bgr + 3]!;
        if (a) anyAlpha = true;
      } else if (bpp === 24) {
        bgr = row + x * 3;
      } else {
        const bit = x * bpp;
        const idx = (d[row + (bit >> 3)]! >> (8 - bpp - (bit & 7))) & ((1 << bpp) - 1);
        if (idx >= colors) return null;
        bgr = palette + idx * 4;
      }
      rgba[o] = d[bgr + 2]!;
      rgba[o + 1] = d[bgr + 1]!;
      rgba[o + 2] = d[bgr]!;
      rgba[o + 3] = a;
    }
  }
  // Without real alpha, the AND mask says which pixels are transparent.
  if (!(bpp === 32 && anyAlpha) && hasMask) {
    for (let y = 0; y < h; y++) {
      const row = mask + (h - 1 - y) * maskStride;
      for (let x = 0; x < w; x++) {
        const t = (d[row + (x >> 3)]! >> (7 - (x & 7))) & 1;
        rgba[(y * w + x) * 4 + 3] = t ? 0 : 255;
      }
    }
  }
  return encodePng(w, h, rgba);
}

/** A minimal RGBA PNG (filter 0 on every row, zlib from Node). */
export function encodePng(w: number, h: number, rgba: Buffer): Buffer {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** An image as stored: itself, or an ICO's largest image as a PNG. Null when neither. */
export function usableImage(b: Buffer): Image | null {
  const ext = sniffImage(b);
  if (ext) return { ext, bytes: b };
  const png = pngFromIco(b);
  return png ? { ext: 'png', bytes: png } : null;
}

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '').trim() : null;
};

/** Icon links in a page, best first, as absolute URLs. */
export function iconLinks(html: string, base: string): string[] {
  const head = html.slice(0, 256 * 1024);
  const baseHref = /<base\s[^>]*>/i.exec(head)?.[0];
  const root = baseHref ? (attr(baseHref, 'href') ?? base) : base;
  const found: { href: string; rank: number; size: number }[] = [];
  for (const m of head.matchAll(/<link\s[^>]*>/gi)) {
    const tag = m[0];
    const rel = (attr(tag, 'rel') ?? '').toLowerCase().split(/\s+/);
    const href = attr(tag, 'href');
    if (!href || href.startsWith('data:')) continue;
    const type = (attr(tag, 'type') ?? '').toLowerCase();
    if (type.includes('svg') || /\.svg(\?|#|$)/i.test(href)) continue;
    const rank = rel.some((r) => r.startsWith('apple-touch-icon'))
      ? 0
      : rel.includes('icon')
        ? 1
        : -1;
    if (rank < 0) continue;
    const sizes = (attr(tag, 'sizes') ?? '').toLowerCase();
    const size = Math.max(0, ...[...sizes.matchAll(/(\d+)x\d+/g)].map((s) => Number(s[1])));
    try {
      found.push({ href: new URL(href, new URL(root, base)).toString(), rank, size });
    } catch {
      // not a URL: skip it
    }
  }
  found.sort((a, b) => a.rank - b.rank || b.size - a.size);
  return [...new Set(found.map((f) => f.href))];
}

function reason(err: unknown): FaviconError {
  const msg = err instanceof Error ? err.message : String(err);
  if (TLS_CODES.test(msg))
    return new FaviconError(
      'tls',
      "The site's certificate isn't trusted (self-signed?), so Colony didn't fetch its icon. Pick one from the library or upload it instead.",
    );
  if (err instanceof RpcError && err.code === 'ERR_PERMISSION')
    return new FaviconError(
      'invalid',
      'Colony does not fetch from loopback or link-local addresses.',
    );
  return new FaviconError('unreachable', `Couldn't reach the site: ${msg}`.slice(0, 300));
}

/** Find and download the site's icon. */
export async function findFavicon(site: string, resolver?: Resolver): Promise<Image> {
  let start: URL;
  try {
    start = new URL(site.trim());
  } catch {
    throw new FaviconError('invalid', 'Enter the full address, like https://app.example.com.');
  }
  if (start.protocol !== 'http:' && start.protocol !== 'https:')
    throw new FaviconError('invalid', 'Only http and https addresses work.');

  const opts = { timeoutMs: FAVICON_LIMITS.timeoutMs };
  let page: Awaited<ReturnType<typeof guardedGet>>;
  try {
    page = await guardedGet(
      start.toString(),
      { ...opts, maxBytes: FAVICON_LIMITS.pageBytes, accept: 'text/html,*/*;q=0.5' },
      resolver,
    );
  } catch (err) {
    throw reason(err);
  }
  const html = /html/i.test(page.headers['content-type'] ?? '') ? page.body.toString('utf8') : '';
  // An address that is itself an image (someone pasted the icon's URL) works too.
  const direct = usableImage(page.body);
  if (direct && page.ok) return direct;

  const final = new URL(page.url);
  // Sent off to another site (Cloudflare Access, an SSO page): its icon isn't the app's.
  if (siteOf(final.hostname) !== siteOf(start.hostname)) {
    throw new FaviconError(
      'sign_in',
      `${start.hostname} sends Colony to a sign-in page (${final.hostname}), so Colony can't see its icon. Pick one from the library or upload it instead.`,
    );
  }
  const candidates = [
    ...iconLinks(html, page.url),
    new URL('/apple-touch-icon.png', final).toString(),
    new URL('/favicon.ico', final).toString(),
  ];
  for (const url of [...new Set(candidates)].slice(0, FAVICON_LIMITS.candidates)) {
    try {
      const r = await guardedGet(
        url,
        { ...opts, maxBytes: FAVICON_LIMITS.iconBytes, accept: 'image/*' },
        resolver,
      );
      const img = r.ok ? usableImage(r.body) : null;
      if (img) return img;
    } catch {
      // try the next one
    }
  }
  throw new FaviconError(
    'not_found',
    "Colony couldn't find an icon it can use on that site (SVG icons aren't supported). Pick one from the library or upload it instead.",
  );
}

/**
 * The site a host belongs to, roughly (its last two labels, or three under a two-letter
 * second-level such as co.uk): enough to tell app.example.com from login.other.com.
 */
export function siteOf(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (/^[\d.]+$/.test(h) || h.includes(':')) return h;
  const labels = h.split('.');
  const n = labels.length >= 3 && /^(co|com|net|org|gov|ac|edu)$/.test(labels.at(-2)!) ? 3 : 2;
  return labels.slice(-n).join('.');
}
