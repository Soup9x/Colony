import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, gt, lt, sql } from 'drizzle-orm';
import type { Db, DbOrTx } from '../db/client.js';
import { sessions, users } from '../db/schema/index.js';
import type { AllSettings } from '../settings/settings.js';

export const SESSION_COOKIE = 'colony_sid';

/** How long sessions last: the admin's settings (Settings → Security). */
export type SessionPolicy = Pick<AllSettings, 'sessionIdleMinutes' | 'sessionMaxHours'>;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;

/**
 * When a session ends unless it's used again: after the idle time, and in any case at the
 * longest time a sign-in lasts. Worked out from the settings as they are now, so a shorter
 * limit also counts for people who are already signed in.
 */
export function sessionEndsAt(
  s: Pick<Session, 'createdAt' | 'lastSeenAt'>,
  policy: SessionPolicy,
): Date {
  const idle = s.lastSeenAt.getTime() + policy.sessionIdleMinutes * 60_000;
  const max = policy.sessionMaxHours
    ? s.createdAt.getTime() + policy.sessionMaxHours * 3_600_000
    : Infinity;
  return new Date(Math.min(idle, max));
}

export async function createSession(
  db: Db,
  userId: string,
  opts: {
    mfaPassed: boolean;
    policy: SessionPolicy;
    ip?: string;
    userAgent?: string;
    /** 'password' unless another method signed them in. */
    authMethod?: string;
    /** That method's own second factor counts as Colony's. */
    mfaTrusted?: boolean;
  },
): Promise<{ token: string; session: Session }> {
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  const [session] = await db
    .insert(sessions)
    .values({
      idHash: sha256(token),
      userId,
      csrfToken: randomBytes(32).toString('base64url'),
      mfaPassed: opts.mfaPassed,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: sessionEndsAt({ createdAt: now, lastSeenAt: now }, opts.policy),
      ip: opts.ip ?? null,
      userAgent: opts.userAgent?.slice(0, 300) ?? null,
      authMethod: opts.authMethod ?? 'password',
      mfaTrusted: opts.mfaTrusted ?? false,
    })
    .returning();
  return { token, session: session! };
}

/**
 * Look up a cookie token. Returns null for unknown or ended sessions. Looking a session up
 * doesn't keep it alive: pages refresh themselves, so an unattended browser would never time
 * out. Only `touchSession` does, when someone is using the page.
 */
export async function loadSession(
  db: Db,
  token: string,
  policy: SessionPolicy,
): Promise<{ session: Session; user: User } | null> {
  const now = new Date();
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.idHash, sha256(token)), gt(sessions.expiresAt, now)));
  if (!row || sessionEndsAt(row.session, policy) <= now) return null;
  return row;
}

/** Someone is using this session: start its idle time again. Returns the updated session. */
export async function touchSession(
  db: Db,
  session: Session,
  policy: SessionPolicy,
  ip?: string,
): Promise<Session> {
  const lastSeenAt = new Date();
  const expiresAt = sessionEndsAt({ createdAt: session.createdAt, lastSeenAt }, policy);
  const set = { lastSeenAt, expiresAt, ip: ip ?? session.ip };
  await db.update(sessions).set(set).where(eq(sessions.idHash, session.idHash));
  return { ...session, ...set };
}

/** A name for a session in the API. Not the stored hash, which stays in the database. */
export const sessionPublicId = (idHash: string) => sha256(`session:${idHash}`).slice(0, 32);

/** Sessions that still work, most recently used first: one user's, or everyone's. */
export async function listSessions(
  db: Db,
  policy: SessionPolicy,
  userId?: string,
): Promise<{ session: Session; username: string; pending: boolean }[]> {
  const now = new Date();
  const rows = await db
    .select({
      session: sessions,
      username: users.username,
      pending: sql<boolean>`${users.totpEnabledAt} is not null and not ${sessions.mfaPassed}`,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(gt(sessions.expiresAt, now), userId ? eq(sessions.userId, userId) : undefined))
    .orderBy(desc(sessions.lastSeenAt));
  return rows.filter((r) => sessionEndsAt(r.session, policy) > now);
}

export async function markMfaPassed(db: DbOrTx, idHash: string): Promise<void> {
  await db.update(sessions).set({ mfaPassed: true }).where(eq(sessions.idHash, idHash));
}

export async function deleteSession(db: DbOrTx, idHash: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.idHash, idHash));
}

/** Sign a user out everywhere (password change, reset-admin), optionally keeping one session. */
export async function deleteUserSessions(
  db: DbOrTx,
  userId: string,
  keepIdHash?: string,
): Promise<void> {
  const rows = await db
    .select({ idHash: sessions.idHash })
    .from(sessions)
    .where(eq(sessions.userId, userId));
  for (const r of rows) if (r.idHash !== keepIdHash) await deleteSession(db, r.idHash);
}

export async function purgeExpiredSessions(db: Db): Promise<void> {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}
