import type { FastifyPluginAsync } from 'fastify';
import { loadSession, SESSION_COOKIE } from '../../auth/sessions.js';
import { sessionState } from '../../auth/plugin.js';
import type { AppDeps } from '../app.js';

/** Is the session a socket was opened with still good? */
export async function stillSignedIn(deps: AppDeps, token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const settings = await deps.settings.get();
  const found = await loadSession(deps.db, token, settings);
  if (!found) return false;
  return sessionState(found.user, found.session, settings) === 'ok';
}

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
      () => stillSignedIn(deps, token),
      (boardId) => deps.hub.boards.visibleTo(boardId, userId),
      userId,
    );
  });
};
