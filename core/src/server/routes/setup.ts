import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { recordActivity } from '../../activity/activity.js';
import { hashPassword, PASSWORD_MAX, passwordProblem } from '../../auth/passwords.js';
import { setSessionCookie } from '../../auth/plugin.js';
import { signInOrigin } from '../../auth/signIn.js';
import { createSession } from '../../auth/sessions.js';
import { meta, setupState, users } from '../../db/schema/index.js';
import { generateRecoveryCode, wrapMasterKey } from '../../secrets/secretBox.js';
import {
  expireSetupCode,
  readSetupCode,
  removeSetupCodeFile,
  verifySetupCode,
} from '../../setup/setupCode.js';
import type { AppDeps } from '../app.js';
import { HttpError, tooManyAttempts } from '../errors.js';
import { publicUser } from './auth.js';
import { starterItems } from '../../hub/starter.js';

export const USERNAME = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{2,31}$/, '3–32 characters: letters, digits, dot, dash, underscore.');

/**
 * First-run wizard API (SPEC: Easy first deployment). The setup code is required until the
 * admin exists; after that, the remaining wizard steps need the admin session.
 */
export const setupRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, deps) => {
  const { db } = deps;

  async function checkCode(ip: string, code: string) {
    const wait = deps.limiters.setup.retryAfter(ip);
    if (wait > 0) throw tooManyAttempts(wait);
    if (!(await verifySetupCode(db, code))) {
      deps.limiters.setup.fail(ip);
      throw new HttpError(401, 'invalid_setup_code', 'That setup code is not right.');
    }
  }

  app.get('/status', { config: { access: 'public' } }, async () => {
    const s = await readSetupCode(db, deps.config.dataDir);
    const settings = await deps.settings.get();
    return {
      setupComplete: s?.status === 'complete',
      wizardComplete: settings.wizardComplete,
    };
  });

  app.post(
    '/verify-code',
    { config: { access: 'public' }, schema: { body: z.object({ code: z.string().max(40) }) } },
    async (req) => {
      await checkCode(req.ip, req.body.code);
      return { ok: true };
    },
  );

  app.post(
    '/admin',
    {
      config: { access: 'public' },
      schema: {
        body: z.object({
          code: z.string().max(40),
          username: USERNAME,
          password: z.string().max(PASSWORD_MAX),
        }),
      },
    },
    async (req, reply) => {
      await checkCode(req.ip, req.body.code);
      const problem = passwordProblem(req.body.password, req.body.username);
      if (problem) throw new HttpError(400, 'weak_password', problem);

      const passwordHash = await hashPassword(req.body.password);
      const user = await db.transaction(async (tx) => {
        // The lock makes two browsers finishing setup at once take turns; the second finds an
        // admin and stops.
        await tx.select().from(setupState).where(eq(setupState.id, 1)).for('update');
        if (await tx.$count(users, eq(users.role, 'admin')))
          throw new HttpError(409, 'setup_complete', 'Setup is already complete.');
        const [created] = await tx
          .insert(users)
          .values({ username: req.body.username, passwordHash, role: 'admin' })
          .onConflictDoNothing()
          .returning();
        if (!created) throw new HttpError(409, 'setup_complete', 'Setup is already complete.');
        await expireSetupCode(tx);
        return created;
      });
      await removeSetupCodeFile(deps.config.dataDir);

      const { token, session } = await createSession(db, user.id, {
        mfaPassed: true,
        policy: await deps.settings.get(),
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      setSessionCookie(req, reply, token, session);
      await recordActivity(db, {
        actorType: 'user',
        actorId: user.id,
        action: 'setup.admin_created',
        subject: `user:${user.id}`,
        result: 'ok',
        details: { username: user.username, ...signInOrigin(req) },
        ip: req.ip,
      });
      req.log.info({ username: user.username }, 'admin account created; setup code expired');
      return { user: publicUser(user), state: 'ok' as const, csrfToken: session.csrfToken };
    },
  );

  /**
   * Wizard step 2. Each call creates a fresh recovery code (invalidating the previous one)
   * and returns it with the master key, so what the user downloads is always current.
   */
  app.post('/recovery-kit', { config: { access: 'admin' } }, async (req) => {
    if ((await deps.settings.get()).wizardComplete) {
      throw new HttpError(409, 'wizard_complete', 'The setup wizard is already finished.');
    }
    const recoveryCode = generateRecoveryCode();
    const wrapped = wrapMasterKey(deps.masterKey, recoveryCode);
    await db
      .insert(meta)
      .values({ key: 'recovery_wrapped_master_key', value: wrapped })
      .onConflictDoUpdate({ target: meta.key, set: { value: wrapped, updatedAt: new Date() } });
    await recordActivity(db, {
      actorType: 'user',
      actorId: req.auth!.user.id,
      action: 'setup.recovery_kit',
      result: 'ok',
      ip: req.ip,
    });
    return {
      masterKey: deps.masterKey.toString('base64'),
      recoveryCode,
      createdAt: new Date().toISOString(),
    };
  });

  app.post(
    '/finish',
    {
      config: { access: 'admin' },
      schema: { body: z.object({ starterBoard: z.enum(['empty', 'sample']) }) },
    },
    async (req) => {
      const settings = await deps.settings.update({
        wizardComplete: true,
        starterBoard: req.body.starterBoard,
      });
      if (req.body.starterBoard === 'sample') {
        // Fill the default board, but only if nothing is on it yet.
        const boards = deps.hub.boards;
        const home = (await boards.list()).find((b) => b.isDefault);
        const doc = home && (await boards.get(home.id));
        if (doc && doc.items.length === 0) {
          const items = starterItems({
            timezone: settings.timezone,
            origin: `${req.protocol}://${req.host}`,
            port: deps.config.listenPort,
            widgets: new Set(deps.hub.contributions.widgets().map((w) => w.key)),
          });
          if (items.length) {
            await boards
              .saveContent(
                doc.id,
                { revision: doc.revision, items, summary: 'Starter board' },
                { actorType: 'user', actorId: req.auth!.user.id },
              )
              .catch((err: unknown) => req.log.warn({ err }, 'starter board not saved'));
          }
        }
      }
      await recordActivity(db, {
        actorType: 'user',
        actorId: req.auth!.user.id,
        action: 'setup.finished',
        result: 'ok',
        details: { starterBoard: req.body.starterBoard },
        ip: req.ip,
      });
      return { ok: true };
    },
  );
};
