import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { PlaylistError, PlaylistInput } from '../../hub/playlists.js';
import type { AppDeps } from '../app.js';
import { HttpError } from '../errors.js';

const Id = z.object({ id: z.coerce.number().int().positive().max(2_147_483_647) });
const STATUS = { not_found: 404, invalid: 400 } as const;

function mapError(err: unknown): never {
  if (err instanceof PlaylistError) {
    throw new HttpError(STATUS[err.code], `playlist_${err.code}`, err.message);
  }
  throw err;
}

/** Playlists of boards: everyone signed in plays them, with the boards they may see; admins make them. */
export const playlistRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { hub }) => {
  const admin = { config: { access: 'admin' as const } };
  const actor = (req: FastifyRequest) => ({
    actorType: 'user' as const,
    actorId: req.auth!.user.id,
  });

  app.get('/playlists', async (req) => ({ items: await hub.playlists.listFor(req.auth!.user) }));

  app.post('/playlists', { ...admin, schema: { body: PlaylistInput } }, (req) =>
    hub.playlists.create(req.body, actor(req)).catch(mapError),
  );

  app.put('/playlists/:id', { ...admin, schema: { params: Id, body: PlaylistInput } }, (req) =>
    hub.playlists.update(req.params.id, req.body, actor(req)).catch(mapError),
  );

  app.delete('/playlists/:id', { ...admin, schema: { params: Id } }, async (req, reply) => {
    await hub.playlists.delete(req.params.id, actor(req)).catch(mapError);
    return reply.status(204).send();
  });
};
