import type { FastifyPluginAsync } from 'fastify';
import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { IconError } from '../../icons/icons.js';
import type { AppDeps } from '../app.js';
import { HttpError } from '../errors.js';

/** Icon search for the picker (signed in). */
export const iconApiRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { hub }) => {
  app.get('/icons/sets', () => ({ items: hub.icons.sets() }));
  app.get(
    '/icons',
    {
      schema: {
        querystring: z.object({
          q: z.string().max(100),
          set: z.string().max(20).optional(),
        }),
      },
    },
    async (req) => {
      try {
        const sets = req.query.set ? req.query.set.split(',') : undefined;
        return { items: await hub.icons.search(req.query.q, sets) };
      } catch (err) {
        if (err instanceof IconError) throw new HttpError(503, `icons_${err.code}`, err.message);
        throw err;
      }
    },
  );
};

/**
 * Icon files: `/icons/<set>/<file>`, public like uploads (kiosks show them). Cached on disk
 * after the first fetch and immutable (a file name always means the same icon). Only a
 * signed-in user's request fetches an icon that isn't cached yet: signed out, anyone could
 * otherwise make Colony download and store the whole library. A kiosk's icons were cached when
 * its board was made. SVGs come from a third party, so they get a sandbox CSP: opened
 * directly, they can't run script.
 */
export const iconFileRoutes: FastifyPluginAsync<AppDeps> = async (app, { hub }) => {
  app.get<{ Params: { set: string; file: string } }>(
    '/icons/:set/:file',
    { config: { access: 'public' } },
    async (req, reply) => {
      try {
        const { body, type } = await hub.icons.file(req.params.set, req.params.file, {
          cachedOnly: req.auth?.state !== 'ok',
        });
        return reply
          .header('content-type', type)
          .header('cache-control', 'public, max-age=31536000, immutable')
          .header('x-content-type-options', 'nosniff')
          .header(
            'content-security-policy',
            "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          )
          .send(body);
      } catch (err) {
        const offline = err instanceof IconError && err.code === 'offline';
        if (!(err instanceof IconError)) req.log.warn({ err }, 'icon fetch failed');
        return reply
          .code(offline ? 503 : 404)
          .send({ error: offline ? 'icons_offline' : 'not_found', message: 'Icon unavailable.' });
      }
    },
  );
};
