import { integer, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';
import { core } from './core.js';

/**
 * Checks the core runs for modules (`sdk.checks`, permission `checks`): app tiles'
 * status dots and ping times. One row per `(owner, key)`; the module sees only the result
 * (state, HTTP status, timings), never the response.
 */
export const checks = core.table(
  'checks',
  {
    /** `module:<id>`. */
    owner: text('owner').notNull(),
    /** The module's own name for it. */
    key: text('key').notNull(),
    /** http(s)://, ping://, tcp:// or dns:// (`parseCheckUrl` in the SDK). */
    url: text('url').notNull(),
    intervalSec: integer('interval_sec').notNull(),
    /** The DNS servers names are looked up at (`parseDnsServers`); null: Colony's own. */
    dnsServer: text('dns_server'),
    /** up | down | unknown */
    state: text('state', { enum: ['up', 'down', 'unknown'] })
      .notNull()
      .default('unknown'),
    httpStatus: integer('http_status'),
    /** Time to the response headers, ping reply, connection or DNS answer. */
    responseMs: integer('response_ms'),
    /** TCP connect time to the host and port (web and port checks). */
    connectMs: integer('connect_ms'),
    reason: text('reason'),
    checkedAt: timestamp('checked_at', { withTimezone: true }),
    /** Last time the module asked for it; unused checks are dropped after a day. */
    usedAt: timestamp('used_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.owner, t.key] })],
);
