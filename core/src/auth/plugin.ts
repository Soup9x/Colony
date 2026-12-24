import { timingSafeEqual } from 'node:crypto';
import fastifyCookie from '@fastify/cookie';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { AppDeps } from '../server/app.js';
import { HttpError, forbidden, tooManyAttempts, unauthorized } from '../server/errors.js';
import type { AllSettings } from '../settings/settings.js';
import { recordActivity } from '../activity/activity.js';
import { apiKeyRule, type Scope } from './apiKeys.js';
import { SESSION_COOKIE, type Session, type User, loadSession } from './sessions.js';

/**
 * Who may call a route. Set per route with `config: { access }`; API routes default to
 * 'user' so a route that forgets is closed, not open.
 *  - public:  anyone (login, setup, health)
 *  - session: any signed-in session, even one that still owes a 2FA code, 2FA enrollment
 *             or a password change (the routes that resolve those states)
 *  - user:    a fully signed-in user (admin or viewer)
 *  - admin:   the admin
 *  - agent:   agents (their routes check a token or credential; no cookies, no Origin)
 *  - token:   machines calling with their own token (incoming webhooks), same as agent
 *
 * API keys (`Authorization: Bearer colony_…`) act as the admin who made them, on 'user' and
 * 'admin' routes only, limited to their scopes: GET needs `read`, other methods `write`,
 * action runs need `actions`; `glance` opens only the phone widget's summary. Some routes refuse keys whatever their scopes (accounts, keys,
 * settings, installing code, restores): see `API_KEY_DENIED` in apiKeys.ts.
 */
export type Access = 'public' | 'session' | 'user' | 'admin' | 'agent' | 'token';

/** What a session still has to do before it's fully signed in. */
export type SessionState = 'ok' | 'mfa_required' | 'mfa_enroll' | 'password_change';

export type AuthContext = {
  user: User;
  session: Session;
  state: SessionState;
  /** Set when the request came with an API key instead of a session cookie. */
  apiKey?: { id: string; name: string; scopes: Scope[] };
};

declare module 'fastify' {
  interface FastifyRequest {
    auth: AuthContext | null;
  }
  interface FastifyContextConfig {
    access?: Access;
  }
}

export function sessionState(user: User, session: Session, settings: AllSettings): SessionState {
  if (user.totpEnabledAt && !session.mfaPassed) return 'mfa_required';
  // Only someone who typed the one-time password has to replace it: the form asks for it.
  if (user.mustChangePassword && session.authMethod === 'password') return 'password_change';
  if (settings.require2fa && !user.totpEnabledAt && !session.mfaTrusted) return 'mfa_enroll';
  return 'ok';
}

/** The browser keeps the cookie as long as the session could last; the server decides. */
export function setSessionCookie(
  req: FastifyRequest,
  reply: FastifyReply,
  token: string,
  session: Pick<Session, 'expiresAt'>,
) {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    // Plain HTTP on the LAN is the default deployment; mark Secure whenever we're on HTTPS.
    secure: req.protocol === 'https',
    maxAge: Math.max(0, Math.ceil((session.expiresAt.getTime() - Date.now()) / 1000)),
  });
}

