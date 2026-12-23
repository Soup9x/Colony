import type { FastifyPluginAsyncZod, ZodTypeProvider } from '@fastify/type-provider-zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Json } from '@colony/sdk';
import { API_LIMITS, ApiKeyError, KeyCreate } from '../../auth/apiKeys.js';
import { ConfigError, IMPORT_MAX_BYTES } from '../../hub/configio.js';
import { INBOX_LIMITS, type InboxTarget } from '../../modules/inbox.js';
import type { AppDeps } from '../app.js';
import { HttpError, tooManyAttempts } from '../errors.js';

const STATUS = { not_found: 404, invalid: 400, limit: 409 } as const;
const KeyId = z.object({ id: z.string().regex(/^[0-9a-f]{12}$/) });

function mapError(err: unknown): never {
  if (err instanceof ApiKeyError)
    throw new HttpError(STATUS[err.code], `api_${err.code}`, err.message);
  throw err;
}

/**
 * API keys and incoming webhooks (ARCHITECTURE §5.12). Managing them needs a signed-in admin
 * (keys can't, see API_KEY_DENIED). Tokens are returned once, when made.
 */
export const apiRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { hub, limiters }) => {
  const admin = { config: { access: 'admin' as const } };
  const actor = (req: { auth?: { user: { id: string } } | null }) => ({
    actorType: 'user' as const,
    actorId: req.auth!.user.id,
  });
  const keys = hub.apiKeys;

  app.get('/api-keys', admin, async () => ({ items: await keys.list() }));
  app.post('/api-keys', { ...admin, schema: { body: KeyCreate } }, (req) =>
    keys.create(req.body, actor(req)).catch(mapError),
  );
  app.delete('/api-keys/:id', { ...admin, schema: { params: KeyId } }, async (req, reply) => {
    await keys.revoke(req.params.id, actor(req)).catch(mapError);
    return reply.status(204).send();
  });

  app.get('/webhooks', admin, async () => ({ items: await keys.listHooks() }));
  app.post(
    '/webhooks',
    { ...admin, schema: { body: z.object({ name: z.string().trim().min(1).max(100) }) } },
    (req) => keys.createHook(req.body.name, actor(req)).catch(mapError),
  );
  app.patch(
    '/webhooks/:id',
    {
      ...admin,
      schema: {
        params: KeyId,
        body: z
          .object({ name: z.string().trim().min(1).max(100), enabled: z.boolean() })
          .partial()
          .strict(),
      },
    },
    (req) => keys.updateHook(req.params.id, req.body, actor(req)).catch(mapError),
  );
  app.post('/webhooks/:id/rotate', { ...admin, schema: { params: KeyId } }, (req) =>
    keys.rotateHook(req.params.id, actor(req)).catch(mapError),
  );
  app.delete('/webhooks/:id', { ...admin, schema: { params: KeyId } }, async (req, reply) => {
    await keys.deleteHook(req.params.id, actor(req)).catch(mapError);
    return reply.status(204).send();
  });

  // ---- configuration as YAML (no secrets) --------------------------------------------------

  app.get('/export', admin, async (req, reply) => {
    const yaml = await hub.configIO.export(actor(req));
    const day = new Date().toISOString().slice(0, 10);
    return reply
      .header('content-type', 'application/yaml; charset=utf-8')
      .header('content-disposition', `attachment; filename="colony-config-${day}.yaml"`)
      .send(yaml);
  });

  await app.register(async (scope) => {
    const io = scope.withTypeProvider<ZodTypeProvider>();
    io.addContentTypeParser(
      ['application/yaml', 'application/x-yaml', 'text/yaml', 'text/plain'],
      { parseAs: 'string', bodyLimit: IMPORT_MAX_BYTES },
      (_req, body, done) => done(null, body),
    );
    /** Preview (apply=0, the default) or apply an import. The body is the YAML file. */
    io.post(
      '/import',
      {
        ...admin,
        bodyLimit: IMPORT_MAX_BYTES,
        schema: {
          querystring: z.object({ apply: z.enum(['0', '1']).default('0') }),
          body: z.string().min(1).max(IMPORT_MAX_BYTES),
        },
      },
      async (req) => {
        try {
          const steps = await hub.configIO.import(req.body, req.query.apply === '1', actor(req));
          return { applied: req.query.apply === '1', steps };
        } catch (err) {
          if (err instanceof ConfigError) throw new HttpError(400, 'config_invalid', err.message);
          throw err;
        }
      },
    );
  });

  // The API description, for people and tools. Public: it holds no data.
  app.get('/openapi.json', { config: { access: 'public' }, schema: { hide: true } }, async () =>
    app.swagger(),
  );

  // ---- incoming webhooks -------------------------------------------------------------------

  // Any body up to 64 KB: JSON is parsed, anything else is kept as text.
  await app.register(async (scope) => {
    const hooks = scope.withTypeProvider<ZodTypeProvider>();
    anyBody(hooks, API_LIMITS.hookBodyBytes);
    hooks.post(
      '/hooks/:id',
      {
        config: { access: 'token' },
        bodyLimit: API_LIMITS.hookBodyBytes,
        schema: { params: z.object({ id: z.string().max(64) }), hide: true },
      },
      async (req, reply) => {
        const wait = limiters.webhook.retryAfter(req.ip);
        if (wait > 0) throw tooManyAttempts(wait);
        // The token travels in a header, never the URL, so it stays out of logs and histories.
        const r = await hub.apiKeys.receive(req.params.id, tokenOf(req));
        if (!r.ok) {
          if (r.why === 'bad') {
            limiters.webhook.fail(req.ip);
            throw new HttpError(401, 'invalid_webhook', 'Unknown webhook or wrong token.');
          }
          if (r.why === 'off')
            throw new HttpError(409, 'webhook_disabled', 'This webhook is turned off.');
          throw new HttpError(429, 'webhook_busy', 'Too many calls to this webhook; slow down.', {
            retryAfter: 60,
          });
        }
        const body = req.body ?? null;
        hub.bus.publish({
          type: 'webhook.received',
          source: 'core',
          subject: `webhook:${req.params.id}`,
          payload: {
            hookId: req.params.id,
            name: r.name,
            contentType: (req.headers['content-type'] ?? '').slice(0, 100),
            body: typeof body === 'string' ? body : (body as never),
          },
        });
        return reply.status(202).send({ ok: true });
      },
    );
  });

  // ---- what other machines send to modules (sdk.inbox) ---------------------------------------

  await app.register(async (scope) => {
    const inbox = hub.modules.inbox;
    const targets = new WeakMap<FastifyRequest, InboxTarget>();
    anyBody(scope, INBOX_LIMITS.bodyBytes);
    const options = {
      config: { access: 'token' as const },
      bodyLimit: INBOX_LIMITS.bodyBytes,
      schema: { hide: true },
      // Before the body is read: a stranger's isn't.
      onRequest: async (req: FastifyRequest) => {
        const wait = limiters.webhook.retryAfter(req.ip);
        if (wait > 0) throw tooManyAttempts(wait);
        const r = await inbox.check((req.params as { id: string }).id, tokenOf(req));
        if ('to' in r) return void targets.set(req, r.to);
        if (r.why === 'busy')
          throw new HttpError(429, 'webhook_busy', 'Too many calls to this address; slow down.', {
            retryAfter: 60,
          });
        limiters.webhook.fail(req.ip);
        throw new HttpError(401, 'invalid_webhook', 'Unknown address or wrong token.');
      },
    };
    const receive = async (req: FastifyRequest, reply: FastifyReply) => {
      const to = targets.get(req)!;
      const r = await inbox.deliver(to, {
        path: ((req.params as { '*'?: string })['*'] ?? '').slice(0, 200),
        contentType: (req.headers['content-type'] ?? '').slice(0, 100),
        body: (req.body ?? null) as Json,
      });
      if ('answer' in r) {
        reply.header('x-content-type-options', 'nosniff');
        if (typeof r.answer === 'string')
          return reply.type('text/plain; charset=utf-8').send(r.answer);
        return reply.type('application/json; charset=utf-8').send(JSON.stringify(r.answer ?? {}));
      }
      if (r.why === 'unavailable')
        throw new HttpError(503, 'module_unavailable', "The module can't take this right now.", {
          retryAfter: 10,
        });
      req.log.warn({ module: to.moduleId, reason: r.error }, 'module failed on an inbox message');
      throw new HttpError(502, 'module_failed', "The module couldn't handle this.");
    };
    scope.post('/inbox/:id', options, receive);
    scope.post('/inbox/:id/*', options, receive);
  });
};

/** The token of a machine that calls: in a header only, so it stays out of logs. */
function tokenOf(req: FastifyRequest): string | undefined {
  const header = req.headers.authorization;
  return (
    (req.headers['x-colony-token'] as string | undefined) ??
    (header?.startsWith('Bearer ') ? header.slice(7).trim() : undefined)
  );
}

/** Take any body: JSON is parsed, anything else is kept as text. */
function anyBody(scope: FastifyInstance, bodyLimit: number) {
  scope.removeAllContentTypeParsers();
  scope.addContentTypeParser('*', { parseAs: 'string', bodyLimit }, (req, body, done) => {
    const type = req.headers['content-type'] ?? '';
    const text = body as string;
    if (/[/+]json\b/i.test(type) && text.trim()) {
      try {
        return done(null, JSON.parse(text));
      } catch {
        return done(new HttpError(400, 'invalid_json', 'The body is not valid JSON.'), undefined);
      }
    }
    done(null, text);
  });
}
