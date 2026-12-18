import { boolean, integer, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth.js';
import { core } from './core.js';

/**
 * API keys (ARCHITECTURE §5.12): `colony_<id>_<secret>`; only the SHA-256 of the secret is
 * kept. A key acts as the admin who made it, limited to its scopes (read, write, actions).
 */
export const apiKeys = core.table('api_keys', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  secretHash: text('secret_hash').notNull(),
  scopes: text('scopes').array().notNull(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  lastUsedIp: text('last_used_ip'),
});

/** Incoming webhooks: `POST /api/v1/hooks/<id>` with the token → `webhook.received`. */
export const webhooks = core.table('webhooks', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  received: integer('received').notNull().default(0),
  lastReceivedAt: timestamp('last_received_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