export function clearSessionCookie(reply: FastifyReply) {
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function sameOrigin(req: FastifyRequest): boolean {
  const source = req.headers.origin ?? req.headers.referer;
  if (!source) return false;
  try {
    return new URL(source).host === req.host;
  } catch {
    return false;
  }
}

function tokensMatch(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const plugin: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  await app.register(fastifyCookie);
  app.decorateRequest('auth', null);

  app.addHook('onRequest', async (req) => {
    const authz = req.headers.authorization;
    if (authz?.startsWith('Bearer colony_')) {
      // An API key: the cookie (if any) is ignored, and a bad key is refused outright.
      const wait = deps.limiters.apiKey.retryAfter(req.ip);
      if (wait > 0) throw tooManyAttempts(wait);
      const key = await deps.hub.apiKeys.verify(authz.slice('Bearer '.length).trim(), req.ip);
      if (!key) {
        deps.limiters.apiKey.fail(req.ip);
        throw new HttpError(401, 'invalid_api_key', 'This API key is unknown, revoked or expired.');
      }
      const now = new Date();
      req.auth = {
        user: key.user,
        // Keys have no session: this stand-in carries no CSRF token and expires with the request.
        session: {
          idHash: `api-key:${key.id}`,
          userId: key.user.id,
          csrfToken: '',
          mfaPassed: true,
          createdAt: now,
          lastSeenAt: now,
          expiresAt: now,
          ip: req.ip,
          userAgent: null,
          authMethod: 'api-key',
          mfaTrusted: false,
        } as Session,
        state: 'ok',
        apiKey: { id: key.id, name: key.name, scopes: key.scopes },
      };
      return;
    }
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return;
    const settings = await deps.settings.get();
    const found = await loadSession(deps.db, token, settings);
    if (!found) return;
    const state = sessionState(found.user, found.session, settings);
    req.auth = { ...found, state };
  });

  // preValidation, so a caller without access is refused before their input is looked at.
  app.addHook('preValidation', async (req) => {
    // API routes are closed unless they opt in. The web UI's static files (and the SPA
    // fallback) are public: they contain no data, only the app that asks for sign-in.
    // The default goes by the route that matched, never by the raw URL: the router decodes the
    // path before matching, so "/%61pi/v1/..." reaches an API route without starting with "/api/".
    // Only the not-found handler has no pattern, and it has nothing to protect.
    const pattern = req.routeOptions.url ?? req.url;
    const access =
      req.routeOptions.config?.access ?? (pattern.startsWith('/api/') ? 'user' : 'public');
    // Agents aren't browsers: no cookies, no Origin. Their routes check a token or credential.
    if (access === 'agent' || access === 'token') return;
    const mutating = !SAFE_METHODS.has(req.method);

    const key = req.auth?.apiKey;
    if (key) {
      // No cookies are involved, so no CSRF checks; the key's limits apply instead.
      // Before anything else: the live socket is public (kiosks) but a key must not open it as
      // the user who made it.
      if (req.headers.upgrade)
        throw new HttpError(403, 'api_key_not_allowed', "API keys can't be used here.");
      if (access === 'public') return;
      const rule = apiKeyRule(req.method, req.routeOptions.url ?? '');
      if (access === 'session' || rule === 'denied') {
        throw new HttpError(403, 'api_key_not_allowed', "API keys can't be used here.");
      }
      const need: Scope = rule;
      const covered = need === 'glance' && key.scopes.includes('read');
      if (!covered && !key.scopes.includes(need)) {
        throw new HttpError(403, 'api_key_scope', `This API key lacks the "${need}" scope.`);
      }
      if (access === 'admin' && req.auth!.user.role !== 'admin') throw forbidden();
      return;
    }

    // CSRF layer 1: state-changing requests must come from our own origin. So must WebSocket
    // upgrades: browsers send cookies on cross-site sockets and there's no CSRF header.
    const upgrade = req.headers.upgrade?.toLowerCase() === 'websocket';
    if ((mutating || upgrade) && !sameOrigin(req)) {
      throw new HttpError(403, 'bad_origin', 'Cross-site request blocked.');
    }
    if (access === 'public') return;

    if (!req.auth) throw unauthorized();
    // CSRF layer 2: a per-session token the page reads from /auth/me and echoes back.
    if (
      mutating &&
      !tokensMatch(req.headers['x-colony-csrf'] as string | undefined, req.auth.session.csrfToken)
    ) {
      throw new HttpError(403, 'bad_csrf', 'Missing or invalid CSRF token. Reload the page.');
    }
    if (access === 'session') return;
    if (req.auth.state !== 'ok') {
      throw new HttpError(403, req.auth.state, 'Finish signing in first.');
    }
    if (access === 'admin' && req.auth.user.role !== 'admin') throw forbidden();
  });

  // Every change made with an API key is in the activity log, whatever the route records.
  app.addHook('onResponse', async (req, reply) => {
    const key = req.auth?.apiKey;
    if (!key || SAFE_METHODS.has(req.method)) return;
    await recordActivity(deps.db, {
      actorType: 'user',
      actorId: req.auth!.user.id,
      action: 'api.request',
      subject: `api-key:${key.id}`,
      result: reply.statusCode < 400 ? 'ok' : reply.statusCode === 403 ? 'denied' : 'error',
      details: {
        key: key.name,
        method: req.method,
        route: req.routeOptions.url ?? req.url.split('?')[0],
        status: reply.statusCode,
      },
      ip: req.ip,
    });
  });
};

export const authPlugin = fp(plugin, { name: 'colony-auth' });
