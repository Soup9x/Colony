import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, lt } from 'drizzle-orm';
import type { Db, DbOrTx } from '../db/client.js';
import { sessions, users } from '../db/schema/index.js';

export const SESSION_COOKIE = 'colony_sid';
/** Absolute lifetime; activity slides it forward. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Don't write last_seen more often than this. */
const TOUCH_EVERY_MS = 60_000;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;

export async function createSession(
  db: Db,
  userId: string,
  opts: { mfaPassed: boolean; ip?: string; userAgent?: string },
): Promise<{ token: string; session: Session }> {
  const token = randomBytes(32).toString('base64url');
  const [session] = await db
    .insert(sessions)
    .values({
      idHash: sha256(token),
      userId,
      csrfToken: randomBytes(32).toString('base64url'),
      mfaPassed: opts.mfaPassed,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      ip: opts.ip ?? null,
      userAgent: opts.userAgent?.slice(0, 300) ?? null,
    })
    .returning();
  return { token, session: session! };
}

/** Look up a cookie token; slides expiry. Returns null for unknown or expired sessions. */
export async function loadSession(
  db: Db,
  token: string,
): Promise<{ session: Session; user: User } | null> {
  const now = new Date();
  const [row] = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.idHash, sha256(token)), gt(sessions.expiresAt, now)));
  if (!row) return null;
  if (now.getTime() - row.session.lastSeenAt.getTime() > TOUCH_EVERY_MS) {
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    await db
      .update(sessions)
      .set({ lastSeenAt: now, expiresAt })
      .where(eq(sessions.idHash, row.session.idHash));
    row.session.lastSeenAt = now;
    row.session.expiresAt = expiresAt;
  }
  return row;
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
