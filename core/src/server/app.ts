import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import type pg from 'pg';
import { authPlugin } from '../auth/plugin.js';
import type { Limiters } from '../auth/rateLimit.js';
import type { Config } from '../config.js';
import type { Hub } from '../hub/hub.js';
import type { Db } from '../db/client.js';
import type { SecretBox } from '../secrets/secretBox.js';
import type { SettingsStore } from '../settings/settings.js';
import { CORE_VERSION } from '../version.js';
import { HttpError } from './errors.js';
import { activityRoutes } from './routes/activity.js';
import { authRoutes } from './routes/auth.js';
import { boardRoutes } from './routes/boards.js';
import { deviceRoutes } from './routes/devices.js';
import { healthRoutes } from './routes/health.js';
import { hubRoutes } from './routes/hub.js';
import { moduleRoutes } from './routes/modules.js';
import { settingsRoutes } from './routes/settings.js';
import { setupRoutes } from './routes/setup.js';
import { serveWeb } from './static.js';

export type AppState = {
  /** True once migrations finished and services started. */
  ready: boolean;
};

/** Everything routes need, passed explicitly (no globals) so tests can build their own. */
export type AppDeps = {
  config: Config;
  pool: pg.Pool;
  db: Db;
  state: AppState;
  masterKey: Buffer;
  secretBox: SecretBox;
  settings: SettingsStore;
  limiters: Limiters;
  hub: Hub;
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

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      if (err.extra.retryAfter) reply.header('retry-after', err.extra.retryAfter);
      return reply
        .code(err.statusCode)
        .send({ error: err.code, message: err.message, ...err.extra });
    }
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send({
        error: 'invalid_request',
        message: err.validation[0]?.message ?? 'Invalid request.',
        issues: err.validation.map((v) => ({ path: v.instancePath, message: v.message })),
      });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error({ err }, 'request failed');
    return reply.code(status).send({
      error: status >= 500 ? 'internal' : 'bad_request',
      message:
        status >= 500 ? 'Something went wrong. Check the Colony logs.' : (err as Error).message,
    });
  });

  await app.register(authPlugin, deps);
  await app.register(healthRoutes, deps);
  await app.register(authRoutes, { ...deps, prefix: '/api/v1/auth' });
  await app.register(setupRoutes, { ...deps, prefix: '/api/v1/setup' });
  await app.register(settingsRoutes, { ...deps, prefix: '/api/v1/settings' });
  await app.register(activityRoutes, { ...deps, prefix: '/api/v1/activity' });
  await app.register(deviceRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(boardRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(hubRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(moduleRoutes, { ...deps, prefix: '/api/v1' });
  await serveWeb(app, deps.config.webDir);
  return app;
}
