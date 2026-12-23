import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { recordActivity } from '../../activity/activity.js';
import {
  GeneralSettings,
  NotificationSettings,
  SecuritySettings,
} from '../../settings/settings.js';
import type { AppDeps } from '../app.js';

const Editable = GeneralSettings.extend(SecuritySettings.shape)
  .extend(NotificationSettings.shape)
  .partial()
  .strict();

export const settingsRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, deps) => {
  /** Which proxies are trusted is about the network: admins only. */
  const visible = async (admin: boolean) => {
    const {
      wizardComplete: _w,
      starterBoard: _s,
      trustedProxies,
      ...rest
    } = await deps.settings.get();
    return admin ? { ...rest, trustedProxies } : rest;
  };

  /** Any signed-in user can read them: the UI formats times and units with them. */
  app.get('/', { config: { access: 'user' } }, (req) => visible(req.auth!.user.role === 'admin'));

  app.patch('/', { config: { access: 'admin' }, schema: { body: Editable } }, async (req) => {
    const before = await deps.settings.get();
    await deps.settings.update(req.body);
    const changed = Object.keys(req.body).filter(
      (k) =>
        JSON.stringify(before[k as keyof typeof before]) !==
        JSON.stringify(req.body[k as keyof typeof req.body]),
    );
    if (changed.length > 0) {
      await recordActivity(deps.db, {
        actorType: 'user',
        actorId: req.auth!.user.id,
        action: 'settings.update',
        result: 'ok',
        details: { changed },
        ip: req.ip,
      });
    }
    return visible(true);
  });
};
