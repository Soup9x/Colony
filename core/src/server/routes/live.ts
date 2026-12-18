import type { FastifyPluginAsync } from 'fastify';
import { loadSession, SESSION_COOKIE } from '../../auth/sessions.js';
import { sessionState } from '../../auth/plugin.js';
import type { AppDeps } from '../app.js';

/**
 * GET /api/v1/live: the live hub's WebSocket (ARCHITECTURE §5.8). The auth plugin has
 * already checked the session and that the upgrade comes from our own origin; the session is
 * checked again every minute so signing out closes the socket.
 */
export const liveRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  app.get('/live', { websocket: true, config: { access: 'user' } }, (socket, req) => {
    const token = req.cookies[SESSION_COOKIE];
    deps.hub.live.attach(socket, async () => {
      if (!token) return false;
      const found = await loadSession(deps.db, token);
      if (!found) return false;
      return sessionState(found.user, found.session, await deps.settings.get()) === 'ok';
    });
  });
};
