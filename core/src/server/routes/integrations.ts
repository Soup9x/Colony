import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { z } from 'zod';
import {
  IntegrationCreate,
  IntegrationDraft,
  IntegrationError,
  IntegrationPatch,
} from '../../hub/integrations.js';
import type { AppDeps } from '../app.js';
import { HttpError } from '../errors.js';

const Id = z.object({ id: z.coerce.number().int().positive() });
const STATUS = { not_found: 404, invalid: 400, unavailable: 409, secret_required: 400 } as const;

function mapError(err: unknown): never {
  if (err instanceof IntegrationError) {
    throw new HttpError(STATUS[err.code], `integration_${err.code}`, err.message, {
      ...(err.details !== undefined ? { details: err.details } : {}),
    });
  }
  throw err;
}

/**
 * Integrations (admin only): configured connections to services. Secret fields are
 * write-only: responses only say whether each one is set (`secrets: { apiKey: true }`).
 */
export const integrationRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { hub }) => {
  const svc = hub.integrations;
  const admin = { config: { access: 'admin' as const } };
  const actor = (req: { auth?: { user: { id: string } } | null }) => ({
    actorType: 'user' as const,
    actorId: req.auth!.user.id,
  });

  app.get('/integrations', admin, async () => ({ items: await svc.list() }));
  app.get('/integrations/:id', { ...admin, schema: { params: Id } }, (req) =>
    svc.get(req.params.id).catch(mapError),
  );
  app.post('/integrations', { ...admin, schema: { body: IntegrationCreate } }, (req) =>
    svc.create(req.body, actor(req)).catch(mapError),
  );
  app.patch(
    '/integrations/:id',
    { ...admin, schema: { params: Id, body: IntegrationPatch } },
    (req) => svc.update(req.params.id, req.body, actor(req)).catch(mapError),
  );
  app.delete('/integrations/:id', { ...admin, schema: { params: Id } }, async (req, reply) => {
    await svc.delete(req.params.id, actor(req)).catch(mapError);
    return reply.code(204).send();
  });
  /** Test the saved settings; the result becomes the integration's health. */
  app.post('/integrations/:id/test', { ...admin, schema: { params: Id } }, (req) =>
    svc.check(req.params.id, actor(req)).catch(mapError),
  );
  /** Test settings from the form before saving them. Nothing is stored. */
  app.post('/integrations/test', { ...admin, schema: { body: IntegrationDraft } }, (req) =>
    svc.testDraft(req.body).catch(mapError),
  );
};
