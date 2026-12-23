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
import { clearSessionCookie, sessionState } from '../../auth/plugin.js';
import {
  deleteSession,
  deleteUserSessions,
  markMfaPassed,
  sessionEndsAt,
  type Session,
  type SessionPolicy,
  type User,
} from '../../auth/sessions.js';
import { completeSignIn, signInFailed, signInOrigin } from '../../auth/signIn.js';
import {
  generateBackupCodes,
  hashBackupCode,
  newTotpSecret,
  totpUri,
  verifyTotp,
} from '../../auth/totp.js';
import { PasskeyError, PasskeyService, relyingParty } from '../../auth/passkeys.js';
import type { DbOrTx } from '../../db/client.js';
import { backupCodes, passkeys, users } from '../../db/schema/index.js';
import type { AppDeps } from '../app.js';
import { HttpError, tooManyAttempts } from '../errors.js';
import type { FailureLimiter } from '../../auth/rateLimit.js';

/** What the browser may know about a user. Never the hash or TOTP secret. */
export function publicUser(u: User) {
  return {
    id: u.id,
    username: u.username,
    role: u.role,
    twoFactorEnabled: u.totpEnabledAt !== null,
    mustChangePassword: u.mustChangePassword,
    /** False for accounts made by an outside sign-in: they have no Colony password. */
    hasPassword: u.passwordHash !== '',
  };
}

/** What the page needs to warn before a session ends. Relative, as clocks differ. */
export function timeoutView(session: Session, policy: SessionPolicy) {
  const inSec = (d: Date) => Math.max(0, Math.round((d.getTime() - Date.now()) / 1000));
  return {
    idleSec: policy.sessionIdleMinutes * 60,
    endsInSec: inSec(sessionEndsAt(session, policy)),
    /** However much it's used; null = no limit. */
    maxEndsInSec: policy.sessionMaxHours
      ? inSec(new Date(session.createdAt.getTime() + policy.sessionMaxHours * 3_600_000))
      : null,
  };
}

const totpAad = (userId: string) => `user:${userId}:totp`;
const invalidCredentials = () =>
  new HttpError(401, 'invalid_credentials', 'Wrong username or password.');

const PASSKEY_STATUS = {
  unavailable: 409,
  not_enabled: 409,
  no_passkeys: 409,
  invalid: 400,
  limit: 409,
  not_found: 404,
} as const;
function passkeyError(err: unknown): never {
  if (err instanceof PasskeyError)
    throw new HttpError(PASSKEY_STATUS[err.code], `passkey_${err.code}`, err.message);
  throw err;
}
/** A WebAuthn response from the browser; the library checks the rest. */
const WebAuthnResponse = z
  .object({ id: z.string().max(1400), rawId: z.string().max(1400), type: z.literal('public-key') })
  .passthrough()
  .refine((v) => JSON.stringify(v).length <= 64 * 1024, 'Too large.');

/** One sign-in or code attempt at a time per key, so a burst can't outrun the limiter. */
async function attempt(limiter: FailureLimiter, key: string): Promise<() => void> {
  const release = await limiter.lock(key);
  if (!release) throw tooManyAttempts(1);
  return release;
}

