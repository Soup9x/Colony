import { existsSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

/**
 * Serve the built web UI. Hashed assets are cached forever; index.html never is, so an
 * upgrade is picked up on the next load. Unknown non-API GETs fall back to index.html
 * (client-side routing).
 */
export async function serveWeb(app: FastifyInstance, webDir: string | undefined) {
  if (!webDir || !existsSync(join(webDir, 'index.html'))) {
    app.log.warn({ webDir }, 'web UI not found; serving the API only');
    return;
  }
  await app.register(fastifyStatic, {
    root: webDir,
    wildcard: false,
    index: false,
    setHeaders(res, path) {
      res.header(
        'cache-control',
        path.includes(`${join(webDir, 'assets')}`)
          ? 'public, max-age=31536000, immutable'
          : 'no-cache',
      );
      // The service worker must be able to control the whole origin.
      if (path.endsWith('/sw.js')) res.header('service-worker-allowed', '/');
      if (path.endsWith('.webmanifest')) res.header('content-type', 'application/manifest+json');
    },
  });
  app.setNotFoundHandler((req, reply) => {
    const isApi = req.url.startsWith('/api/') || req.url === '/api';
    if (req.method === 'GET' && !isApi && req.headers.accept?.includes('text/html')) {
      return reply.header('cache-control', 'no-cache').sendFile('index.html');
    }
    return reply.code(404).send({ error: 'not_found', message: 'Not found.' });
  });
}
