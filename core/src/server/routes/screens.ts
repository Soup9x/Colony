import type { FastifyPluginAsyncZod } from '@fastify/type-provider-zod';
import { inArray } from 'drizzle-orm';
import { z } from 'zod';
import { users } from '../../db/schema/index.js';
import { ScreenCommand, type Screen } from '../../live/screens.js';
import type { AppDeps } from '../app.js';
import { HttpError } from '../errors.js';

/**
 * Screens: full screen boards that can be changed from elsewhere, such as a phone
 * (ARCHITECTURE §5.8b). People control the screens they're signed in on themselves; admins
 * control everyone's. A screen never shows a board its own user may not see.
 */
export const screenRoutes: FastifyPluginAsyncZod<AppDeps> = async (app, { db, hub }) => {
  type Caller = { id: string; role: string };
  const mayControl = (s: Screen, user: Caller) => user.role === 'admin' || s.userId === user.id;

  app.get('/screens', async (req) => {
    const user = req.auth!.user;
    const list = hub.live.screens().filter((s) => mayControl(s, user));
    const others = [...new Set(list.map((s) => s.userId))].filter((id) => id !== user.id);
    const names = others.length
      ? await db
          .select({ id: users.id, username: users.username })
          .from(users)
          .where(inArray(users.id, others))
      : [];
    const byId = new Map(names.map((u) => [u.id, u.username]));
    return {
      items: list.map(({ userId, ...s }) => ({
        ...s,
        /** Set when someone else is signed in on it. */
        username: userId === user.id ? null : (byId.get(userId) ?? null),
      })),
    };
  });

  app.post(
    '/screens/:id/command',
    { schema: { params: z.object({ id: z.string().max(64) }), body: ScreenCommand } },
    async (req, reply) => {
      const user = req.auth!.user;
      const gone = () => new HttpError(404, 'screen_not_found', 'That screen is no longer there.');
      const screen = hub.live.screens().find((s) => s.id === req.params.id && mayControl(s, user));
      if (!screen) throw gone();
      const command = req.body;
      if (command.type === 'show') {
        if ((await hub.boards.levelOf(command.boardId, user)) === 'none')
          throw new HttpError(404, 'board_not_found', "There's no such board.");
        if (!(await hub.boards.visibleTo(command.boardId, screen.userId)))
          throw new HttpError(
            409,
            'screen_board_hidden',
            "The person signed in on that screen can't see this board.",
          );
      }
      if (
        ['pause', 'resume', 'next', 'previous'].includes(command.type) &&
        screen.playlist === null
      )
        throw new HttpError(409, 'screen_not_playing', "That screen isn't playing a playlist.");
      if (!hub.live.tellScreen(screen, command)) throw gone();
      return reply.status(204).send();
    },
  );
};
