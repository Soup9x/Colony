import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { recordActivity, type ActivityEntry } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import { playlists } from '../db/schema/index.js';
import type { BoardService, BoardUser } from './boards.js';

/**
 * Playlists (ARCHITECTURE §7): boards that a second monitor shows one after the other, each for
 * its own time. The server only keeps the list; the page at `/play/:id` does the playing, so
 * two monitors can play the same one, each at its own place.
 */

export const PLAYLIST_LIMITS = {
  playlists: 100,
  items: 50,
  name: 60,
  /** Shorter than this and widgets hardly load before the next board. */
  minSeconds: 5,
  maxSeconds: 86_400,
};

export const PlaylistInput = z
  .object({
    name: z.string().trim().min(1).max(PLAYLIST_LIMITS.name),
    /** The same board may come back several times. */
    items: z
      .array(
        z
          .object({
            boardId: z.number().int().positive(),
            seconds: z
              .number()
              .int()
              .min(PLAYLIST_LIMITS.minSeconds)
              .max(PLAYLIST_LIMITS.maxSeconds),
          })
          .strict(),
      )
      .min(1)
      .max(PLAYLIST_LIMITS.items),
  })
  .strict();
export type PlaylistInput = z.infer<typeof PlaylistInput>;

export interface Playlist extends PlaylistInput {
  id: number;
}

export class PlaylistError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid',
    message: string,
  ) {
    super(message);
  }
}

type Actor = Pick<ActivityEntry, 'actorType' | 'actorId'>;

export class PlaylistService {
  constructor(
    private readonly db: Db,
    private readonly boards: BoardService,
  ) {}

  /** Every playlist, without the boards that were deleted since. */
  async list(): Promise<Playlist[]> {
    return this.read(new Set((await this.boards.list()).map((b) => b.id)));
  }

  /**
   * The playlists a user can play, with only the boards they may see. One without any is left
   * out: its name could tell about boards that aren't for them. Admins get those too, to fix.
   */
  async listFor(user: BoardUser): Promise<Playlist[]> {
    const all = await this.read(new Set((await this.boards.listFor(user)).map((b) => b.id)));
    return user.role === 'admin' ? all : all.filter((p) => p.items.length);
  }

  private async read(visible: Set<number>): Promise<Playlist[]> {
    const rows = await this.db.select().from(playlists).orderBy(asc(playlists.id));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      items: r.items.filter((i) => visible.has(i.boardId)),
    }));
  }

  async create(input: PlaylistInput, actor: Actor): Promise<Playlist> {
    await this.check(input);
    if ((await this.db.$count(playlists)) >= PLAYLIST_LIMITS.playlists) {
      throw new PlaylistError(
        'invalid',
        `Colony keeps at most ${PLAYLIST_LIMITS.playlists} playlists.`,
      );
    }
    const [row] = await this.db.insert(playlists).values(input).returning();
    await this.audit(actor, 'playlist.create', row!.id, input.name);
    return { id: row!.id, ...input };
  }

  async update(id: number, input: PlaylistInput, actor: Actor): Promise<Playlist> {
    await this.check(input);
    const [row] = await this.db
      .update(playlists)
      .set(input)
      .where(eq(playlists.id, id))
      .returning();
    if (!row) throw this.missing(id);
    await this.audit(actor, 'playlist.update', id, input.name);
    return { id, ...input };
  }

  async delete(id: number, actor: Actor): Promise<void> {
    const [row] = await this.db.delete(playlists).where(eq(playlists.id, id)).returning();
    if (!row) throw this.missing(id);
    await this.audit(actor, 'playlist.delete', id, row.name);
  }

  private missing(id: number) {
    return new PlaylistError('not_found', `Playlist ${id} doesn't exist.`);
  }

  private async check(input: PlaylistInput) {
    const known = new Set((await this.boards.list()).map((b) => b.id));
    if (!input.items.every((i) => known.has(i.boardId))) {
      throw new PlaylistError('invalid', 'One of these boards no longer exists.');
    }
  }

  private audit(actor: Actor, action: string, id: number, name: string) {
    return recordActivity(this.db, {
      ...actor,
      action,
      subject: `playlist:${id}`,
      result: 'ok',
      details: { name },
    });
  }
}
