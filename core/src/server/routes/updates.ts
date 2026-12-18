import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { recordActivity } from '../../activity/activity.js';
import { commitUrl } from '../../updates/buildInfo.js';
import { UpdateSettings } from '../../settings/settings.js';
import type { AppDeps } from '../app.js';

/**
 * Build info and update checks (docs/INSTALL.md#updates). Version info is for every signed-in
 * user (the footer shows it); the update state, the upgrade command with its host folders and
 * the GitHub token are for admins only.
 */
export const updateRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { hub, db, settings }) => {
  const updates = hub.updates;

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

  app.get('/updates', { config: { access: 'admin' } }, () => updates.view());

  app.post('/updates/check', { config: { access: 'admin' } }, async (req) => {
    await updates.check('manual', req.auth!.user.id);
    return updates.view();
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
      return updates.view();
    },
  );

  app.delete('/updates/token', { config: { access: 'admin' } }, async (req) => {
    await updates.clearToken(req.auth!.user.id);
    return updates.view();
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
      return updates.view();
    },
  );
};
