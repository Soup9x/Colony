import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { SESSION_COOKIE } from '../../auth/sessions.js';
import { VIDEO_LIMITS } from '../../video/streams.js';
import { ContributionError } from '../../hub/contributions.js';
import { VideoError } from '../../video/rtsp.js';
import type { AppDeps } from '../app.js';
import { stillSignedIn } from './live.js';

/** How often a viewer's session, the board's access and the widget are looked at again. */
const RECHECK_MS = 20_000;

/**
 * Did this come through Cloudflare (its proxy, or a tunnel to a public hostname)? Its terms
 * don't allow video there except on Enterprise plans, and it may cut the site off for it. Anyone
 * can send these headers, but all they get for it is less.
 */
export const throughCloudflare = (req: Pick<FastifyRequest, 'headers'>) =>
  Boolean(req.headers['cf-ray'] ?? req.headers['cf-connecting-ip']);

/**
 * GET /api/v1/widget-items/:board/:item/video: a widget's live video, as a WebSocket
 * (ARCHITECTURE §5.8a). The auth plugin has checked that the upgrade comes from our own origin
 * and isn't an API key. Whoever may see the board may ask; a visitor of a public board too, and
 * then the module decides, knowing that they're signed out.
 *
 * To the browser: `{type: 'start', mime, width, height}`, then binary pieces of fragmented MP4
 * (again after each `start`); `{type: 'unavailable', reason}`; `{type: 'error', message}`.
 * Nothing is read from it.
 */
export const videoRoutes: FastifyPluginAsync<AppDeps> = async (app, deps) => {
  const { hub } = deps;
  let viewers = 0;
  const guests = new Map<string, number>();

  app.get(
    '/widget-items/:board/:item/video',
    {
      websocket: true,
      config: { access: 'public' },
      schema: {
        params: z.object({
          board: z.coerce.number().int().positive(),
          item: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        }),
      },
    },
    (socket, req) => {
      const { board, item } = req.params as { board: number; item: string };
      const auth = req.auth?.state === 'ok' ? req.auth : null;
      const token = req.cookies[SESSION_COOKIE];
      const ip = req.ip;
      const tell = (msg: Record<string, unknown>) => {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
      };
      const refuse = (code: number, message: string) => {
        tell({ type: 'error', message });
        socket.close(code);
      };
      const maySee = () =>
        auth ? hub.boards.visibleTo(board, auth.user.id) : hub.boards.isPublic(board);

      if (throughCloudflare(req)) {
        tell({ type: 'unavailable', reason: 'remote' });
        return socket.close(1000);
      }
      const mine = guests.get(ip) ?? 0;
      if (viewers >= VIDEO_LIMITS.viewers || (!auth && mine >= VIDEO_LIMITS.guestViewersPerIp)) {
        return refuse(1013, 'Too many people are watching.');
      }
      viewers++;
      if (!auth) guests.set(ip, mine + 1);

      let closed = false;
      let alive = true;
      let stop: (() => void) | null = null;
      let key: string | null = null;
      const recheck = setInterval(() => {
        if (!alive) return socket.terminate();
        alive = false;
        socket.ping();
        void Promise.all([
          auth ? stillSignedIn(deps, token) : true,
          maySee(),
          hub.videoKey(board, item),
        ]).then(
          ([signedIn, visible, now]) => {
            if (!signedIn) socket.close(4401, 'signed out');
            else if (!visible) socket.close(4403, 'forbidden');
            // The browser opens a new one, for what the widget shows now.
            else if (key !== null && now !== key) socket.close(1012, 'changed');
          },
          () => {},
        );
      }, RECHECK_MS);
      socket.on('pong', () => (alive = true));
      socket.on('message', () => socket.close(1003, 'nothing to say'));
      socket.on('error', () => {});
      socket.on('close', () => {
        closed = true;
        clearInterval(recheck);
        viewers--;
        if (!auth) {
          const left = (guests.get(ip) ?? 1) - 1;
          if (left) guests.set(ip, left);
          else guests.delete(ip);
        }
        stop?.();
      });

      const begin = async () => {
        if (!(await maySee())) return refuse(4403, "That widget isn't on this board.");
        key = await hub.videoKey(board, item);
        if (closed) return;
        const actor = auth
          ? {
              type: 'user' as const,
              id: auth.user.id,
              role: auth.user.role === 'admin' ? ('admin' as const) : ('viewer' as const),
              name: auth.user.username,
            }
          : undefined;
        const end = await hub.watchVideo(board, item, actor, {
          start: (info) => tell({ type: 'start', ...info }),
          data: (chunk) => {
            if (socket.readyState === socket.OPEN) socket.send(chunk, { binary: true });
          },
          buffered: () => socket.bufferedAmount,
          end: (message) => refuse(1011, message),
        });
        if (closed) end();
        else stop = end;
      };
      begin().catch((err: unknown) => {
        const known = err instanceof ContributionError || err instanceof VideoError;
        if (!known) req.log.error({ err }, 'live video failed');
        refuse(1011, known ? err.message : 'The video could not be started.');
      });
    },
  );
};
