import Fastify, { LogController, type FastifyInstance } from 'fastify';
import type pg from 'pg';
import type { Config } from '../config.js';
import { CORE_VERSION } from '../version.js';
import { healthRoutes } from './routes/health.js';

export type AppState = {
  /** True once migrations finished and services started. */
  ready: boolean;
};

export type AppDeps = {
  config: Config;
  pool: pg.Pool;
  state: AppState;
};

/**
 * Health probes run every few seconds, so they are never logged. Other requests log at
 * debug; errors keep Fastify's default levels.
 */
class QuietLogController extends LogController {
  constructor() {
    super({ disableRequestLogging: (req) => req.url === '/healthz' || req.url === '/readyz' });
  }
  override incomingRequest(...args: Parameters<LogController['incomingRequest']>) {
    const [req] = args;
    if (!this.isLogDisabled(req)) req.log.debug({ req }, 'incoming request');
  }
  override requestCompleted(...args: Parameters<LogController['requestCompleted']>) {
    const [err, req, reply] = args;
    if (this.isLogDisabled(req)) return;
    if (err || reply.statusCode >= 500) return super.requestCompleted(...args);
    reply.log.debug({ res: reply, responseTime: reply.elapsedTime }, 'request completed');
  }
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: deps.config.logLevel,
      // Never log credentials, even by accident.
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
    },
    trustProxy: deps.config.trustProxy,
    logController: new QuietLogController(),
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-colony-version', CORE_VERSION);
  });

  await app.register(healthRoutes, deps);
  return app;
}
