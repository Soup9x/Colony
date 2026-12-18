import {
  bigserial,
  index,
  integer,
  jsonb,
  primaryKey,
  real,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { core } from './core.js';

/**
 * Current status per (subject, source). A subject is `<kind>:<id>` (`device:12`,
 * `module:docker`, `core`); the source is who reports it (`core`, `module:ping`), so several
 * modules can report on the same device and the device rolls up to the worst of them.
 */
export const statusCurrent = core.table(
  'status_current',
  {
    subject: text('subject').notNull(),
    source: text('source').notNull(),
    state: text('state', { enum: ['up', 'degraded', 'down', 'unknown'] }).notNull(),
    reason: text('reason'),
    /** Optional parent subject this rolls up into (e.g. a container → its device). */
    parent: text('parent'),
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull().defaultNow(),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.subject, t.source] }), index('status_parent').on(t.parent)],
);

/**
 * Colony's view of background jobs (pg-boss runs them). Kept separately so Admin → Jobs
 * can show titles, owners and progress without reading pg-boss internals.
 */
export const jobs = core.table(
  'jobs',
  {
    id: text('id').primaryKey(),
    queue: text('queue').notNull(),
    /** `core` or `module:<id>`. */
    owner: text('owner').notNull(),
    title: text('title').notNull(),
    state: text('state', {
      enum: ['queued', 'active', 'retry', 'completed', 'failed', 'cancelled'],
    }).notNull(),
    progress: real('progress'),
    message: text('message'),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    result: jsonb('result'),
    actorType: text('actor_type'),
    actorId: text('actor_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('jobs_created').on(t.createdAt.desc()),
    index('jobs_owner_state').on(t.owner, t.state),
  ],
);

/** Every action run, whatever started it (ARCHITECTURE §5.6). */
export const actionsLog = core.table(
  'actions_log',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    /** `<moduleId>.<action>`. */
    actionId: text('action_id').notNull(),
    moduleId: text('module_id').notNull(),
    target: text('target'),
    params: jsonb('params').notNull().default({}),
    state: text('state', { enum: ['pending', 'ok', 'error'] }).notNull(),
    message: text('message'),
    result: jsonb('result'),
    actorType: text('actor_type').notNull(),
    actorId: text('actor_id'),
    /** Where it was started from: api, widget, device, search, automation. */
    via: text('via').notNull().default('api'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('actions_log_started').on(t.startedAt.desc()),
    index('actions_log_action').on(t.actionId),
  ],
);
