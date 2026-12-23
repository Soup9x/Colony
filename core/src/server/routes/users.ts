import { asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { recordActivity } from '../../activity/activity.js';
import { hashPassword } from '../../auth/passwords.js';
import { temporaryPassword } from '../../auth/resetAdmin.js';
import { deleteUserSessions } from '../../auth/sessions.js';
import { apiKeys, backupCodes, passkeys, users } from '../../db/schema/index.js';
import type { AppDeps } from '../app.js';
import { forbidden, HttpError } from '../errors.js';
import { USERNAME } from './setup.js';

/** Accounts at most. Colony is for one household or team; this only bounds mistakes. */
export const MAX_USERS = 100;

const Id = z.object({ id: z.uuid() });
const Role = z.enum(['admin', 'viewer']);

const notFound = () => new HttpError(404, 'user_not_found', 'No such user.');
type Tx = Parameters<Parameters<AppDeps['db']['transaction']>[0]>[0];

/**
 * Accounts (SPEC: Access): admins, and viewers who only read unless an admin lets them edit a
 * board (see hub/boards.ts). A new or reset account gets a one-time password, shown once, that
 * must be changed at the first sign-in: there's never a default password.
 *
 * Colony always keeps an admin who can sign in with a password: nobody changes, resets or
 * removes their own account here, and the last such admin can't lose the role.
 */
export const userRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, deps) => {
  const { db, hub } = deps;
  const admin = { config: { access: 'admin' as const } };

  const row = (u: typeof users.$inferSelect) => ({
    id: u.id,
    username: u.username,
    role: u.role,
    twoFactorEnabled: u.totpEnabledAt !== null,
    mustChangePassword: u.mustChangePassword,
    createdAt: u.createdAt.toISOString(),
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
  });

  /**
   * The account to change, for the admin `actorId`. Every admin's row is locked first, so two
   * admins removing each other at the same moment take turns, and the second is no longer one.
   */
  async function target(tx: Tx, id: string, actorId: string) {
    const admins = await tx
      .select({ id: users.id, passwordHash: users.passwordHash })
      .from(users)
      .where(eq(users.role, 'admin'))
      .orderBy(asc(users.id))
      .for('update');
    if (!admins.some((a) => a.id === actorId)) throw forbidden();
    if (id === actorId) {
      throw new HttpError(
        409,
        'user_self',
        "You can't do this to your own account. Another admin can.",
      );
    }
    const [u] = await tx.select().from(users).where(eq(users.id, id)).for('update');
    if (!u) throw notFound();
    return {
      user: u,
      /** Accounts that sign in elsewhere have no password: they don't count as a way in. */
      lastAdmin: u.role === 'admin' && !admins.some((a) => a.id !== id && a.passwordHash !== ''),
    };
  }
  const lastAdmin = () =>
    new HttpError(409, 'last_admin', 'Colony needs an admin who can sign in with a password.');

  app.get('/users', admin, async () => ({
    items: (await db.select().from(users).orderBy(asc(users.createdAt))).map(row),
  }));

  app.post(
    '/users',
    {
      ...admin,
      schema: { body: z.object({ username: USERNAME, role: Role.default('viewer') }).strict() },
    },
    async (req, reply) => {
      if ((await db.$count(users)) >= MAX_USERS) {
        throw new HttpError(409, 'user_limit', `At most ${MAX_USERS} accounts.`);
      }
      const password = temporaryPassword();
      const [u] = await db
        .insert(users)
        .values({
          username: req.body.username,
          passwordHash: await hashPassword(password),
          role: req.body.role,
          mustChangePassword: true,
        })
        .onConflictDoNothing({ target: users.username })
        .returning();
      if (!u) throw new HttpError(409, 'user_exists', 'That username is taken.');
      await recordActivity(db, {
        actorType: 'user',
        actorId: req.auth!.user.id,
        action: 'user.create',
        subject: `user:${u.id}`,
        result: 'ok',
        details: { username: u.username, role: u.role },
        ip: req.ip,
      });
      return reply.code(201).send({ user: row(u), password });
    },
  );

  /** Make someone an admin, or a viewer again. It counts from their next request. */
  app.patch(
    '/users/:id',
    { ...admin, schema: { params: Id, body: z.object({ role: Role }).strict() } },
    async (req) => {
      const role = req.body.role;
      const { before, after } = await db.transaction(async (tx) => {
        const t = await target(tx, req.params.id, req.auth!.user.id);
        if (role !== 'admin' && t.lastAdmin) throw lastAdmin();
        const [changed] = await tx
          .update(users)
          .set({ role, updatedAt: new Date() })
          .where(eq(users.id, t.user.id))
          .returning();
        // Keys act as whoever made them, and only admins can see and revoke keys.
        if (role !== 'admin') await tx.delete(apiKeys).where(eq(apiKeys.userId, t.user.id));
        return { before: t.user, after: changed! };
      });
      hub.live.recheckAll();
      if (before.role !== after.role) {
        await recordActivity(db, {
          actorType: 'user',
          actorId: req.auth!.user.id,
          action: 'user.role',
          subject: `user:${after.id}`,
          result: 'ok',
          details: { username: after.username, from: before.role, to: after.role },
          ip: req.ip,
        });
      }
      return row(after);
    },
  );

  /** New one-time password; 2FA off; signed out everywhere. */
  app.post('/users/:id/reset-password', { ...admin, schema: { params: Id } }, async (req) => {
    const password = temporaryPassword();
    const passwordHash = await hashPassword(password);
    // All or nothing: a reset that left the old sessions or second factors would be worse
    // than one that failed.
    const updated = await db.transaction(async (tx) => {
      const { user: u } = await target(tx, req.params.id, req.auth!.user.id);
      const [changed] = await tx
        .update(users)
        .set({
          passwordHash,
          mustChangePassword: true,
          totpSecret: null,
          totpEnabledAt: null,
          totpLastStep: null,
          updatedAt: new Date(),
        })
        .where(eq(users.id, u.id))
        .returning();
      await tx.delete(backupCodes).where(eq(backupCodes.userId, u.id));
      await tx.delete(passkeys).where(eq(passkeys.userId, u.id));
      await deleteUserSessions(tx, u.id);
      return changed!;
    });
    await recordActivity(db, {
      actorType: 'user',
      actorId: req.auth!.user.id,
      action: 'user.reset_password',
      subject: `user:${updated.id}`,
      result: 'ok',
      details: { username: updated.username },
      ip: req.ip,
    });
    return { user: row(updated), password };
  });

  app.delete('/users/:id', { ...admin, schema: { params: Id } }, async (req, reply) => {
    const u = await db.transaction(async (tx) => {
      const t = await target(tx, req.params.id, req.auth!.user.id);
      if (t.lastAdmin) throw lastAdmin();
      // Sessions, API keys and board access go with the account.
      await tx.delete(users).where(eq(users.id, t.user.id));
      return t.user;
    });
    hub.live.recheckAll();
    await recordActivity(db, {
      actorType: 'user',
      actorId: req.auth!.user.id,
      action: 'user.delete',
      subject: `user:${u.id}`,
      result: 'ok',
      details: { username: u.username },
      ip: req.ip,
    });
    return reply.code(204).send();
  });
};
