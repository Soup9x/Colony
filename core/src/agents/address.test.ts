import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { checkAddress } from './address.js';

let server: Server | undefined;
afterEach(() => server?.close());

async function serve(answer: RequestListener): Promise<string> {
  server = createServer(answer);
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('checkAddress', () => {
  it('only needs /agent/: the rest may be behind a sign-in', async () => {
    const url = await serve((req, res) => {
      if (req.url === '/agent/install.sh') {
        res
          .writeHead(200, { 'content-type': 'text/x-shellscript; charset=utf-8' })
          .end('#!/bin/sh');
      } else {
        res.writeHead(302, { location: 'https://team.cloudflareaccess.example/' }).end();
      }
    });
    expect(await checkAddress(url)).toMatchObject({ responds: true, problem: null });
  });

  it.each([
    ['a redirect to a sign-in page', 302, { location: 'https://team.cloudflareaccess.example/' }],
    ['a page that is not Colony', 200, { 'content-type': 'text/html' }],
    ['a Cloudflare challenge', 403, { 'cf-mitigated': 'challenge' }],
  ])('says so when something else answers: %s', async (_name, status, headers) => {
    const url = await serve((_req, res) => res.writeHead(status, headers).end('x'));
    expect(await checkAddress(url)).toMatchObject({
      resolves: true,
      responds: false,
      problem: expect.stringContaining('let /agent/ through'),
    });
  });

  it('reports other errors with their status', async () => {
    const url = await serve((_req, res) => res.writeHead(502).end());
    expect((await checkAddress(url)).problem).toContain('HTTP 502');
  });
});
