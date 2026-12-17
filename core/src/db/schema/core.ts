import { jsonb, pgSchema, text, timestamp } from 'drizzle-orm/pg-core';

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
