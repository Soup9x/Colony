import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { BoardCreate, BoardError, BoardPatch, publicOptions } from '../../hub/boards.js';
import type { AppDeps } from '../app.js';
import { HttpError } from '../errors.js';

const Id = z.object({ id: z.coerce.number().int().positive() });
const STATUS = { not_found: 404, invalid: 400, conflict: 409, last_board: 409 } as const;

function mapError(err: unknown): never {
  if (err instanceof BoardError) {
    throw new HttpError(STATUS[err.code], `board_${err.code}`, err.message, {
      ...(err.details !== undefined ? { details: err.details } : {}),
    });
  }
  throw err;
}

/**
 * Boards: everyone signed in reads them; admins change them. Content (items + layouts) is
 * saved whole with the revision it was based on, so concurrent edits can't overwrite each
 * other silently (409 board_conflict with the current revision).
 */
export const boardRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { hub, settings }) => {
  const boards = hub.boards;
  const admin = { config: { access: 'admin' as const } };
  const actor = (req: { auth?: { user: { id: string } } | null; ip: string }) => ({
    actorType: 'user' as const,
    actorId: req.auth!.user.id,
    ip: req.ip,
  });

  app.get('/boards', async () => ({ items: await boards.list() }));

  /** By id, by slug, or "default". */
  app.get(
    '/boards/:ref',
    { schema: { params: z.object({ ref: z.string().min(1).max(40) }) } },
    async (req) => {
      const ref = req.params.ref;
      const key =
        ref === 'default'
          ? ((await boards.defaultBoard())?.id ?? -1)
          : /^\d{1,9}$/.test(ref)
            ? Number(ref)
            : ref;
      // A board made before all-digit addresses were refused is still found by its address.
      const doc =
        (await boards.get(key)) ?? (typeof key === 'number' ? await boards.get(ref) : null);
      if (!doc) throw new HttpError(404, 'board_not_found', `There's no board "${ref}".`);
      return doc;
    },
  );

  /**
   * A public board for a kiosk / wall display, signed out (SPEC: Access). Only boards marked
   * public; anything else is "not found" so private slugs can't be probed. Comes with the
   * widget types it uses, since /widgets needs a sign-in.
   */
  app.get(
    '/kiosk/:slug',
    {
      config: { access: 'public' },
      schema: { params: z.object({ slug: z.string().min(1).max(40) }) },
    },
    async (req) => {
      const doc = await boards.get(req.params.slug);
      if (!doc?.public) {
        throw new HttpError(
          404,
          'board_not_found',
          `There's no public board "${req.params.slug}".`,
        );
      }
      const used = new Set(doc.items.flatMap((i) => (i.widget ? [i.widget] : [])));
      const s = await settings.get();
      const widgets = hub.contributions.widgets().filter((w) => used.has(w.key));
      const schemas = new Map(widgets.map((w) => [w.key, w.optionsSchema]));
      return {
        board: {
          ...doc,
          items: doc.items.map((i) =>
            i.widget && i.options
              ? { ...i, options: publicOptions(i.options, schemas.get(i.widget)) }
              : i,
          ),
        },
        // How widgets show times and units (GET /settings needs a sign-in).
        format: {
          timezone: s.timezone,
          timeFormat: s.timeFormat,
          dateFormat: s.dateFormat,
          temperatureUnit: s.temperatureUnit,
          dataUnit: s.dataUnit,
        },
        widgets,
      };
    },
  );

  app.post('/boards', { ...admin, schema: { body: BoardCreate } }, (req) =>
    boards.create(req.body, actor(req)).catch(mapError),
  );

  app.patch('/boards/:id', { ...admin, schema: { params: Id, body: BoardPatch } }, (req) =>
    boards.update(req.params.id, req.body, actor(req)).catch(mapError),
  );

  app.delete('/boards/:id', { ...admin, schema: { params: Id } }, async (req, reply) => {
    await boards.delete(req.params.id, actor(req)).catch(mapError);
    return reply.status(204).send();
  });

  app.put(
    '/boards/order',
    {
      ...admin,
      schema: { body: z.object({ ids: z.array(z.number().int().positive()).max(200) }) },
    },
    async (req) => ({ items: await boards.reorder(req.body.ids, actor(req)).catch(mapError) }),
  );

  app.put(
    '/boards/:id/content',
    {
      ...admin,
      bodyLimit: 4 * 1024 * 1024,
      schema: {
        params: Id,
        body: z.object({
          revision: z.number().int().positive(),
          items: z.array(z.unknown()).max(1000),
          customLayouts: z
            .array(z.enum(['md', 'sm']))
            .max(2)
            .optional(),
          summary: z.string().max(200).optional(),
        }),
      },
    },
    (req) => boards.saveContent(req.params.id, req.body, actor(req)).catch(mapError),
  );

  app.get('/boards/:id/revisions', { ...admin, schema: { params: Id } }, async (req) => ({
    items: await boards.revisions(req.params.id).catch(mapError),
  }));

  app.post(
    '/boards/:id/revisions/:revision/restore',
    {
      ...admin,
      schema: {
        params: z.object({
          id: z.coerce.number().int().positive(),
          revision: z.coerce.number().int().positive(),
        }),
      },
    },
    (req) => boards.restore(req.params.id, req.params.revision, actor(req)).catch(mapError),
  );

  app.post('/boards/:id/duplicate', { ...admin, schema: { params: Id } }, (req) =>
    boards.duplicate(req.params.id, actor(req)).catch(mapError),
  );

  app.post(
    '/boards/:id/copy-items',
    {
      ...admin,
      schema: {
        params: Id,
        body: z.object({
          to: z.number().int().positive(),
          itemIds: z.array(z.string().max(64)).min(1).max(500),
        }),
      },
    },
    (req) =>
      boards.copyItems(req.params.id, req.body.itemIds, req.body.to, actor(req)).catch(mapError),
  );
};
