import { eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { recordActivity } from '../activity/activity.js';
import { users } from '../db/schema/index.js';
import type { AppDeps } from '../server/app.js';
import { type SessionState, sessionState, setSessionCookie } from './plugin.js';
import { createSession, type Session, type User } from './sessions.js';

/**
 * The one place a sign-in starts a session and is written down, whatever way the person
 * proved who they are. The sign-in log (Admin → Sign-ins) reads these entries, so every
 * method goes through `completeSignIn` or `signInFailed`.
 */
type Deps = Pick<AppDeps, 'db' | 'settings'>;

/** Where a sign-in came from, for the log. */
export const signInOrigin = (req: FastifyRequest) => ({
  userAgent: req.headers['user-agent']?.slice(0, 300) ?? null,
});

export async function completeSignIn(
  deps: Deps,
  req: FastifyRequest,
  reply: FastifyReply,
  user: User,
  opts: {
    /** How they signed in: 'password', … Shown in the log. */
    method: string;
    /** No code is asked for. Default: only when the user has no second factor. */
    mfaPassed?: boolean;
    /** The method did its own second factor, so `require2fa` doesn't ask for Colony's. */
    mfaTrusted?: boolean;
    details?: Record<string, unknown>;
  },
): Promise<{ session: Session; state: SessionState }> {
  const settings = await deps.settings.get();
  const { token, session } = await createSession(deps.db, user.id, {
    mfaPassed: opts.mfaPassed ?? user.totpEnabledAt === null,
    policy: settings,
    authMethod: opts.method,
    mfaTrusted: opts.mfaTrusted ?? false,
    ip: req.ip,
    userAgent: req.headers['user-agent'],
  });
  await deps.db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
  setSessionCookie(req, reply, token, session);
  const state = sessionState(user, session, settings);
  await recordActivity(deps.db, {
    actorType: 'user',
    actorId: user.id,
    action: 'auth.login',
    subject: `user:${user.id}`,
    result: 'ok',
    details: {
      username: user.username,
      method: opts.method,
      ...(state === 'mfa_required' ? { secondFactor: 'pending' } : {}),
      ...signInOrigin(req),
      ...opts.details,
    },
    ip: req.ip,
  });
  return { session, state };
}

/** A sign-in that was refused. `username` is what was typed, known here or not. */
export async function signInFailed(
  deps: Pick<AppDeps, 'db'>,
  req: FastifyRequest,
  opts: {
    username: string;
    userId?: string | undefined;
    method: string;
    /** A short code, e.g. 'server_unreachable'. */
    reason?: string;
    /** This failure locked further tries out for so many seconds. */
    lockedForSec?: number;
  },
): Promise<void> {
  await recordActivity(deps.db, {
    actorType: 'anonymous',
    action: 'auth.login',
    subject: opts.userId ? `user:${opts.userId}` : null,
    result: 'denied',
    details: {
      username: opts.username.slice(0, 64),
      method: opts.method,
      ...(opts.reason ? { reason: opts.reason } : {}),
      ...(opts.lockedForSec ? { lockedForSec: opts.lockedForSec } : {}),
      ...signInOrigin(req),
    },
    ip: req.ip,
  });
}
