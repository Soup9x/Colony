import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { DeviceError, DeviceInput, DeviceLayoutInput } from '../../hub/devices.js';
import { MetricError } from '../../hub/metrics.js';
import type { AppDeps } from '../app.js';
import { HttpError } from '../errors.js';

const Id = z.object({ id: z.coerce.number().int().positive() });

function mapError(err: unknown): never {
  if (err instanceof DeviceError) {
    throw new HttpError(err.code === 'not_found' ? 404 : 400, `device_${err.code}`, err.message);
  }
  if (err instanceof MetricError) throw new HttpError(400, 'metric_invalid', err.message);
  throw err;
}

/** Device inventory: everyone signed in can read; admins change it. */
export const deviceRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { hub }) => {
  const actor = (req: { auth?: { user: { id: string } } | null; ip: string }) => ({
    actorType: 'user' as const,
    actorId: req.auth!.user.id,
    ip: req.ip,
  });

  app.get(
    '/devices',
    {
      config: { access: 'user' },
      schema: {
        querystring: z.object({
          tag: z.string().max(40).optional(),
          typeId: z.string().max(100).optional(),
          q: z.string().max(100).optional(),
          parentId: z.union([z.literal('none'), z.coerce.number().int().positive()]).optional(),
        }),
      },
    },
    async (req) => {
      const { parentId, ...rest } = req.query;
      const items = await hub.devices.list({
        ...rest,
        ...(parentId === undefined ? {} : { parentId: parentId === 'none' ? null : parentId }),
      });
      return { items };
    },
  );

  /** Rolled-up status of every device (its own reports, its agent's, its children's). */
  app.get('/devices/status', { config: { access: 'user' } }, async () => {
    const rows = await hub.devices.list();
    const map = await hub.status.getMany(rows.map((d) => `device:${d.id}`));
    return {
      items: rows.map((d) => {
        const s = map.get(`device:${d.id}`)!;
        return { id: d.id, state: s.state, reason: s.reason, changedAt: s.changedAt };
      }),
    };
  });

  app.get('/devices/:id', { config: { access: 'user' }, schema: { params: Id } }, async (req) => {
    const d = await hub.devices.get(req.params.id);
    if (!d) throw new HttpError(404, 'device_not_found', `Device ${req.params.id} doesn't exist.`);
    return d;
  });

  app.post('/devices', { config: { access: 'admin' }, schema: { body: DeviceInput } }, (req) =>
    hub.devices.create(req.body, actor(req)).catch(mapError),
  );

  app.patch(
    '/devices/:id',
    { config: { access: 'admin' }, schema: { params: Id, body: DeviceInput.partial() } },
    (req) => hub.devices.update(req.params.id, req.body, actor(req)).catch(mapError),
  );

  /** How the windows on the device's page are arranged; null goes back to the default. */
  app.put(
    '/devices/:id/layout',
    {
      config: { access: 'admin' },
      schema: { params: Id, body: z.object({ layout: DeviceLayoutInput.nullable() }) },
    },
    (req) => hub.devices.setLayout(req.params.id, req.body.layout).catch(mapError),
  );

  app.delete(
    '/devices/:id',
    { config: { access: 'admin' }, schema: { params: Id } },
    async (req, reply) => {
      await hub.devices.delete(req.params.id, actor(req)).catch(mapError);
      return reply.code(204).send();
    },
  );

  app.get('/device-types', { config: { access: 'user' } }, async () => ({
    items: hub.devices.types(),
  }));

  app.get(
    '/metrics',
    {
      config: { access: 'user' },
      schema: {
        querystring: z.object({
          key: z.string().max(100),
          deviceId: z.coerce.number().int().positive().optional(),
          from: z.string().max(40),
          to: z.string().max(40).optional(),
          resolution: z.enum(['raw', '5m', '1h']).optional(),
          agg: z.enum(['avg', 'min', 'max', 'last']).optional(),
          module: z.string().max(40).optional(),
        }),
      },
    },
    async (req) => ({ points: await hub.metrics.query(req.query).catch(mapError) }),
  );
};
