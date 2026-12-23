import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import { recordActivity } from '../../activity/activity.js';
import { ACCESS_HEADER } from '../../auth/external/cloudflareAccess.js';
import { ExternalAuthService, SignInMethodError } from '../../auth/external/service.js';
import {
  EXTERNAL_METHODS,
  ExternalAuthError,
  type ExternalMethod,
} from '../../auth/external/types.js';
import { PASSWORD_MAX } from '../../auth/passwords.js';
import { completeSignIn, signInFailed } from '../../auth/signIn.js';
import type { AppDeps } from '../app.js';
import { publicUser } from './auth.js';
import { HttpError, tooManyAttempts } from '../errors.js';

const Method = z.enum(EXTERNAL_METHODS);
const Subject = z.string().trim().toLowerCase().min(1).max(254);
const Secret = z.string().min(1).max(500).optional();
const Person = z.object({
  username: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(PASSWORD_MAX),
});

/** Directory checks take seconds, so bound how many run at once: in all, and per address. */
const MAX_IN_FLIGHT = 20;
const MAX_PER_ADDRESS = 4;

const accessToken = (req: FastifyRequest): string | undefined => {
  const h = req.headers[ACCESS_HEADER];
  return typeof h === 'string' && h ? h : undefined;
};

/** Service and validation errors as API errors, with a message an admin can act on. */
function adminError(err: unknown): never {
  if (err instanceof SignInMethodError)
    throw new HttpError(err.code === 'user_not_found' ? 404 : 409, err.code, err.message);
  if (err instanceof ExternalAuthError) throw new HttpError(422, 'sign_in_test', err.message);
  if (err instanceof ZodError)
    throw new HttpError(400, 'sign_in_config', err.issues[0]?.message ?? 'Invalid settings.');
  throw err;
}

/**
 * Signing in with something other than a Colony password (docs/SIGN_IN.md), and the admin's
 * settings for it. `POST /auth/login` is separate and never depends on any of this.
 */
