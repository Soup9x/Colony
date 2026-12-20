import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { z } from 'zod';
import { recordActivity } from '../../activity/activity.js';
import { hashPassword } from '../../auth/passwords.js';
import { temporaryPassword } from '../../auth/resetAdmin.js';
import { deleteUserSessions } from '../../auth/sessions.js';
import { backupCodes, passkeys, users } from '../../db/schema/index.js';
import type { AppDeps } from '../app.js';
import { HttpError } from '../errors.js';
import { USERNAME } from './setup.js';

/** Viewer accounts at most. Colony is single-tenant; this only bounds mistakes. */
export const MAX_VIEWERS = 100;

const Id = z.object({ id: z.uuid() });

const notFound = () => new HttpError(404, 'user_not_found', 'No such viewer.');

/**
 * Viewer accounts (SPEC: Access): one admin, plus read-only viewers the admin manages here.
 * A new or reset viewer gets a one-time password, shown once, that must be changed at the
 * first sign-in: there's never a default password.
 */
export const userRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, deps) => {
  const { db } = deps;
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

  const viewer = async (id: string) => {
    const [u] = await db
      .select()
      .from(users)
      .where(and(eq(users.id, id), eq(users.role, 'viewer')));
    if (!u) throw notFound();
    return u;
  };

  app.get('/users', admin, async () => ({
    items: (await db.select().from(users).orderBy(asc(users.createdAt))).map(row),
  }));

  app.post(
    '/users',
    { ...admin, schema: { body: z.object({ username: USERNAME }).strict() } },
    async (req, reply) => {
      const count = await db.$count(users, eq(users.role, 'viewer'));
      if (count >= MAX_VIEWERS) {
        throw new HttpError(409, 'user_limit', `At most ${MAX_VIEWERS} viewers.`);
      }
      const password = temporaryPassword();
      const [u] = await db
        .insert(users)
        .values({
          username: req.body.username,
          passwordHash: await hashPassword(password),
          role: 'viewer',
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
        details: { username: u.username, role: 'viewer' },
        ip: req.ip,
      });
      return reply.code(201).send({ user: row(u), password });
    },
  );

  /** New one-time password; 2FA off; signed out everywhere. */
  app.post('/users/:id/reset-password', { ...admin, schema: { params: Id } }, async (req) => {
    const u = await viewer(req.params.id);
    const password = temporaryPassword();
    const passwordHash = await hashPassword(password);
    // All or nothing: a reset that left the old sessions or second factors would be worse
    // than one that failed.
    const updated = await db.transaction(async (tx) => {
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
      return changed;
    });
    if (!updated) throw notFound();
    await recordActivity(db, {
      actorType: 'user',
      actorId: req.auth!.user.id,
      action: 'user.reset_password',
      subject: `user:${u.id}`,
      result: 'ok',
      details: { username: u.username },
      ip: req.ip,
    });
    return { user: row(updated), password };
  });

  app.delete('/users/:id', { ...admin, schema: { params: Id } }, async (req, reply) => {
    const u = await viewer(req.params.id);
    await deleteUserSessions(db, u.id);
    await db.delete(users).where(eq(users.id, u.id));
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
