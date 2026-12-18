import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { searchActivity } from '../../activity/activity.js';
import type { AppDeps } from '../app.js';

const Query = z.object({
  q: z.string().max(200).optional(),
  actorType: z.enum(['user', 'system', 'module', 'agent', 'anonymous', 'cli']).optional(),
  actorId: z.string().max(200).optional(),
  subject: z.string().max(200).optional(),
  action: z.string().max(100).optional(),
  result: z.enum(['ok', 'error', 'denied']).optional(),
  since: z.coerce.date().optional(),
  until: z.coerce.date().optional(),
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

/** The audit trail (ARCHITECTURE §5.9): admins only, newest first, keyset-paginated. */
export const activityRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, deps) => {
  app.get('/', { config: { access: 'admin' }, schema: { querystring: Query } }, async (req) => {
    const { items, next } = await searchActivity(deps.db, req.query);
    return { items, next };
  });
};
