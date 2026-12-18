import { randomInt } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { recordActivity } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import { backupCodes, passkeys, users } from '../db/schema/index.js';
import { hashPassword } from './passwords.js';
import { deleteUserSessions } from './sessions.js';

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alikes

export function temporaryPassword(): string {
  const chars = Array.from({ length: 16 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  return chars.match(/.{4}/g)!.join('-');
}

/**
 * `colony reset-admin`: give the admin a one-time temporary password, switch 2FA off,
 * sign out every session, and force a new password at the next sign-in.
 */
export async function resetAdmin(db: Db): Promise<{ username: string; password: string } | null> {
  const [admin] = await db.select().from(users).where(eq(users.role, 'admin'));
  if (!admin) return null;
  const password = temporaryPassword();
  await db
    .update(users)
    .set({
      passwordHash: await hashPassword(password),
      mustChangePassword: true,
      totpSecret: null,
      totpEnabledAt: null,
      totpLastStep: null,
      updatedAt: new Date(),
    })
    .where(eq(users.id, admin.id));
  await db.delete(backupCodes).where(eq(backupCodes.userId, admin.id));
  await db.delete(passkeys).where(eq(passkeys.userId, admin.id));
  await deleteUserSessions(db, admin.id);
  await recordActivity(db, {
    actorType: 'cli',
    action: 'auth.reset_admin',
    subject: `user:${admin.id}`,
    result: 'ok',
  });
  return { username: admin.username, password };
}
