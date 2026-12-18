import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { recordActivity } from '../../activity/activity.js';
import {
  burnPasswordCheck,
  hashPassword,
  PASSWORD_MAX,
  passwordProblem,
  verifyPassword,
} from '../../auth/passwords.js';
import { clearSessionCookie, sessionState, setSessionCookie } from '../../auth/plugin.js';
import {
  createSession,
  deleteSession,
  deleteUserSessions,
  markMfaPassed,
  type User,
} from '../../auth/sessions.js';
import {
  generateBackupCodes,
  hashBackupCode,
  newTotpSecret,
  totpUri,
  verifyTotp,
} from '../../auth/totp.js';
import { backupCodes, users } from '../../db/schema/index.js';
import type { AppDeps } from '../app.js';
import { HttpError, tooManyAttempts } from '../errors.js';

/** What the browser may know about a user. Never the hash or TOTP secret. */
export function publicUser(u: User) {
  return {
    id: u.id,
    username: u.username,
    role: u.role,
    twoFactorEnabled: u.totpEnabledAt !== null,
    mustChangePassword: u.mustChangePassword,
  };
}

const totpAad = (userId: string) => `user:${userId}:totp`;
const invalidCredentials = () =>
  new HttpError(401, 'invalid_credentials', 'Wrong username or password.');

