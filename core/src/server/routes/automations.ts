import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { automatable } from '../../hub/actions.js';
import { AutomationError, AutomationInput } from '../../hub/automations.js';
import { NOISY_EVENTS } from '../../hub/events.js';
import type { AppDeps } from '../app.js';
import { HttpError } from '../errors.js';

const Id = z.object({ id: z.coerce.number().int().positive() });
const STATUS = { not_found: 404, invalid: 400, limit: 409, not_approved: 409 } as const;

function mapError(err: unknown): never {
  if (err instanceof AutomationError)
    throw new HttpError(STATUS[err.code], `automation_${err.code}`, err.message);
  throw err;
}

/** Events that are about Colony's own housekeeping, or that another trigger covers better. */
const NOT_OFFERED =
  /^(status|alert|check|board|appearance|integration|module|device|job|action)\.|^agent\.(sample|updated)$/;

/** Automations: "when this happens, do that" (ARCHITECTURE §5.11a). Admins only, no API keys. */
export const automationRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { hub }) => {
  const admin = { config: { access: 'admin' as const } };
  const actor = (req: { auth?: { user: { id: string } } | null }) => ({
    actorType: 'user' as const,
    actorId: req.auth!.user.id,
  });
  const { automations } = hub;

  app.get('/automations', admin, async () => ({ items: await automations.list() }));

  /** What the editor offers: events, where problems come from, and actions. */
  app.get('/automations/options', admin, async () => {
    const modules = hub.modules.list().filter((m) => m.state === 'enabled');
    const names = new Map(modules.map((m) => [`module:${m.id}`, m.manifest.name]));
    return {
      events: hub.bus
        .declared()
        .filter(
          (e) =>
            !NOISY_EVENTS.has(e.type) &&
            (e.source === 'core' ? !NOT_OFFERED.test(e.type) : names.has(e.source)),
        )
        .map((e) => ({ ...e, sourceName: names.get(e.source) ?? 'Colony' })),
      sources: [
        ...modules.filter((m) => m.run.capabilities?.attention).map((m) => m.manifest.name),
        'Agents',
        'Integrations',
        'Backups',
      ].sort((a, b) => a.localeCompare(b)),
      actions: hub.actions.list().filter(automatable),
    };
  });

  app.post('/automations', { ...admin, schema: { body: AutomationInput } }, (req) =>
    automations.create(req.body, actor(req)).catch(mapError),
  );
  app.put(
    '/automations/:id',
    { ...admin, schema: { params: Id, body: AutomationInput } },
    async (req, reply) => {
      await automations.update(req.params.id, req.body, actor(req)).catch(mapError);
      return reply.code(204).send();
    },
  );
  app.delete('/automations/:id', { ...admin, schema: { params: Id } }, async (req, reply) => {
    await automations.delete(req.params.id, actor(req)).catch(mapError);
    return reply.code(204).send();
  });
  app.get('/automations/:id/runs', { ...admin, schema: { params: Id } }, async (req) => ({
    items: await automations.runs(req.params.id).catch(mapError),
  }));
  /** Every step for real, whatever the trigger says. */
  app.post('/automations/:id/run', { ...admin, schema: { params: Id } }, (req) =>
    automations.runNow(req.params.id, req.auth!.user.username).catch(mapError),
  );
};
