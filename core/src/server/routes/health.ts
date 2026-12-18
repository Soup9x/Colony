import type { FastifyPluginAsync } from 'fastify';
import type { AppDeps } from '../app.js';
import { CORE_VERSION } from '../../version.js';

/**
 * /healthz — liveness: the process is up and serving HTTP.
 * /readyz  — readiness: migrations done, services started and the database answers.
 *            Compose's health check (and the installer) wait on this one.
 */
export const healthRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  app.get('/healthz', { config: { access: 'public' } }, async () => ({
    status: 'ok',
    version: CORE_VERSION,
  }));

  app.get('/readyz', { config: { access: 'public' } }, async (_req, reply) => {
    if (!deps.state.ready) return reply.code(503).send({ status: 'starting' });
    try {
      await deps.pool.query('select 1');
      return { status: 'ready', version: CORE_VERSION, safeMode: deps.config.safeMode };
    } catch {
      return reply.code(503).send({ status: 'database-unavailable' });
    }
  });
};
