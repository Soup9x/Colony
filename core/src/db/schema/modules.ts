import type { Manifest } from '@colony/sdk';
import { sql } from 'drizzle-orm';
import {
  bigserial,
  check,
  index,
  jsonb,
  primaryKey,
  smallint,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { core } from './core.js';

/**
 * Installed modules. One row per module id; `version` is the active version and
 * `previousVersion` the one kept on disk for a one-step rollback.
 *
 * state: `enabled` (worker should run), `disabled`, or `pending_approval` (installed or
 * upgraded with permissions the admin hasn't approved yet; never runs in that state).
 */
export const modules = core.table(
  'modules',
  {
    id: text('id').primaryKey(),
    version: text('version').notNull(),
    previousVersion: text('previous_version'),
    state: text('state', { enum: ['enabled', 'disabled', 'pending_approval'] }).notNull(),
    source: text('source', { enum: ['registry', 'upload', 'dev'] }).notNull(),
    sha256: text('sha256').notNull(),
    manifest: jsonb('manifest').$type<Manifest>().notNull(),
    /** Permissions as approved by the admin (a manifest `permissions` object). */
    approvedPermissions: jsonb('approved_permissions').$type<Manifest['permissions']>(),
    settings: jsonb('settings').$type<Record<string, unknown>>().notNull().default({}),
    /** Pending upgrade waiting for permission approval: the version to switch to. */
    pendingVersion: text('pending_version'),
    /** Schema snapshot taken before the last upgrade, used by a manual rollback. */
    rollbackSnapshot: text('rollback_snapshot'),
    installedAt: timestamp('installed_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check('modules_id_format', sql`${t.id} ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'`)],
);

/** sdk.kv storage, scoped by module. */
export const moduleKv = core.table(
  'module_kv',
  {
    moduleId: text('module_id').notNull(),
    key: text('key').notNull(),
    value: jsonb('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.moduleId, t.key] })],
);

/** Addresses of modules that other machines send to (`sdk.inbox`); gone with their module. */
export const moduleInbox = core.table(
  'module_inbox',
  {
    id: text('id').primaryKey(),
    moduleId: text('module_id')
      .notNull()
      .references(() => modules.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastReceivedAt: timestamp('last_received_at', { withTimezone: true }),
  },
  (t) => [index('module_inbox_module').on(t.moduleId)],
);

/** Captured worker output and sdk.log entries. Trimmed by a retention job. */
export const moduleLogs = core.table(
  'module_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    moduleId: text('module_id').notNull(),
    time: timestamp('time', { withTimezone: true }).notNull().defaultNow(),
    /** 10 debug, 20 info, 30 warn, 40 error. */
    level: smallint('level').notNull(),
    message: text('message').notNull(),
    data: jsonb('data'),
  },
  (t) => [index('module_logs_module_time').on(t.moduleId, t.time.desc())],
);

/**
 * Encrypted secrets (SecretBox, `v1:` format). `owner` is `module:<id>` for sdk.secrets, or
 * `integration:<id>` later. Values are never returned to the frontend.
 */
export const secrets = core.table(
  'secrets',
  {
    owner: text('owner').notNull(),
    name: text('name').notNull(),
    value: text('value').notNull(),
    keyVersion: smallint('key_version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.owner, t.name] })],
);
