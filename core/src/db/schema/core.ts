import { sql } from 'drizzle-orm';
import { check, jsonb, pgSchema, smallint, text, timestamp } from 'drizzle-orm/pg-core';

/** All core tables live in the `core` schema; modules get their own `mod_<id>` schemas. */
export const core = pgSchema('core');

/** Internal bookkeeping (e.g. last started core version), not user-facing settings. */
export const meta = core.table('meta', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Global user-facing settings (time zone, units, require2fa, ...). One row per key. */
export const settings = core.table('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * First-run state. A single row (id = 1). Until `completedAt` is set, the web wizard
 * requires the one-time setup code, whose SHA-256 is stored here; the plaintext lives
 * only in <data>/setup-code.txt (0600) and the container log.
 */
export const setupState = core.table(
  'setup_state',
  {
    id: smallint('id').primaryKey().default(1),
    codeHash: text('code_hash'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [check('setup_state_singleton', sql`${t.id} = 1`)],
);
