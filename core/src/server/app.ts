import {
  hasZodFastifySchemaValidationErrors,
  serializerCompiler,
  jsonSchemaTransform,
  validatorCompiler,
} from '@fastify/type-provider-zod';
import fastifySwagger from '@fastify/swagger';
import Fastify, { LogController, type FastifyInstance } from 'fastify';
import type pg from 'pg';
import { authPlugin, type Access } from '../auth/plugin.js';
import type { Limiters } from '../auth/rateLimit.js';
import type { Config } from '../config.js';
import type { Hub } from '../hub/hub.js';
import type { Db } from '../db/client.js';
import type { SecretBox } from '../secrets/secretBox.js';
import type { SettingsStore } from '../settings/settings.js';
import { CORE_VERSION } from '../version.js';
import { HttpError, forbidden, unauthorized } from './errors.js';
import { activityRoutes } from './routes/activity.js';
import { authRoutes } from './routes/auth.js';
import { boardRoutes } from './routes/boards.js';
import { playlistRoutes } from './routes/playlists.js';
import { deviceRoutes } from './routes/devices.js';
import { healthRoutes } from './routes/health.js';
import fastifyWebsocket from '@fastify/websocket';
import { LIVE_LIMITS } from '../live/hub.js';
import { hubRoutes } from './routes/hub.js';
import { appearanceRoutes, uploadRoutes } from './routes/appearance.js';
import { iconApiRoutes, iconFileRoutes } from './routes/icons.js';
import { integrationRoutes } from './routes/integrations.js';
import { userRoutes } from './routes/users.js';
import { videoRoutes } from './routes/video.js';
import { liveRoutes } from './routes/live.js';
import { screenRoutes } from './routes/screens.js';
import { agentApiRoutes, agentEndpointRoutes } from './routes/agents.js';
import { alertRoutes } from './routes/alerts.js';
import { automationRoutes } from './routes/automations.js';
import { systemRoutes } from './routes/system.js';
import { apiRoutes } from './routes/api.js';
import { updateRoutes } from './routes/updates.js';
import { AGENT_MAX_MESSAGE } from '../agents/service.js';
import type { AgentCert } from '../agents/cert.js';
import { moduleAssetRoutes } from './routes/moduleAssets.js';
import { moduleRoutes } from './routes/modules.js';
import { settingsRoutes } from './routes/settings.js';
import { sessionRoutes } from './routes/sessions.js';
import { signInMethodRoutes } from './routes/signInMethods.js';
import { setupRoutes } from './routes/setup.js';
import { serveWeb } from './static.js';
import { proxyTrust } from './trustProxy.js';

export interface RouteInfo {
  method: string;
  url: string;
  access: Access;
}

declare module 'fastify' {
  interface FastifyInstance {
    colonyRoutes: RouteInfo[];
  }
}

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
  /** Which peers' X-Forwarded-* headers count (trustProxy.ts). `buildApp` sets it. */
  trustProxy: (address: string, hop: number) => boolean;
  /** Colony's self-signed certificate for agents (null when TLS isn't served). */
  agentCert?: AgentCert | null;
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

