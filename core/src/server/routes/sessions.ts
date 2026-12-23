import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import { recordActivity } from '../../activity/activity.js';
import { setSessionCookie } from '../../auth/plugin.js';
import {
  deleteSession,
  listSessions,
  type Session,
  sessionEndsAt,
  SESSION_COOKIE,
  sessionPublicId,
  touchSession,
} from '../../auth/sessions.js';
import { activityLog, users } from '../../db/schema/index.js';
import type { AppDeps } from '../app.js';
import { HttpError } from '../errors.js';
import { connectionInfo } from '../trustProxy.js';
import { timeoutView } from './auth.js';

/** The activity entries that make up the sign-in log, and what the UI calls them. */
const SIGN_IN_ACTIONS = {
  'auth.login': 'sign_in',
  'auth.2fa': 'second_factor',
  'auth.logout': 'sign_out',
  'setup.admin_created': 'sign_in',
  'auth.session_end': 'session_ended',
} as const;

const text = (v: unknown) => (typeof v === 'string' && v ? v : null);

/** Under /api/v1/auth: who is signed in, keeping a session alive, and the sign-in log. */
export const sessionRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, deps) => {
  const { db } = deps;
  const admin = { config: { access: 'admin' as const } };

  /**
   * The page says someone is using it (a key, the mouse, a touch), at most once a minute.
   * Nothing else keeps a session alive.
   */
  app.post('/active', { config: { access: 'session' } }, async (req, reply) => {
    const policy = await deps.settings.get();
    const session = await touchSession(db, req.auth!.session, policy, req.ip);
    // The cookie lives as long as the session could, so it moves along.
    setSessionCookie(req, reply, req.cookies[SESSION_COOKIE]!, session);
    return { timeout: timeoutView(session, policy) };
  });

  // ---- sessions ----------------------------------------------------------------------------
  const view = (s: Session, username: string, current: string, endsAt: Date) => ({
    id: sessionPublicId(s.idHash),
    username,
    current: s.idHash === current,
    createdAt: s.createdAt.toISOString(),
    lastSeenAt: s.lastSeenAt.toISOString(),
    endsAt: endsAt.toISOString(),
    ip: s.ip,
    userAgent: s.userAgent,
  });

  /** Where you're signed in; for admins with `all`, where everyone is. */
  app.get(
    '/sessions',
    { schema: { querystring: z.object({ all: z.enum(['1']).optional() }) } },
    async (req) => {
      const { user, session } = req.auth!;
      if (req.query.all && user.role !== 'admin') {
        throw new HttpError(403, 'forbidden', "Only admins see other people's sessions.");
      }
      const policy = await deps.settings.get();
      const rows = await listSessions(db, policy, req.query.all ? undefined : user.id);
      return {
        items: rows.map((r) => ({
          ...view(r.session, r.username, session.idHash, sessionEndsAt(r.session, policy)),
          /** The password was right, the code is still missing. */
          pending: r.pending,
        })),
      };
    },
  );

  const end = async (
    req: Parameters<typeof connectionInfo>[0],
    rows: { session: Session; username: string }[],
  ) => {
    for (const r of rows) {
      await deleteSession(db, r.session.idHash);
      await recordActivity(db, {
        actorType: 'user',
        actorId: req.auth!.user.id,
        action: 'auth.session_end',
        subject: `user:${r.session.userId}`,
        result: 'ok',
        details: { username: r.username, address: r.session.ip, userAgent: r.session.userAgent },
        ip: req.ip,
      });
    }
  };

  /** Sign out one browser: your own, or anyone's for admins. */
  app.delete(
    '/sessions/:id',
    { schema: { params: z.object({ id: z.string().max(64) }) } },
    async (req, reply) => {
      const { user } = req.auth!;
      const rows = await listSessions(
        db,
        await deps.settings.get(),
        user.role === 'admin' ? undefined : user.id,
      );
      const row = rows.find((r) => sessionPublicId(r.session.idHash) === req.params.id);
      if (!row) throw new HttpError(404, 'session_not_found', 'That session has already ended.');
      await end(req, [row]);
      return reply.code(204).send();
    },
  );

  /** Sign out every other browser of yours. */
  app.post('/sessions/end-others', async (req) => {
    const { user, session } = req.auth!;
    const rows = await listSessions(db, await deps.settings.get(), user.id);
    const others = rows.filter((r) => r.session.idHash !== session.idHash);
    await end(req, others);
    return { ended: others.length };
  });

  // ---- the sign-in log ---------------------------------------------------------------------
  app.get(
    '/sign-ins',
    {
      ...admin,
      schema: {
        querystring: z.object({
          result: z.enum(['ok', 'denied']).optional(),
          /** Part of an address, a user name or a browser. */
          q: z.string().max(100).optional(),
          before: z.coerce.number().int().positive().optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
    },
    async (req) => {
      const { result, before, limit } = req.query;
      const q = req.query.q?.trim().toLowerCase();
      const username = sql<
        string | null
      >`coalesce(${users.username}, ${activityLog.details}->>'username')`;
      const rows = await db
        .select({ a: activityLog, username })
        .from(activityLog)
        .leftJoin(users, sql`${activityLog.subject} = 'user:' || ${users.id}::text`)
        .where(
          and(
            inArray(activityLog.action, Object.keys(SIGN_IN_ACTIONS)),
            result ? eq(activityLog.result, result) : undefined,
            before ? lt(activityLog.id, before) : undefined,
            q
              ? sql`position(${q} in lower(concat_ws(' ', ${activityLog.ip}, ${username}, ${activityLog.details}->>'userAgent'))) > 0`
              : undefined,
          ),
        )
        .orderBy(desc(activityLog.id))
        .limit(limit + 1);
      const more = rows.length > limit;
      if (more) rows.pop();
      return {
        items: rows.map(({ a, username }) => {
          const d = a.details as Record<string, unknown>;
          return {
            id: a.id,
            time: a.time.toISOString(),
            kind: SIGN_IN_ACTIONS[a.action as keyof typeof SIGN_IN_ACTIONS],
            result: a.result,
            username,
            ip: a.ip,
            // Entries from before methods were written down were all passwords.
            method: text(d.method) ?? (a.action === 'auth.login' ? 'password' : null),
            reason: text(d.reason),
            userAgent: text(d.userAgent),
            /** Signing in still needed a code after this. */
            pending: d.secondFactor === 'pending',
            lockedForSec: typeof d.lockedForSec === 'number' ? d.lockedForSec : null,
          };
        }),
        next: more ? (rows.at(-1)?.a.id ?? null) : null,
      };
    },
  );

  /** How this browser reaches Colony: whether a proxy hides its real address. */
  app.get('/connection', admin, async (req) => connectionInfo(req, deps.trustProxy));
};
