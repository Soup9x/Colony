import { timingSafeEqual } from 'node:crypto';
import fastifyCookie from '@fastify/cookie';
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { AppDeps } from '../server/app.js';
import { HttpError, forbidden, unauthorized } from '../server/errors.js';
import type { AllSettings } from '../settings/settings.js';
import {
  SESSION_COOKIE,
  SESSION_TTL_MS,
  type Session,
  type User,
  loadSession,
} from './sessions.js';

/**
 * Who may call a route. Set per route with `config: { access }`; API routes default to
 * 'user' so a route that forgets is closed, not open.
 *  - public:  anyone (login, setup, health)
 *  - session: any signed-in session, even one that still owes a 2FA code, 2FA enrollment
 *             or a password change (the routes that resolve those states)
 *  - user:    a fully signed-in user (admin or viewer)
 *  - admin:   the admin
 */
export type Access = 'public' | 'session' | 'user' | 'admin' | 'agent';

/** What a session still has to do before it's fully signed in. */
export type SessionState = 'ok' | 'mfa_required' | 'mfa_enroll' | 'password_change';

export type AuthContext = { user: User; session: Session; state: SessionState };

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
  if (user.mustChangePassword) return 'password_change';
  if (settings.require2fa && !user.totpEnabledAt) return 'mfa_enroll';
  return 'ok';
}

export function setSessionCookie(req: FastifyRequest, reply: FastifyReply, token: string) {
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    // Plain HTTP on the LAN is the default deployment; mark Secure whenever we're on HTTPS.
    secure: req.protocol === 'https',
    maxAge: SESSION_TTL_MS / 1000,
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
    const token = req.cookies[SESSION_COOKIE];
    if (!token) return;
    const found = await loadSession(deps.db, token);
    if (!found) return;
    const state = sessionState(found.user, found.session, await deps.settings.get());
    req.auth = { ...found, state };
  });

  // preValidation, so a caller without access is refused before their input is looked at.
  app.addHook('preValidation', async (req) => {
    // API routes are closed unless they opt in. The web UI's static files (and the SPA
    // fallback) are public: they contain no data, only the app that asks for sign-in.
    const access =
      req.routeOptions.config?.access ?? (req.url.startsWith('/api/') ? 'user' : 'public');
    // Agents aren't browsers: no cookies, no Origin. Their routes check a token or credential.
    if (access === 'agent') return;
    const mutating = !SAFE_METHODS.has(req.method);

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
};

export const authPlugin = fp(plugin, { name: 'colony-auth' });