export const authRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, deps) => {
  const { db } = deps;
  const passkeySvc = new PasskeyService(db);

  /** New backup codes replace the old ones in one transaction: never none, never both. */
  async function issueBackupCodes(userId: string, tx?: DbOrTx): Promise<string[]> {
    const codes = generateBackupCodes();
    const write = async (q: DbOrTx) => {
      await q.delete(backupCodes).where(eq(backupCodes.userId, userId));
      await q
        .insert(backupCodes)
        .values(codes.map((c) => ({ userId, codeHash: hashBackupCode(c) })));
    };
    await (tx ? write(tx) : db.transaction(write));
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
      const release = await attempt(deps.limiters.loginIp, req.ip);
      try {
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
          await signInFailed(deps, req, {
            username,
            userId: user?.id,
            method: 'password',
            lockedForSec: Math.max(
              deps.limiters.login.retryAfter(userKey),
              deps.limiters.loginIp.retryAfter(req.ip),
            ),
          });
          throw invalidCredentials();
        }
        deps.limiters.login.reset(userKey);

        const { session, state } = await completeSignIn(deps, req, reply, user, {
          method: 'password',
        });
        return { user: publicUser(user), state, csrfToken: session.csrfToken };
      } finally {
        release();
      }
    },
  );

  app.get('/me', { config: { access: 'session' } }, async (req) => {
    const a = req.auth!;
    return {
      user: { ...publicUser(a.user), passkeys: await passkeySvc.count(a.user.id) },
      state: a.state,
      csrfToken: a.session.csrfToken,
      timeout: timeoutView(a.session, await deps.settings.get()),
    };
  });

  app.post('/logout', { config: { access: 'session' } }, async (req, reply) => {
    const { user, session } = req.auth!;
    await deleteSession(db, session.idHash);
    clearSessionCookie(reply);
    await recordActivity(db, {
      actorType: 'user',
      actorId: user.id,
      action: 'auth.logout',
      subject: `user:${user.id}`,
      result: 'ok',
      details: { username: user.username, ...signInOrigin(req) },
      ip: req.ip,
    });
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
      const release = await attempt(deps.limiters.mfa, user.id);
      try {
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
            details: { username: user.username, ...signInOrigin(req) },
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
          details: { username: user.username, method, ...signInOrigin(req) },
          ip: req.ip,
        });
        const fresh = { ...session, mfaPassed: true };
        return { state: sessionState(user, fresh, await deps.settings.get()) };
      } finally {
        release();
      }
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
      const passwordHash = await hashPassword(req.body.newPassword);
      // Changing the password signs out every other session, or doesn't happen.
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ passwordHash, mustChangePassword: false, updatedAt: new Date() })
          .where(eq(users.id, user.id));
        await deleteUserSessions(tx, user.id, session.idHash);
      });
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
      const release = await attempt(deps.limiters.mfa, user.id);
      try {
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
        // Together: 2FA is never on without backup codes, or with a session left behind.
        const codes = await db.transaction(async (tx) => {
          await tx
            .update(users)
            .set({ totpEnabledAt: new Date(), totpLastStep: step, updatedAt: new Date() })
            .where(eq(users.id, user.id));
          await markMfaPassed(tx, session.idHash);
          return issueBackupCodes(user.id, tx);
        });
        await recordActivity(db, {
          actorType: 'user',
          actorId: user.id,
          action: 'auth.2fa_enable',
          subject: `user:${user.id}`,
          result: 'ok',
          ip: req.ip,
        });
        return { backupCodes: codes, state: 'ok' as const };
      } finally {
        release();
      }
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
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null, updatedAt: new Date() })
          .where(eq(users.id, user.id));
        await tx.delete(backupCodes).where(eq(backupCodes.userId, user.id));
        // Passkeys are a second factor: without 2FA, they go too.
        await tx.delete(passkeys).where(eq(passkeys.userId, user.id));
      });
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

  // ---- passkeys ----------------------------------------------------------------------------

  app.get('/passkeys', async (req) => ({ items: await passkeySvc.list(req.auth!.user.id) }));

  app.post('/passkeys/options', async (req) => {
    const { user, session } = req.auth!;
    try {
      return await passkeySvc.registrationOptions(user, session.idHash, relyingParty(req));
    } catch (err) {
      passkeyError(err);
    }
  });

  app.post(
    '/passkeys',
    {
      schema: {
        body: z.object({ name: z.string().trim().min(1).max(60), response: WebAuthnResponse }),
      },
    },
    async (req) => {
      const { user, session } = req.auth!;
      try {
        const made = await passkeySvc.register(
          user,
          session.idHash,
          relyingParty(req),
          req.body.name,
          req.body.response as never,
        );
        await recordActivity(db, {
          actorType: 'user',
          actorId: user.id,
          action: 'auth.passkey_add',
          subject: `user:${user.id}`,
          result: 'ok',
          details: { name: made.name },
          ip: req.ip,
        });
        return made;
      } catch (err) {
        passkeyError(err);
      }
    },
  );

  app.delete(
    '/passkeys/:id',
    { schema: { params: z.object({ id: z.string().min(1).max(1400) }) } },
    async (req, reply) => {
      const { user } = req.auth!;
      const name = await passkeySvc.remove(user.id, req.params.id).catch(passkeyError);
      await recordActivity(db, {
        actorType: 'user',
        actorId: user.id,
        action: 'auth.passkey_remove',
        subject: `user:${user.id}`,
        result: 'ok',
        details: { name },
        ip: req.ip,
      });
      return reply.status(204).send();
    },
  );

  /** At sign-in: a passkey instead of the code. */
  app.post('/2fa/passkey/options', { config: { access: 'session' } }, async (req) => {
    const { user, session } = req.auth!;
    if (session.mfaPassed)
      throw new HttpError(409, 'not_needed', 'No second factor is pending for this session.');
    try {
      return await passkeySvc.loginOptions(user, session.idHash, relyingParty(req));
    } catch (err) {
      passkeyError(err);
    }
  });

  app.post(
    '/2fa/passkey/verify',
    { config: { access: 'session' }, schema: { body: z.object({ response: WebAuthnResponse }) } },
    async (req) => {
      const { user, session } = req.auth!;
      if (!user.totpEnabledAt || session.mfaPassed)
        throw new HttpError(409, 'not_needed', 'No second factor is pending for this session.');
      const release = await attempt(deps.limiters.mfa, user.id);
      try {
        const wait = deps.limiters.mfa.retryAfter(user.id);
        if (wait > 0) throw tooManyAttempts(wait);
        let name: string;
        try {
          name = await passkeySvc.login(
            user,
            session.idHash,
            relyingParty(req),
            req.body.response as never,
          );
        } catch (err) {
          deps.limiters.mfa.fail(user.id);
          await recordActivity(db, {
            actorType: 'user',
            actorId: user.id,
            action: 'auth.2fa',
            subject: `user:${user.id}`,
            result: 'denied',
            details: { username: user.username, method: 'passkey', ...signInOrigin(req) },
            ip: req.ip,
          });
          passkeyError(err);
        }
        deps.limiters.mfa.reset(user.id);
        await markMfaPassed(db, session.idHash);
        await recordActivity(db, {
          actorType: 'user',
          actorId: user.id,
          action: 'auth.2fa',
          subject: `user:${user.id}`,
          result: 'ok',
          details: {
            username: user.username,
            method: 'passkey',
            passkey: name,
            ...signInOrigin(req),
          },
          ip: req.ip,
        });
        const fresh = { ...session, mfaPassed: true };
        return { state: sessionState(user, fresh, await deps.settings.get()) };
      } finally {
        release();
      }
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
