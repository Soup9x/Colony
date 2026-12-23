import type { FastifyPluginAsync } from 'fastify';
import { loadSession, SESSION_COOKIE } from '../../auth/sessions.js';
import { sessionState } from '../../auth/plugin.js';
import type { AppDeps } from '../app.js';

/**
 * GET /api/v1/live: the live hub's WebSocket (ARCHITECTURE §5.8). The auth plugin has
 * already checked that the upgrade comes from our own origin. A signed-in user may
 * follow the boards they may see, as their role and the board's access are at that moment; the
 * session is checked again every minute so signing out closes the socket.
 * Signed out (a kiosk), the socket may only follow boards that are public, and only while
 * they stay public; such sockets are capped in total and per address (`req.ip`, which follows
 * COLONY_TRUST_PROXY).
 */
export const liveRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  app.get('/live', { websocket: true, config: { access: 'public' } }, (socket, req) => {
    if (req.auth?.state !== 'ok') {
      deps.hub.live.attachGuest(socket, (boardId) => deps.hub.boards.isPublic(boardId), req.ip);
      return;
    }
    const userId = req.auth.user.id;
    const token = req.cookies[SESSION_COOKIE];
    deps.hub.live.attach(
      socket,
      async () => {
        if (!token) return false;
        const found = await loadSession(deps.db, token);
        if (!found) return false;
        return sessionState(found.user, found.session, await deps.settings.get()) === 'ok';
      },
      (boardId) => deps.hub.boards.visibleTo(boardId, userId),
    );
  });
};
