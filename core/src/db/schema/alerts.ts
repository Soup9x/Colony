import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { core } from './core.js';

/**
 * Notification channels (ARCHITECTURE §5.11). Non-secret settings live in `config`; webhook
 * URLs, the ntfy token and the SMTP password are sealed in core.secrets (owner `channel:<id>`)
 * and never returned.
 */
export const notificationChannels = core.table('notification_channels', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  type: text('type', { enum: ['discord', 'teams', 'slack', 'ntfy', 'email'] }).notNull(),
  config: jsonb('config').notNull().default({}),
  /** Lowest severity this channel receives. */
  minSeverity: text('min_severity', { enum: ['info', 'warning', 'critical'] })
    .notNull()
    .default('info'),
  enabled: boolean('enabled').notNull().default(true),
  /** Gets alerts and modules' notifications for everyone. */
  alerts: boolean('alerts').notNull().default(true),
  /** The person whose own reminders (`sdk.notify` with a userId) it also gets. */
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
  lastError: text('last_error'),
  lastErrorAt: timestamp('last_error_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Maintenance windows: while one is active, notifications about the devices it covers (and
 * the devices behind them) are held back. No devices = everything.
 */
export const maintenanceWindows = core.table(
  'maintenance_windows',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    deviceIds: integer('device_ids')
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('maintenance_window_order', sql`${t.endsAt} > ${t.startsAt}`)],
);

/** Alert rules. `condition` and `scope` are validated by the alert service (zod). */
export const alertRules = core.table('alert_rules', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  kind: text('kind', { enum: ['metric', 'status', 'event'] }).notNull(),
  condition: jsonb('condition').notNull(),
  scope: jsonb('scope').notNull(),
  severity: text('severity', { enum: ['info', 'warning', 'critical'] })
    .notNull()
    .default('warning'),
  /** Channel ids; empty = every enabled channel. */
  channelIds: integer('channel_ids')
    .array()
    .notNull()
    .default(sql`'{}'::integer[]`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * One row per (rule, subject) that is pending or firing; deleted when it resolves.
 * `notified` is false when the firing notice was held back (parent down, maintenance), so
 * no recovery notice is sent for it either.
 */
export const alertStates = core.table(
  'alert_states',
  {
    ruleId: integer('rule_id')
      .notNull()
      .references(() => alertRules.id, { onDelete: 'cascade' }),
    subject: text('subject').notNull(),
    state: text('state', { enum: ['pending', 'firing'] }).notNull(),
    since: timestamp('since', { withTimezone: true }).notNull(),
    firedAt: timestamp('fired_at', { withTimezone: true }),
    value: real('value'),
    notified: boolean('notified').notNull().default(false),
    reason: text('reason'),
  },
  (t) => [primaryKey({ columns: [t.ruleId, t.subject] })],
);

/** Automations (ARCHITECTURE §5.11a). `trigger` and `steps` are validated by the service (zod). */
export const automations = core.table('automations', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  trigger: jsonb('trigger').notNull(),
  steps: jsonb('steps').notNull(),
  cooldownMin: integer('cooldown_min').notNull().default(5),
  /** An admin agreed that its actions run without asking. */
  approved: boolean('approved').notNull().default(false),
  /** What the trigger saw last (problems there, a device down); null: not looked yet. */
  seen: jsonb('seen'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const automationRuns = core.table(
  'automation_runs',
  {
    id: serial('id').primaryKey(),
    automationId: integer('automation_id')
      .notNull()
      .references(() => automations.id, { onDelete: 'cascade' }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    /** What set it off, in words. */
    cause: text('cause').notNull(),
    /** `held`: it ran too often, so it didn't run. */
    status: text('status', { enum: ['ok', 'error', 'held'] }).notNull(),
    /** One per step: what came of it. */
    results: jsonb('results').notNull(),
  },
  (t) => [index('automation_runs_automation').on(t.automationId, t.id.desc())],
);
