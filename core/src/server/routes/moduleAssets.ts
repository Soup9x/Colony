import type { FastifyPluginAsync } from 'fastify';
import type { AppDeps } from '../app.js';

const ID = /^[a-z][a-z0-9-]{1,39}$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/**
 * GET /modules/:id/:version/frontend.js: an installed module's browser code, for signed-in
 * users, and signed out for modules with a widget on a public board. The URL carries `?h=<sha256 prefix>` (see ContributionService), so it can be cached
 * for good: a dev rebuild of the same version gets a new URL.
 */
export const moduleAssetRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  app.get<{ Params: { id: string; version: string } }>(
    '/modules/:id/:version/frontend.js',
    { config: { access: 'public' } },
    async (req, reply) => {
      const { id, version } = req.params;
      // Signed out, only what a public (kiosk) board needs.
      if (req.auth?.state !== 'ok' && !(await deps.hub.boards.publicWidgetModules()).has(id)) {
        return reply.code(401).send({ error: 'unauthorized', message: 'Sign in first.' });
      }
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
