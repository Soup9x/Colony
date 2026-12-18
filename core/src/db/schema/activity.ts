import { bigserial, index, jsonb, text, timestamp } from 'drizzle-orm/pg-core';
import { core } from './core.js';

/**
 * Activity log: who did what, when, and the result (SPEC: Activity log).
 * Phase 1 records sign-ins and settings changes; Phase 2 adds search and the UI.
 */
export const activityLog = core.table(
  'activity_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    time: timestamp('time', { withTimezone: true }).notNull().defaultNow(),
    actorType: text('actor_type', {
      enum: ['user', 'system', 'module', 'agent', 'anonymous', 'cli'],
    }).notNull(),
    actorId: text('actor_id'),
    /** Dotted verb, e.g. "auth.login", "settings.update". */
    action: text('action').notNull(),
    /** "<kind>:<id>", e.g. "user:…", "device:12". */
    subject: text('subject'),
    result: text('result', { enum: ['ok', 'error', 'denied'] }).notNull(),
    details: jsonb('details').notNull().default({}),
    ip: text('ip'),
  },
  (t) => [index('activity_time').on(t.time.desc()), index('activity_subject').on(t.subject)],
);
