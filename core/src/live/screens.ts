/**
 * Screens (ARCHITECTURE §5.8b): browser tabs in full screen that say what they show over their
 * live socket, so a phone can change it. Nothing is stored: a screen is known while its socket
 * is open, and the tab itself carries out what it's told.
 */
import { z } from 'zod';

const Name = z.string().trim().max(60);

/** What a screen says about itself. Sent when it goes full screen and on every change. */
export const ScreenReport = z.object({
  /** Made by the tab, and kept over a reload. */
  id: z.string().regex(/^[A-Za-z0-9-]{8,64}$/),
  /** Chosen by the user; empty = none. */
  name: Name,
  browser: z.string().max(40).nullable(),
  system: z.string().max(40).nullable(),
  width: z.number().int().min(0).max(100_000),
  height: z.number().int().min(0).max(100_000),
  /** null while no board is up yet. */
  boardId: z.number().int().positive().nullable(),
  /** The playlist it plays, if any. */
  playlist: z
    .object({
      id: z.number().int().positive(),
      name: z.string().max(200),
      /** Counts from 0. */
      position: z.number().int().min(0),
      count: z.number().int().min(0),
      paused: z.boolean(),
    })
    .nullable(),
});
export type ScreenReport = z.infer<typeof ScreenReport>;

export const ScreenCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('show'), boardId: z.number().int().positive() }),
  z.object({ type: z.literal('play'), playlistId: z.number().int().positive() }),
  z.object({ type: z.enum(['pause', 'resume', 'next', 'previous']) }),
  z.object({ type: z.literal('rename'), name: Name }),
]);
export type ScreenCommand = z.infer<typeof ScreenCommand>;

/** A screen as the core knows it: its own words, plus whose session it is. */
export type Screen = ScreenReport & { userId: string };
