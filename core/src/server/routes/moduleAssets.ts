import type { FastifyPluginAsync } from 'fastify';
import type { AppDeps } from '../app.js';

const ID = /^[a-z][a-z0-9-]{1,39}$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * GET /modules/:id/:version/frontend.js: an installed module's browser code, for signed-in
 * users. The URL carries `?h=<sha256 prefix>` (see ContributionService), so it can be cached
 * for good: a dev rebuild of the same version gets a new URL.
 */
export const moduleAssetRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  app.get<{ Params: { id: string; version: string } }>(
    '/modules/:id/:version/frontend.js',
    { config: { access: 'user' } },
    async (req, reply) => {
      const { id, version } = req.params;
      const body =
        ID.test(id) && VERSION.test(version)
          ? await deps.hub.modules.frontendScript(id, version)
          : null;
      if (!body) return reply.code(404).send({ error: 'not_found', message: 'Not found.' });
      return reply
        .header('content-type', 'text/javascript; charset=utf-8')
        .header('cache-control', 'private, max-age=31536000, immutable')
        .header('x-content-type-options', 'nosniff')
        .send(body);
    },
  );
};
