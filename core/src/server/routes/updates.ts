import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { recordActivity } from '../../activity/activity.js';
import { commitUrl } from '../../updates/buildInfo.js';
import { InstallError } from '../../updates/installer.js';
import { UpdateSettings } from '../../settings/settings.js';
import type { AppDeps } from '../app.js';

/**
 * Build info and update checks (docs/INSTALL.md#updates). Version info is for every signed-in
 * user (the footer shows it); the update state, the upgrade command with its host folders and
 * the GitHub token are for admins only.
 */
export const updateRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { hub, db, settings }) => {
  const updates = hub.updates;
  const installer = hub.installer;
  const view = async () => ({ ...(await updates.view()), install: await installer.view() });

  app.get('/version', { config: { access: 'user' } }, async () => {
    const b = updates.build;
    return {
      version: b.version,
      installType: b.installType,
      sha: b.sha,
      shortSha: b.sha?.slice(0, 7) ?? null,
      branch: b.branch,
      commitDate: b.commitDate,
      buildTime: b.buildTime,
      repo: b.repo,
      dirty: b.dirty,
      commitUrl: commitUrl(b),
    };
  });

  app.get('/updates', { config: { access: 'admin' } }, () => view());

  app.post('/updates/check', { config: { access: 'admin' } }, async (req) => {
    await updates.check('manual', req.auth!.user.id);
    return view();
  });

  // "Update now": back up, then hand over to the updater (docs/INSTALL.md).
  app.post(
    '/updates/install',
    {
      config: { access: 'admin' },
      schema: {
        // A release's version, or (a build from a clone) the commit the page showed; the
        // update goes to whatever main is when it starts.
        body: z
          .object({ version: z.string().regex(/^([0-9]+\.[0-9]+\.[0-9]+|[0-9a-f]{40})$/) })
          .strict(),
      },
    },
    async (req, reply) => {
      try {
        await installer.install(req.body.version, req.auth!.user.id);
      } catch (err) {
        if (!(err instanceof InstallError)) throw err;
        return reply.code(err.status).send({ error: err.code, message: err.message });
      }
      return reply.code(202).send(await view());
    },
  );

  app.get(
    '/updates/history',
    {
      config: { access: 'admin' },
      schema: {
        querystring: z.object({ before: z.coerce.number().int().positive().optional() }),
      },
    },
    async (req) => installer.history(req.query.before),
  );

  app.post('/updates/last/dismiss', { config: { access: 'admin' } }, async () => {
    await installer.dismissLast();
    return view();
  });

  app.put(
    '/updates/token',
    {
      config: { access: 'admin' },
      schema: {
        body: z
          .object({
            // GitHub tokens: github_pat_…, ghp_…, gho_…; no spaces or line breaks.
            token: z
              .string()
              .trim()
              .regex(/^[A-Za-z0-9_]{20,255}$/, 'That doesn’t look like a GitHub token.'),
          })
          .strict(),
      },
    },
    async (req) => {
      await updates.setToken(req.body.token, req.auth!.user.id);
      return view();
    },
  );

  app.delete('/updates/token', { config: { access: 'admin' } }, async (req) => {
    await updates.clearToken(req.auth!.user.id);
    return view();
  });

  app.patch(
    '/updates/settings',
    { config: { access: 'admin' }, schema: { body: UpdateSettings.partial().strict() } },
    async (req) => {
      const before = (await settings.get()).updateCheckHours;
      await settings.update(req.body);
      if (req.body.updateCheckHours !== undefined && req.body.updateCheckHours !== before) {
        await recordActivity(db, {
          actorType: 'user',
          actorId: req.auth!.user.id,
          action: 'settings.update',
          result: 'ok',
          details: { changed: ['updateCheckHours'] },
          ip: req.ip,
        });
      }
      return view();
    },
  );
};