/**
 * The page's Content-Security-Policy. Module frontend code runs in the page (ARCHITECTURE
 * §6.9), so scripts only come from our own origin: no inline scripts, no eval, and data only
 * goes back to us (connect-src 'self' covers the same-origin WebSocket). Styles may be inline
 * because custom elements render <style> in their shadow roots. Images may come from anywhere
 * (app icons, LAN service favicons).
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: http: https:",
  "font-src 'self' data:",
  // Live video is put together in the page (Media Source), from our own socket.
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  // App tiles and the iframe widget embed your services. Framed pages are other origins,
  // so they can't reach Colony; images already load from anywhere.
  "frame-src 'self' http: https:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

export async function buildApp(given: Omit<AppDeps, 'trustProxy'>): Promise<FastifyInstance> {
  const deps: AppDeps = {
    ...given,
    trustProxy: proxyTrust(given.config.trustProxy, () => given.settings.trustedProxies),
  };
  const app = Fastify({
    logger: {
      level: deps.config.logLevel,
      // Never log credentials, even by accident.
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.headers["cf-access-jwt-assertion"]',
        'res.headers["set-cookie"]',
      ],
    },
    trustProxy: deps.trustProxy,
    logController: new QuietLogController(),
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-colony-version', CORE_VERSION);
    const type = reply.getHeader('content-type');
    if (typeof type === 'string' && type.startsWith('text/html')) {
      reply.header('content-security-policy', CSP);
      reply.header('x-content-type-options', 'nosniff');
      reply.header('referrer-policy', 'same-origin');
    }
  });

  // The port opens before the database is migrated (so /healthz answers during a long
  // start). Until Colony is ready, the API and the agent gateway say so instead of running
  // against a database or services that aren't there yet: a board asked for its widgets too
  // early used to be told their modules were gone.
  app.addHook('onRequest', async (req) => {
    if (deps.state.ready) return;
    const pattern = req.routeOptions.url ?? '';
    if (pattern.startsWith('/api/') || pattern.startsWith('/agent/')) {
      throw new HttpError(503, 'starting', 'Colony is starting. Try again in a moment.', {
        retryAfter: 2,
      });
    }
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

  await app.register(fastifyWebsocket, {
    // Agents send up to 1 MiB (container lists); the live hub enforces its own smaller limit.
    options: {
      maxPayload: Math.max(AGENT_MAX_MESSAGE, LIVE_LIMITS.maxMessageBytes),
      perMessageDeflate: false,
    },
  });
  // Every route and who may call it, for tests that check the whole API (e.g. that a viewer
  // can't change anything).
  const routeTable: RouteInfo[] = [];
  app.decorate('colonyRoutes', routeTable);
  app.addHook('onRoute', (r) => {
    for (const method of [r.method].flat()) {
      routeTable.push({
        method,
        url: r.url,
        access: r.config?.access ?? (r.url.startsWith('/api/') ? 'user' : 'public'),
      });
    }
  });
  // The OpenAPI document of /api/v1 (served at /api/v1/openapi.json), from the routes' zod
  // schemas. Registered before the routes so it sees them all.
  await app.register(fastifySwagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'Colony API',
        version: '1',
        description:
          "Colony's REST API, the same one the web UI uses. Authenticate with an API key " +
          '(Authorization: Bearer colony_…) or a session cookie. See docs/API.md.',
      },
      components: {
        securitySchemes: {
          apiKey: { type: 'http', scheme: 'bearer', description: 'colony_<id>_<secret>' },
        },
      },
      security: [{ apiKey: [] }],
    },
    transform: (input) => {
      if (!input.url.startsWith('/api/v1/')) return { schema: { hide: true }, url: input.url };
      return jsonSchemaTransform(input);
    },
  });
  await app.register(authPlugin, deps);
  // The auth plugin decides access in preValidation, and Fastify reads the body before that.
  // So a caller with no way in is refused here, before a body is read: signed out, anyone
  // could otherwise make Colony buffer a 20 MB module zip or a 10 MB upload per request. Runs
  // after the plugin's own onRequest hook (which finds the session or API key); everything
  // else stays the plugin's call.
  app.addHook('onRequest', async (req) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    const pattern = req.routeOptions.url ?? req.url;
    const access =
      req.routeOptions.config?.access ?? (pattern.startsWith('/api/') ? 'user' : 'public');
    if (access === 'public' || access === 'agent' || access === 'token') return;
    if (!req.auth) throw unauthorized();
    if (access === 'admin' && req.auth.state === 'ok' && req.auth.user.role !== 'admin') {
      throw forbidden();
    }
  });
  await app.register(healthRoutes, deps);
  await app.register(authRoutes, { ...deps, prefix: '/api/v1/auth' });
  await app.register(sessionRoutes, { ...deps, prefix: '/api/v1/auth' });
  await app.register(signInMethodRoutes, { ...deps, prefix: '/api/v1/auth' });
  await app.register(setupRoutes, { ...deps, prefix: '/api/v1/setup' });
  await app.register(settingsRoutes, { ...deps, prefix: '/api/v1/settings' });
  await app.register(activityRoutes, { ...deps, prefix: '/api/v1/activity' });
  await app.register(deviceRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(boardRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(playlistRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(hubRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(moduleRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(integrationRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(liveRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(screenRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(videoRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(userRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(appearanceRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(uploadRoutes, deps);
  await app.register(iconApiRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(iconFileRoutes, deps);
  await app.register(moduleAssetRoutes, deps);
  await app.register(agentApiRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(updateRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(alertRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(automationRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(systemRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(apiRoutes, { ...deps, prefix: '/api/v1' });
  await app.register(agentEndpointRoutes, deps);
  await serveWeb(app, deps.config.webDir);
  return app;
}
