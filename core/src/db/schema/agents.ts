import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, serial, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { devices } from './devices.js';
import { core } from './core.js';
import type { SpeedtestSchedule } from '../../agents/speedtest.js';

/**
 * Enrolled agents (ARCHITECTURE §8). The credential is 256 random bits; only its SHA-256 is
 * stored. Revoking keeps the row (so the device page can say so) and refuses the credential.
 */
export const agents = core.table('agents', {
  /** `ag_<random>`. */
  id: text('id').primaryKey(),
  /** Shown in the UI; starts as the host name. */
  name: text('name').notNull(),
  credentialHash: text('credential_hash').notNull(),
  hostname: text('hostname'),
  os: text('os'),
  osName: text('os_name'),
  arch: text('arch'),
  version: text('version'),
  /** Service manager (`linux-systemd`, `windows-service`, …) or `docker`. */
  platform: text('platform'),
  protocol: integer('protocol'),
  container: boolean('container').notNull().default(false),
  /** Chosen on the host at install time; the agent refuses actions without it. */
  allowActions: boolean('allow_actions').notNull().default(false),
  canUpdate: boolean('can_update').notNull().default(false),
  /** The host's self-update setting (`colony-agent settings`); agents before it: on. */
  selfUpdate: boolean('self_update').notNull().default(true),
  /** The host is a domain controller: self-update and actions default to off there. */
  domainController: boolean('domain_controller').notNull().default(false),
  /**
   * Collectors the agent has: `[{name, version, actions?, auto?}]`. `auto`: its host leaves
   * turning it on to Colony.
   */
  collectors: jsonb('collectors')
    .$type<{ name: string; version: number; actions?: string[]; auto?: boolean }[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  /** The last heartbeat reading. */
  info: jsonb('info').$type<Record<string, unknown>>().notNull().default({}),
  /** Last self-update attempt: `{version, state, error?, at}`. */
  update: jsonb('update').$type<{
    version: string;
    state: string;
    error?: string;
    at: string;
  } | null>(),
  /** When the speed test runs on this host; null: the default (agents/speedtest.ts). */
  speedtest: jsonb('speedtest').$type<SpeedtestSchedule | null>(),
  /** When the last speed test came in, also a failed one. */
  speedtestAt: timestamp('speedtest_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  connectedAt: timestamp('connected_at', { withTimezone: true }),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
});

/** One-time enrollment tokens (15 minutes). Only the SHA-256 is stored. */
export const agentTokens = core.table(
  'agent_tokens',
  {
    id: serial('id').primaryKey(),
    tokenHash: text('token_hash').notNull().unique(),
    /** Link the new agent to this existing device instead of creating one. */
    deviceId: integer('device_id').references(() => devices.id, { onDelete: 'cascade' }),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    agentId: text('agent_id').references(() => agents.id, { onDelete: 'set null' }),
  },
  (t) => [index('agent_tokens_expires').on(t.expiresAt)],
);
