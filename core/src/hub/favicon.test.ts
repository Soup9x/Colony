import { once } from 'node:events';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inflateSync } from 'node:zlib';
import { createSelfSigned } from '../agents/cert.js';
import { findFavicon, iconLinks, pngFromIco, siteOf, sniffImage, usableImage } from './favicon.js';

/** A real 1×1 PNG, and one a different size so the ICO test can tell them apart. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const PNG2 = Buffer.concat([PNG, Buffer.from('tail')]);

function ico(entries: { w: number; data: Buffer }[]): Buffer {
  const head = Buffer.alloc(6 + entries.length * 16);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(entries.length, 4);
  let off = head.length;
  entries.forEach((e, i) => {
    const at = 6 + i * 16;
    head[at] = e.w >= 256 ? 0 : e.w;
    head[at + 1] = head[at]!;
    head.writeUInt32LE(e.data.length, at + 8);
    head.writeUInt32LE(off, at + 12);
    off += e.data.length;
  });
  return Buffer.concat([head, ...entries.map((e) => e.data)]);
}

describe('favicon parsing', () => {
  it('recognises images by their bytes', () => {
    expect(sniffImage(PNG)).toBe('png');
    expect(sniffImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImage(Buffer.from('GIF89a......'))).toBe('gif');
  });

  it('takes the largest PNG out of an ICO and skips bitmap entries', () => {
    const bmp = Buffer.alloc(40, 1);
    const file = ico([
      { w: 16, data: PNG },
      { w: 48, data: bmp },
      { w: 32, data: PNG2 },
    ]);
    expect(pngFromIco(file)).toEqual(PNG2);
    expect(pngFromIco(ico([{ w: 16, data: bmp }]))).toBeNull();
    expect(usableImage(file)).toEqual({ ext: 'png', bytes: PNG2 });
  });

  it('converts bitmap ICO entries to PNG: 32-bit alpha, and 8-bit palette with its mask', () => {
    /** BITMAPINFOHEADER for a w×h icon (the height counts the mask too). */
    const header = (w: number, h: number, bpp: number, colors = 0) => {
      const b = Buffer.alloc(40);
      b.writeUInt32LE(40, 0);
      b.writeInt32LE(w, 4);
      b.writeInt32LE(h * 2, 8);
      b.writeUInt16LE(1, 12);
      b.writeUInt16LE(bpp, 14);
      b.writeUInt32LE(colors, 32);
      return b;
    };
    /** RGBA rows of a PNG made by encodePng (filter 0, one IDAT). */
    const pixels = (png: Buffer) => {
      const w = png.readUInt32BE(16);
      const len = png.readUInt32BE(33);
      const raw = inflateSync(png.subarray(41, 41 + len));
      return [...Array(png.readUInt32BE(20)).keys()].map((y) => [
        ...raw.subarray(y * (w * 4 + 1) + 1, (y + 1) * (w * 4 + 1)),
      ]);
    };
    // 2×2, 32-bit: bottom row first in the file. Top row red (opaque) + clear, bottom blue.
    const bgra = Buffer.from([
      0xff,
      0,
      0,
      0xff,
      /**/ 0xff,
      0,
      0,
      0xff, // bottom: blue, blue
      0,
      0,
      0xff,
      0xff,
      /**/ 0,
      0,
      0,
      0, // top: red, transparent
    ]);
    const mask32 = Buffer.alloc(8); // 2 rows × 4 bytes, ignored: the image has alpha
    const ico32 = ico([{ w: 2, data: Buffer.concat([header(2, 2, 32), bgra, mask32]) }]);
    expect(pixels(pngFromIco(ico32)!)).toEqual([
      [255, 0, 0, 255, 0, 0, 0, 0],
      [0, 0, 255, 255, 0, 0, 255, 255],
    ]);

    // 2×1, 8-bit: palette [green, white]; pixels [0, 1]; the mask makes the second clear.
    const palette = Buffer.from([0, 0xff, 0, 0, /**/ 0xff, 0xff, 0xff, 0]);
    const row = Buffer.from([0, 1, 0, 0]); // padded to 4 bytes
    const mask = Buffer.from([0b0100_0000, 0, 0, 0]);
    const ico8 = ico([{ w: 2, data: Buffer.concat([header(2, 1, 8, 2), palette, row, mask]) }]);
    expect(pixels(pngFromIco(ico8)!)).toEqual([[0, 255, 0, 255, 255, 255, 255, 0]]);
    expect(usableImage(ico8)?.ext).toBe('png');
  });

  it('tells sites apart by their domain', () => {
    expect(siteOf('radarr.example.com')).toBe('example.com');
    expect(siteOf('example.cloudflareaccess.com')).toBe('cloudflareaccess.com');
    expect(siteOf('app.home.example.co.uk')).toBe('example.co.uk');
    expect(siteOf('192.168.1.5')).toBe('192.168.1.5');
    expect(siteOf('nas')).toBe('nas');
  });

  it('lists icon links best first and skips SVG and data URLs', () => {
    const html = `<html><head>
      <link rel="icon" type="image/svg+xml" href="/logo.svg">
      <link rel="icon" href="data:image/png;base64,AAAA">
      <link rel="shortcut icon" href="/favicon-16.png" sizes="16x16">
      <link rel=icon href='img/fav-64.png' sizes="64x64">
      <link rel="apple-touch-icon" href="https://cdn.example.org/touch.png">
      <link rel="stylesheet" href="/a.css">
    </head></html>`;
    expect(iconLinks(html, 'http://app.example/sub/page')).toEqual([
      'https://cdn.example.org/touch.png',
      'http://app.example/sub/img/fav-64.png',
      'http://app.example/favicon-16.png',
    ]);
  });
});

