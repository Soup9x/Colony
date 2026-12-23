import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  index,
  integer,
  jsonb,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { agents } from './agents.js';
import { core } from './core.js';

/** By window: `core.<name>` or `<moduleId>.<section>` (web/src/app/devices/layout.ts). */
export type DeviceLayout = Record<
  string,
  { x: number; y: number; w: number; h?: number | undefined; hidden?: boolean | undefined }
>;

/**
 * The shared device inventory (SPEC "Device inventory", ARCHITECTURE §5.10). Device types
 * come from the core's built-in list and from module manifests (deviceTypes); `fields` holds
 * the type's custom fields, validated against its fieldsSchema.
 */
export const devices = core.table(
  'devices',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    address: text('address'),
    icon: text('icon'),
    tags: text('tags')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    parentId: integer('parent_id').references((): AnyPgColumn => devices.id, {
      onDelete: 'set null',
    }),
    /** The agent running on this device, if any. */
    agentId: text('agent_id')
      .unique()
      .references((): AnyPgColumn => agents.id, { onDelete: 'set null' }),
    /** `core.<type>` or `<moduleId>.<type>`. */
    typeId: text('type_id'),
    fields: jsonb('fields').$type<Record<string, unknown>>().notNull().default({}),
    notes: text('notes'),
    /** How the windows on its page are arranged; null: the default. */
    layout: jsonb('layout').$type<DeviceLayout>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('devices_parent').on(t.parentId),
    index('devices_tags').using('gin', t.tags),
    index('devices_type').on(t.typeId),
  ],
);
