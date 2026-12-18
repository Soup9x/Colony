import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { AlertError, RuleInput } from '../../hub/alerts.js';
import { ChannelCreate, ChannelPatch, NotifyError, WindowInput } from '../../hub/notify.js';
import type { AppDeps } from '../app.js';
import { HttpError } from '../errors.js';

const Id = z.object({ id: z.coerce.number().int().positive() });
const STATUS = { not_found: 404, invalid: 400, limit: 409 } as const;

function mapError(err: unknown): never {
  if (err instanceof NotifyError)
    throw new HttpError(STATUS[err.code], `alerts_${err.code}`, err.message);
  if (err instanceof AlertError)
    throw new HttpError(STATUS[err.code], `alerts_${err.code}`, err.message);
  throw err;
}

/**
 * Notification channels, maintenance windows and alert rules (admin only). Channel secrets
 * (the Discord webhook URL, the SMTP password) are write-only: responses only say whether
 * each one is set.
 */
export const alertRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { hub }) => {
  const admin = { config: { access: 'admin' as const } };
  const actor = (req: { auth?: { user: { id: string } } | null }) => ({
    actorType: 'user' as const,
    actorId: req.auth!.user.id,
  });
  const notify = hub.notify;
  const alerts = hub.alerts;

  app.get('/notification-channels', admin, async () => ({ items: await notify.listChannels() }));
  app.post('/notification-channels', { ...admin, schema: { body: ChannelCreate } }, (req) =>
    notify.createChannel(req.body, actor(req)).catch(mapError),
  );
  app.patch(
    '/notification-channels/:id',
    { ...admin, schema: { params: Id, body: ChannelPatch } },
    (req) => notify.updateChannel(req.params.id, req.body, actor(req)).catch(mapError),
  );
  app.delete(
    '/notification-channels/:id',
    { ...admin, schema: { params: Id } },
    async (req, reply) => {
      await notify.deleteChannel(req.params.id, actor(req)).catch(mapError);
      return reply.code(204).send();
    },
  );
  app.post('/notification-channels/:id/test', { ...admin, schema: { params: Id } }, (req) =>
    notify.testChannel(req.params.id, actor(req)).catch(mapError),
  );

  app.get('/maintenance-windows', admin, async () => ({ items: await notify.listWindows() }));
  app.post('/maintenance-windows', { ...admin, schema: { body: WindowInput } }, (req) =>
    notify.createWindow(req.body, actor(req)).catch(mapError),
  );
  app.put(
    '/maintenance-windows/:id',
    { ...admin, schema: { params: Id, body: WindowInput } },
    (req) => notify.updateWindow(req.params.id, req.body, actor(req)).catch(mapError),
  );
  app.delete(
    '/maintenance-windows/:id',
    { ...admin, schema: { params: Id } },
    async (req, reply) => {
      await notify.deleteWindow(req.params.id, actor(req)).catch(mapError);
      return reply.code(204).send();
    },
  );

  app.get('/alert-rules', admin, async () => ({ items: await alerts.list() }));
  app.post('/alert-rules', { ...admin, schema: { body: RuleInput } }, (req) =>
    alerts.create(req.body, actor(req)).catch(mapError),
  );
  app.put('/alert-rules/:id', { ...admin, schema: { params: Id, body: RuleInput } }, (req) =>
    alerts.update(req.params.id, req.body, actor(req)).catch(mapError),
  );
  app.delete('/alert-rules/:id', { ...admin, schema: { params: Id } }, async (req, reply) => {
    await alerts.delete(req.params.id, actor(req)).catch(mapError);
    return reply.code(204).send();
  });
  /** Alerts that are pending or firing now. */
  app.get('/alerts', admin, async () => ({ items: await alerts.current() }));
  /** What a rule form can pick from: metric keys seen in the last day, event types. */
  app.get('/alert-rules/options', admin, async () => ({
    metricKeys: await hub.metrics.recentKeys(),
    eventTypes: hub.bus.declared(),
  }));
};
