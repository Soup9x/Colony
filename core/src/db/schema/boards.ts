import type { Background, BoardTheme } from '../../hub/appearance.js';
import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  boolean,
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { core } from './core.js';
import { integrations } from './integrations.js';

/**
 * Dashboard boards (SPEC "Dashboard engine", ARCHITECTURE §7). A board's content (items and
 * their layouts) is saved as one document with optimistic concurrency on `revision`; every
 * change also keeps a snapshot in board_revisions so it can be restored.
 */
export const boards = core.table(
  'boards',
  {
    id: serial('id').primaryKey(),
    slug: text('slug').notNull().unique(),
    name: text('name').notNull(),
    icon: text('icon'),
    isDefault: boolean('is_default').notNull().default(false),
    /** Kiosk: readable signed out, read-only, actions hidden (Phase 3.8). */
    public: boolean('public').notNull().default(false),
    /** Only admins and the people in board_access see it (unless it's public). */
    restricted: boolean('restricted').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    revision: integer('revision').notNull().default(1),
    /** Title, favicon, columns, header, clock, which breakpoint layouts were customized. */
    options: jsonb('options').$type<Record<string, unknown>>().notNull().default({}),
    /** Theme override (Phase 3.5). */
    theme: jsonb('theme').$type<BoardTheme | null>(),
    /** Background (Phase 3.5). */
    background: jsonb('background').$type<Background | null>(),
    customCss: text('custom_css').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Exactly one default board; the index also stops two requests both setting one.
    uniqueIndex('boards_one_default')
      .on(t.isDefault)
      .where(sql`${t.isDefault}`),
  ],
);

/**
 * What an admin allowed one user on one board: see it (needed only on restricted boards) or
 * change it too. Admins need no row; they see and change every board.
 */
export const boardAccess = core.table(
  'board_access',
  {
    boardId: integer('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    level: text('level', { enum: ['view', 'edit'] }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.boardId, t.userId] }),
    index('board_access_user').on(t.userId),
    check('board_access_level', sql`${t.level} in ('view', 'edit')`),
  ],
);

/** Boards shown one after the other on a second monitor (hub/playlists.ts). */
export const playlists = core.table('playlists', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  /** In order. A board deleted since is skipped when read, so nothing has to clean up here. */
  items: jsonb('items').$type<{ boardId: number; seconds: number }[]>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const boardItems = core.table(
  'board_items',
  {
    /** Client-generated UUID, so the editor can refer to new items before saving. */
    id: text('id').notNull(),
    boardId: integer('board_id')
      .notNull()
      .references(() => boards.id, { onDelete: 'cascade' }),
    /** The section this item sits in; null = the board's top-level grid. */
    parentId: text('parent_id'),
    kind: text('kind', { enum: ['widget', 'section'] }).notNull(),
    /** `<moduleId>.<widgetId>` for widgets. */
    widget: text('widget'),
    title: text('title'),
    options: jsonb('options').$type<Record<string, unknown>>().notNull().default({}),
    appearance: jsonb('appearance').$type<Record<string, unknown>>().notNull().default({}),
    /** { lg: {x,y,w,h}, md?: ..., sm?: ... }; md/sm only once customized. */
    layout: jsonb('layout').$type<Record<string, unknown>>().notNull(),
    collapsed: boolean('collapsed').notNull().default(false),
    /** The integration a widget is bound to (its module receives config + secrets). */
    integrationId: integer('integration_id').references(() => integrations.id, {
      onDelete: 'set null',
    }),
    position: integer('position').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.boardId, t.id] }), index('board_items_widget').on(t.widget)],
);

export const boardRevisions = core.table(
  'board_revisions',
  {
    id: serial('id').primaryKey(),
    boardId: integer('board_id')
      .notNull()
      .references((): AnyPgColumn => boards.id, { onDelete: 'cascade' }),
    /** The board's revision number this snapshot had. */
    revision: integer('revision').notNull(),
    /** The whole board document (metadata + items) at that revision. */
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    actorId: text('actor_id'),
    summary: text('summary').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('board_revisions_board').on(t.boardId, t.revision.desc())],
);
