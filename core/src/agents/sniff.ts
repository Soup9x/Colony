import type { Server as HttpServer } from 'node:http';
import net from 'node:net';
import tls from 'node:tls';

/**
 * One port for browsers and agents (ARCHITECTURE §8.1, Q1). A small TCP front peeks at the
 * first byte of each connection: 0x16 starts a TLS ClientHello and goes through a TLS server
 * with Colony's own certificate; anything else is plain HTTP. Both end up in the same
 * Fastify HTTP server, so `/agent/*` (and the UI) work either way and the client address is
 * kept for rate limits.
 */
export function createSniffingServer(opts: {
  http: HttpServer;
  tls: { key: string; cert: string } | null;
  onTlsError?: (err: Error) => void;
}): net.Server {
  const tlsServer = opts.tls
    ? tls.createServer({ key: opts.tls.key, cert: opts.tls.cert, minVersion: 'TLSv1.2' }, (s) =>
        opts.http.emit('connection', s),
      )
    : null;
  tlsServer?.on('tlsClientError', (err) => opts.onTlsError?.(err));

  // Node starts an HTTP server's timeout checks (headersTimeout, requestTimeout) when it
  // starts listening. This one never listens (connections are handed to it), so without this
  // a client that sends half a request could hold its connection open forever.
  opts.http.emit('listening');

  return net.createServer({ pauseOnConnect: true }, (socket) => {
    // A client that connects and says nothing is dropped like the HTTP server would.
    socket.setTimeout(30_000, () => socket.destroy());
    socket.once('error', () => socket.destroy());
    socket.once('data', (first: Buffer) => {
      socket.setTimeout(0);
      socket.pause();
      socket.unshift(first);
      const target = first[0] === 0x16 && tlsServer ? tlsServer : opts.http;
      target.emit('connection', socket);
      process.nextTick(() => socket.resume());
    });
    socket.resume();
  });
}
