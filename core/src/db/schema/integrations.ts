import { index, integer, jsonb, serial, text, timestamp } from 'drizzle-orm/pg-core';
import { core } from './core.js';
import { devices } from './devices.js';

/**
 * Configured connections to services (SPEC "Integrations"): one row per "Sonarr on
 * MH-STARR". `type` is `<moduleId>.<typeId>` from a module's manifest.integrationTypes.
 * `config` holds the non-secret fields only; secret fields (writeOnly / format password) are
 * sealed in core.secrets under owner `integration:<id>`. Health is in status_current
 * (`integration:<id>`).
 */
export const integrations = core.table(
  'integrations',
  {
    id: serial('id').primaryKey(),
    type: text('type').notNull(),
    moduleId: text('module_id').notNull(),
    name: text('name').notNull(),
    config: jsonb('config').$type<Record<string, unknown>>().notNull().default({}),
    deviceId: integer('device_id').references(() => devices.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('integrations_module').on(t.moduleId), index('integrations_device').on(t.deviceId)],
);