export const authRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, deps) => {
  const { db } = deps;

  async function issueBackupCodes(userId: string): Promise<string[]> {
    const codes = generateBackupCodes();
    await db.delete(backupCodes).where(eq(backupCodes.userId, userId));
    await db
      .insert(backupCodes)
      .values(codes.map((c) => ({ userId, codeHash: hashBackupCode(c) })));
    return codes;
  }

  app.post(
    '/login',
    {
      config: { access: 'public' },
      schema: {
        body: z.object({
          username: z.string().min(1).max(64),
          password: z.string().min(1).max(PASSWORD_MAX),
        }),
      },
    },
    async (req, reply) => {
      const username = req.body.username.trim().toLowerCase();
      const userKey = `${req.ip}|${username}`;
      const wait = Math.max(
        deps.limiters.login.retryAfter(userKey),
        deps.limiters.loginIp.retryAfter(req.ip),
      );
      if (wait > 0) throw tooManyAttempts(wait);

      const [user] = await db.select().from(users).where(eq(users.username, username));
      const ok = user
        ? await verifyPassword(user.passwordHash, req.body.password)
        : (await burnPasswordCheck(req.body.password), false);
      if (!user || !ok) {
        deps.limiters.login.fail(userKey);
        deps.limiters.loginIp.fail(req.ip);
        await recordActivity(db, {
          actorType: 'anonymous',
          action: 'auth.login',
          subject: user ? `user:${user.id}` : null,
          result: 'denied',
          details: { username },
          ip: req.ip,
        });
        throw invalidCredentials();
      }
      deps.limiters.login.reset(userKey);

      const { token, session } = await createSession(db, user.id, {
        mfaPassed: user.totpEnabledAt === null,
        ip: req.ip,
        userAgent: req.headers['user-agent'],
      });
      await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
      setSessionCookie(req, reply, token);
      const state = sessionState(user, session, await deps.settings.get());
      await recordActivity(db, {
        actorType: 'user',
        actorId: user.id,
        action: 'auth.login',
        subject: `user:${user.id}`,
        result: 'ok',
        details: state === 'mfa_required' ? { secondFactor: 'pending' } : {},
        ip: req.ip,
      });
      return { user: publicUser(user), state, csrfToken: session.csrfToken };
    },
  );

  app.get('/me', { config: { access: 'session' } }, async (req) => {
    const a = req.auth!;
    return { user: publicUser(a.user), state: a.state, csrfToken: a.session.csrfToken };
  });

  app.post('/logout', { config: { access: 'session' } }, async (req, reply) => {
    await deleteSession(db, req.auth!.session.idHash);
    clearSessionCookie(reply);
    return { ok: true };
  });

  // ---- second factor at sign-in ---------------------------------------------------------
  app.post(
    '/2fa/verify',
    {
      config: { access: 'session' },
      schema: { body: z.object({ code: z.string().min(6).max(20) }) },
    },
    async (req) => {
      const { user, session } = req.auth!;
      if (!user.totpEnabledAt || session.mfaPassed) {
        throw new HttpError(409, 'not_needed', 'No second factor is pending for this session.');
      }
      const wait = deps.limiters.mfa.retryAfter(user.id);
      if (wait > 0) throw tooManyAttempts(wait);

      let method: 'totp' | 'backup' | null = null;
      const secret = deps.secretBox.open(user.totpSecret!, totpAad(user.id));
      const step = await verifyTotp(secret, req.body.code, user.totpLastStep);
      if (step !== null) {
        await db.update(users).set({ totpLastStep: step }).where(eq(users.id, user.id));
        method = 'totp';
      } else {
        const used = await db
          .update(backupCodes)
          .set({ usedAt: new Date() })
          .where(
            and(
              eq(backupCodes.userId, user.id),
              eq(backupCodes.codeHash, hashBackupCode(req.body.code)),
              isNull(backupCodes.usedAt),
            ),
          )
          .returning({ id: backupCodes.id });
        if (used.length > 0) method = 'backup';
      }

      if (!method) {
        deps.limiters.mfa.fail(user.id);
        await recordActivity(db, {
          actorType: 'user',
          actorId: user.id,
          action: 'auth.2fa',
          subject: `user:${user.id}`,
          result: 'denied',
          ip: req.ip,
        });
        throw new HttpError(401, 'invalid_code', 'That code is not valid.');
      }
      deps.limiters.mfa.reset(user.id);
      await markMfaPassed(db, session.idHash);
      await recordActivity(db, {
        actorType: 'user',
        actorId: user.id,
        action: 'auth.2fa',
        subject: `user:${user.id}`,
        result: 'ok',
        details: { method },
        ip: req.ip,
      });
      const fresh = { ...session, mfaPassed: true };
      return { state: sessionState(user, fresh, await deps.settings.get()) };
    },
  );

  // ---- password -------------------------------------------------------------------------
  app.post(
    '/password',
    {
      config: { access: 'session' },
      schema: {
        body: z.object({
          currentPassword: z.string().min(1).max(PASSWORD_MAX),
          newPassword: z.string().max(PASSWORD_MAX),
        }),
      },
    },
    async (req) => {
      const { user, session, state } = req.auth!;
      if (state === 'mfa_required') throw new HttpError(403, state, 'Finish signing in first.');
      if (!(await verifyPassword(user.passwordHash, req.body.currentPassword))) {
        throw new HttpError(401, 'invalid_credentials', 'The current password is wrong.');
      }
      const problem = passwordProblem(req.body.newPassword, user.username);
      if (problem) throw new HttpError(400, 'weak_password', problem);
      await db
        .update(users)
        .set({
          passwordHash: await hashPassword(req.body.newPassword),
          mustChangePassword: false,
          updatedAt: new Date(),
        })
        .where(eq(users.id, user.id));
      // Changing the password signs out every other session.
      await deleteUserSessions(db, user.id, session.idHash);
      await recordActivity(db, {
        actorType: 'user',
        actorId: user.id,
        action: 'auth.password_change',
        subject: `user:${user.id}`,
        result: 'ok',
        ip: req.ip,
      });
      const updated = { ...user, mustChangePassword: false };
      return { state: sessionState(updated, session, await deps.settings.get()) };
    },
  );

  // ---- 2FA enrollment (Settings → Security) ---------------------------------------------
  app.post('/2fa/setup', { config: { access: 'session' } }, async (req) => {
    const { user, state } = req.auth!;
    if (state === 'mfa_required' || state === 'password_change') {
      throw new HttpError(403, state, 'Finish signing in first.');
    }
    if (user.totpEnabledAt) throw new HttpError(409, 'already_enabled', '2FA is already on.');
    const secret = newTotpSecret();
    await db
      .update(users)
      .set({ totpSecret: deps.secretBox.seal(secret, totpAad(user.id)), updatedAt: new Date() })
      .where(eq(users.id, user.id));
    return { secret, uri: totpUri(secret, user.username) };
  });

  app.post(
    '/2fa/enable',
    { config: { access: 'session' }, schema: { body: z.object({ code: z.string().max(20) }) } },
    async (req) => {
      const { user, session, state } = req.auth!;
      if (state === 'mfa_required' || state === 'password_change') {
        throw new HttpError(403, state, 'Finish signing in first.');
      }
      if (user.totpEnabledAt) throw new HttpError(409, 'already_enabled', '2FA is already on.');
      if (!user.totpSecret) throw new HttpError(409, 'no_setup', 'Start 2FA setup first.');
      const wait = deps.limiters.mfa.retryAfter(user.id);
      if (wait > 0) throw tooManyAttempts(wait);
      const secret = deps.secretBox.open(user.totpSecret, totpAad(user.id));
      const step = await verifyTotp(secret, req.body.code, null);
      if (step === null) {
        deps.limiters.mfa.fail(user.id);
        throw new HttpError(
          401,
          'invalid_code',
          'That code is not valid. Check the time on your phone.',
        );
      }
      await db
        .update(users)
        .set({ totpEnabledAt: new Date(), totpLastStep: step, updatedAt: new Date() })
        .where(eq(users.id, user.id));
      await markMfaPassed(db, session.idHash);
      const codes = await issueBackupCodes(user.id);
      await recordActivity(db, {
        actorType: 'user',
        actorId: user.id,
        action: 'auth.2fa_enable',
        subject: `user:${user.id}`,
        result: 'ok',
        ip: req.ip,
      });
      return { backupCodes: codes, state: 'ok' as const };
    },
  );

  app.post(
    '/2fa/disable',
    { schema: { body: z.object({ password: z.string().min(1).max(PASSWORD_MAX) }) } },
    async (req) => {
      const { user } = req.auth!;
      if (!user.totpEnabledAt) throw new HttpError(409, 'not_enabled', '2FA is not on.');
      if ((await deps.settings.get()).require2fa) {
        throw new HttpError(409, 'required', 'The admin requires 2FA for every account.');
      }
      if (!(await verifyPassword(user.passwordHash, req.body.password))) {
        throw new HttpError(401, 'invalid_credentials', 'The password is wrong.');
      }
      await db
        .update(users)
        .set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null, updatedAt: new Date() })
        .where(eq(users.id, user.id));
      await db.delete(backupCodes).where(eq(backupCodes.userId, user.id));
      await recordActivity(db, {
        actorType: 'user',
        actorId: user.id,
        action: 'auth.2fa_disable',
        subject: `user:${user.id}`,
        result: 'ok',
        ip: req.ip,
      });
      return { ok: true };
    },
  );

  app.post(
    '/2fa/backup-codes',
    { schema: { body: z.object({ password: z.string().min(1).max(PASSWORD_MAX) }) } },
    async (req) => {
      const { user } = req.auth!;
      if (!user.totpEnabledAt) throw new HttpError(409, 'not_enabled', '2FA is not on.');
      if (!(await verifyPassword(user.passwordHash, req.body.password))) {
        throw new HttpError(401, 'invalid_credentials', 'The password is wrong.');
      }
      return { backupCodes: await issueBackupCodes(user.id) };
    },
  );
};