/** The guard refuses loopback, so the test servers listen on this machine's LAN address. */
const lan = Object.values(networkInterfaces())
  .flat()
  .find((a) => a && a.family === 'IPv4' && !a.internal)?.address;

describe.skipIf(!lan)('findFavicon against real servers', () => {
  const routes = new Map<
    string,
    { type: string; body: Buffer | string; status?: number; location?: string }
  >();
  const server = http.createServer((req, res) => {
    const r = routes.get(req.url ?? '');
    if (!r) return res.writeHead(404).end();
    res
      .writeHead(r.status ?? 200, {
        'content-type': r.type,
        ...(r.location ? { location: r.location } : {}),
      })
      .end(r.body);
  });
  const tls = https.createServer(createSelfSigned(), (_req, res) => res.end('<html></html>'));
  let base = '';
  let tlsBase = '';

  beforeAll(async () => {
    server.listen(0, lan);
    tls.listen(0, lan);
    await Promise.all([once(server, 'listening'), once(tls, 'listening')]);
    base = `http://${lan}:${(server.address() as AddressInfo).port}`;
    tlsBase = `https://${lan}:${(tls.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.close();
    tls.close();
  });

  it("uses the page's icon link, following a redirect", async () => {
    routes.clear();
    routes.set('/', { type: 'text/html', status: 302, body: '', location: '/home/' });
    routes.set('/home/', { type: 'text/html', body: '<link rel="icon" href="../static/i.png">' });
    routes.set('/static/i.png', { type: 'image/png', body: PNG });
    await expect(findFavicon(`${base}/`)).resolves.toEqual({ ext: 'png', bytes: PNG });
  });

  it('falls back to /favicon.ico, and takes the PNG out of it', async () => {
    routes.clear();
    routes.set('/app', { type: 'text/html', body: '<title>no icons here</title>' });
    routes.set('/favicon.ico', { type: 'image/x-icon', body: ico([{ w: 32, data: PNG }]) });
    await expect(findFavicon(`${base}/app`)).resolves.toEqual({ ext: 'png', bytes: PNG });
  });

  it('accepts the address of an image itself', async () => {
    routes.clear();
    routes.set('/logo.png', { type: 'image/png', body: PNG });
    await expect(findFavicon(`${base}/logo.png`)).resolves.toEqual({ ext: 'png', bytes: PNG });
  });

  it('says so when there is nothing usable', async () => {
    routes.clear();
    routes.set('/', { type: 'text/html', body: '<link rel="icon" href="/x.svg">' });
    routes.set('/x.svg', { type: 'image/svg+xml', body: '<svg/>' });
    await expect(findFavicon(`${base}/`)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('stops at a sign-in page on another site instead of taking its icon', async () => {
    // app.example.test and login.sso.test both live on the test server.
    const resolver = (
      _h: string,
      cb: (e: null, a: { address: string; family: number }[]) => void,
    ) => cb(null, [{ address: lan!, family: 4 }]);
    const port = (server.address() as AddressInfo).port;
    routes.clear();
    routes.set('/', {
      type: 'text/html',
      status: 302,
      body: '',
      location: `http://login.sso.test:${port}/login`,
    });
    routes.set('/login', { type: 'text/html', body: '<link rel="icon" href="/sso.png">' });
    routes.set('/sso.png', { type: 'image/png', body: PNG });
    await expect(findFavicon(`http://app.example.test:${port}/`, resolver)).rejects.toMatchObject({
      code: 'sign_in',
      message: expect.stringContaining('login.sso.test'),
    });
    // A sign-in page on the same site is the app's own: its icon is fine.
    routes.set('/', { type: 'text/html', status: 307, body: '', location: '/login' });
    await expect(findFavicon(`http://app.example.test:${port}/`, resolver)).resolves.toEqual({
      ext: 'png',
      bytes: PNG,
    });
  });

  it("doesn't trust a self-signed certificate", async () => {
    await expect(findFavicon(`${tlsBase}/`)).rejects.toMatchObject({ code: 'tls' });
  });

  it('refuses loopback and bad addresses', async () => {
    await expect(findFavicon('http://127.0.0.1:1/')).rejects.toMatchObject({ code: 'invalid' });
    await expect(findFavicon('http://[::ffff:7f00:1]:1/')).rejects.toMatchObject({
      code: 'invalid',
    });
    await expect(findFavicon('ftp://example.org/')).rejects.toMatchObject({ code: 'invalid' });
    await expect(findFavicon('not a url')).rejects.toMatchObject({ code: 'invalid' });
  });
});