export const signInMethodRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, deps) => {
  const service = new ExternalAuthService(deps.db, deps.secretBox);
  const admin = { config: { access: 'admin' as const } };
  const open = { config: { access: 'public' as const } };

  // ---- signing in --------------------------------------------------------------------------

  /** Which ways the sign-in page offers. `access` is about this very request. */
  app.get('/methods', open, async (req) => {
    const token = accessToken(req);
    let access: { email: string } | { problem: true } | null = null;
    if (token) {
      try {
        const who = await service.checkAccess(token);
        access = who && { email: who.subject };
      } catch (err) {
        if (!(err instanceof ExternalAuthError)) throw err;
        req.log.warn({ reason: err.message }, 'Cloudflare Access sign-in is not working');
        access = { problem: true };
      }
    }
    return {
      access,
      ldap: (await service.active('ldap')) !== null,
      radius: (await service.active('radius')) !== null,
    };
  });

  /** From "the other side says who this is" to a session, or a clear no. */
  async function enter(
    req: FastifyRequest,
    reply: FastifyReply,
    method: ExternalMethod,
    who: { subject: string; createViewers: boolean; trustMfa: boolean },
  ) {
    const account = await service.accountFor(method, who.subject, who.createViewers);
    if (!account) {
      await signInFailed(deps, req, { username: who.subject, method, reason: 'not_linked' });
      throw new HttpError(
        403,
        'not_linked',
        `${who.subject} isn't linked to a Colony account. Ask an admin to link it.`,
      );
    }
    const { user, created } = account;
    if (created) {
      await recordActivity(deps.db, {
        actorType: 'system',
        action: 'user.create',
        subject: `user:${user.id}`,
        result: 'ok',
        details: { username: user.username, role: user.role, method, person: who.subject },
        ip: req.ip,
      });
    }
    const { session, state } = await completeSignIn(deps, req, reply, user, {
      method,
      mfaPassed: who.trustMfa || user.totpEnabledAt === null,
      mfaTrusted: who.trustMfa,
      details: { person: who.subject },
    });
    return { user: publicUser(user), state, csrfToken: session.csrfToken };
  }

  app.post('/access', open, async (req, reply) => {
    const wait = deps.limiters.loginIp.retryAfter(req.ip);
    if (wait > 0) throw tooManyAttempts(wait);
    const token = accessToken(req);
    const refused = () =>
      new HttpError(401, 'access_refused', "Cloudflare Access didn't confirm who you are.");
    if (!token) throw refused();
    let who;
    try {
      who = await service.checkAccess(token);
    } catch (err) {
      if (!(err instanceof ExternalAuthError)) throw err;
      req.log.warn({ reason: err.message }, 'Cloudflare Access sign-in failed');
      if (err.code !== 'denied')
        throw new HttpError(503, 'method_unavailable', 'This way to sign in is not working now.');
      deps.limiters.loginIp.fail(req.ip);
      await signInFailed(deps, req, {
        username: '',
        method: 'cloudflare-access',
        reason: 'refused',
      });
      throw refused();
    }
    if (!who) throw new HttpError(409, 'method_off', 'This way to sign in is turned off.');
    return enter(req, reply, 'cloudflare-access', who);
  });

  let inFlight = 0;
  const perAddress = new Map<string, number>();

  app.post(
    '/directory',
    {
      ...open,
      schema: { body: Person.extend({ method: z.enum(['ldap', 'radius']) }).strict() },
    },
    async (req, reply) => {
      // Sent as typed (some servers tell upper from lower case), counted and linked in lowercase.
      const { method, username, password } = req.body;
      if (!(await service.active(method)))
        throw new HttpError(409, 'method_off', 'This way to sign in is turned off.');

      const userKey = `${req.ip}|${method}|${username.toLowerCase()}`;
      const here = perAddress.get(req.ip) ?? 0;
      if (inFlight >= MAX_IN_FLIGHT || here >= MAX_PER_ADDRESS) throw tooManyAttempts(2);
      inFlight++;
      perAddress.set(req.ip, here + 1);
      // One at a time per person, so a burst can't outrun the limiter.
      let release: (() => void) | null = null;
      try {
        release = await deps.limiters.login.lock(userKey);
        if (!release) throw tooManyAttempts(1);
        const wait = Math.max(
          deps.limiters.login.retryAfter(userKey),
          deps.limiters.loginIp.retryAfter(req.ip),
        );
        if (wait > 0) throw tooManyAttempts(wait);
        let who;
        try {
          who = await service.checkDirectory(method, { username, password });
        } catch (err) {
          if (!(err instanceof ExternalAuthError)) throw err;
          if (err.code !== 'denied') {
            // Not the person's fault: it doesn't count as a wrong password.
            req.log.warn({ method, reason: err.message }, 'directory sign-in is not working');
            await signInFailed(deps, req, { username, method, reason: 'unavailable' });
            throw new HttpError(
              503,
              'method_unavailable',
              'This way to sign in is not working now. A Colony password still works.',
            );
          }
          deps.limiters.login.fail(userKey);
          deps.limiters.loginIp.fail(req.ip);
          await signInFailed(deps, req, { username, method, reason: 'credentials' });
          throw new HttpError(401, 'invalid_credentials', 'Wrong username or password.');
        }
        deps.limiters.login.reset(userKey);
        return await enter(req, reply, method, who);
      } finally {
        release?.();
        inFlight--;
        const left = (perAddress.get(req.ip) ?? 1) - 1;
        if (left > 0) perAddress.set(req.ip, left);
        else perAddress.delete(req.ip);
      }
    },
  );

  // ---- settings (admin) --------------------------------------------------------------------

  app.get('/sign-in-methods', admin, async () => ({
    methods: await service.list(),
    people: await service.identities(),
  }));

  app.put(
    '/sign-in-methods/:method',
    {
      ...admin,
      schema: {
        params: z.object({ method: Method }),
        body: z.object({ enabled: z.boolean(), config: z.unknown(), secret: Secret }).strict(),
      },
    },
    async (req) => {
      const { method } = req.params;
      await service.save(method, req.body).catch(adminError);
      await recordActivity(deps.db, {
        actorType: 'user',
        actorId: req.auth!.user.id,
        action: 'auth.method_update',
        subject: `sign-in:${method}`,
        result: 'ok',
        details: { method, enabled: req.body.enabled },
        ip: req.ip,
      });
      return { methods: await service.list() };
    },
  );

  app.post(
    '/sign-in-methods/:method/test',
    {
      ...admin,
      schema: {
        params: z.object({ method: Method }),
        body: z
          .object({ config: z.unknown(), secret: Secret, person: Person.nullable().default(null) })
          .strict(),
      },
    },
    async (req) =>
      service
        .test(req.params.method, {
          config: req.body.config,
          secret: req.body.secret,
          person: req.body.person,
          token: accessToken(req),
        })
        .catch(adminError),
  );

  const Link = z.object({ method: Method, subject: Subject });

  app.post(
    '/sign-in-people',
    { ...admin, schema: { body: Link.extend({ userId: z.uuid() }).strict() } },
    async (req, reply) => {
      const { method, subject, userId } = req.body;
      const user = await service.link(method, subject, userId).catch(adminError);
      await recordActivity(deps.db, {
        actorType: 'user',
        actorId: req.auth!.user.id,
        action: 'auth.person_link',
        subject: `user:${userId}`,
        result: 'ok',
        details: { method, person: subject, username: user.username },
        ip: req.ip,
      });
      return reply.code(201).send({ people: await service.identities() });
    },
  );

  app.post('/sign-in-people/remove', { ...admin, schema: { body: Link.strict() } }, async (req) => {
    const { method, subject } = req.body;
    const gone = await service.unlink(method, subject);
    if (!gone) throw new HttpError(404, 'not_found', 'That person is not linked.');
    await recordActivity(deps.db, {
      actorType: 'user',
      actorId: req.auth!.user.id,
      action: 'auth.person_unlink',
      subject: `user:${gone.userId}`,
      result: 'ok',
      details: { method, person: subject },
      ip: req.ip,
    });
    return { people: await service.identities() };
  });
};
