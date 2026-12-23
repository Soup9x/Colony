import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import {
  and,
  arrayContains,
  asc,
  eq,
  ilike,
  inArray,
  isNull,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { z } from 'zod';
import type { Json, Manifest } from '@colony/sdk';
import { recordActivity, type ActivityEntry } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import { devices, type DeviceLayout } from '../db/schema/index.js';
import type { EventBus } from './events.js';
import { timedRegExp } from '../modules/schemaRegExp.js';

/**
 * The device inventory (ARCHITECTURE §5.10). One shared list; modules attach data by device
 * id and contribute types with typed custom fields. Types aren't stored: they come from the
 * core's list and the manifests of installed modules. A device keeps its type and fields if
 * the module providing the type goes away (shown as an unknown type).
 */

export type DeviceRow = typeof devices.$inferSelect;

export interface DeviceType {
  /** `core.server` or `<moduleId>.<type>`. */
  id: string;
  name: string;
  icon: string | null;
  source: string;
  fieldsSchema: Record<string, unknown> | null;
}

export const CORE_DEVICE_TYPES: DeviceType[] = [
  ['server', 'Server', 'server'],
  ['vm', 'Virtual machine', 'layers'],
  ['nas', 'NAS', 'hard-drive'],
  ['network', 'Network device', 'network'],
  ['router', 'Router / firewall', 'router'],
  ['access-point', 'Access point', 'wifi'],
  ['desktop', 'Desktop / laptop', 'monitor'],
  ['iot', 'IoT device', 'cpu'],
  ['other', 'Other', 'box'],
].map(([id, name, icon]) => ({
  id: `core.${id}`,
  name: name!,
  icon: icon!,
  source: 'core',
  fieldsSchema: null,
}));

export class DeviceError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid' | 'cycle',
    message: string,
  ) {
    super(message);
  }
}

const Tag = z
  .string()
  .trim()
  .min(1)
  .max(40)
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} _.:-]*$/u, 'Tags use letters, digits, space and . _ : -');

export const DeviceInput = z.object({
  name: z.string().trim().min(1).max(100),
  address: z.string().trim().max(255).nullish(),
  icon: z.string().trim().max(200).nullish(),
  tags: z.array(Tag).max(30).optional(),
  parentId: z.number().int().positive().nullish(),
  typeId: z.string().max(100).nullish(),
  fields: z.record(z.string(), z.unknown()).optional(),
  notes: z.string().max(10_000).nullish(),
});
export type DeviceInput = z.infer<typeof DeviceInput>;

/** How the windows on a device's page are arranged: 12 columns, rows of 8 px. */
export const DeviceLayoutInput = z
  .record(
    z
      .string()
      .max(100)
      .regex(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/),
    z.strictObject({
      x: z.number().int().min(0).max(11),
      y: z.number().int().min(0).max(100_000),
      w: z.number().int().min(1).max(12),
      h: z.number().int().min(1).max(1000).optional(),
      hidden: z.boolean().optional(),
    }),
  )
  .refine((l) => Object.keys(l).length <= 100, 'At most 100 windows.');

export interface DeviceFilter {
  tag?: string;
  typeId?: string;
  parentId?: number | null;
  q?: string;
}

type Actor = Pick<ActivityEntry, 'actorType' | 'actorId' | 'ip'>;

export class DeviceService {
  private readonly ajv = new Ajv2020({
    strict: false,
    allErrors: true,
    useDefaults: true,
    code: { regExp: timedRegExp },
  });
  private readonly validators = new Map<string, ValidateFunction>();

  constructor(
    private readonly db: Db,
    private readonly bus: EventBus,
    private readonly manifests: () => Manifest[],
  ) {}

  types(): DeviceType[] {
    const out = [...CORE_DEVICE_TYPES];
    for (const m of this.manifests()) {
      for (const t of m.deviceTypes ?? []) {
        out.push({
          id: `${m.id}.${t.id}`,
          name: t.name,
          icon: t.icon ?? null,
          source: `module:${m.id}`,
          fieldsSchema: t.fieldsSchema ?? null,
        });
      }
    }
    return out;
  }

  list(f: DeviceFilter = {}): Promise<DeviceRow[]> {
    const conds: SQL[] = [];
    if (f.tag) conds.push(arrayContains(devices.tags, [f.tag]));
    if (f.typeId) conds.push(eq(devices.typeId, f.typeId));
    if (f.parentId === null) conds.push(isNull(devices.parentId));
    else if (f.parentId !== undefined) conds.push(eq(devices.parentId, f.parentId));
    if (f.q) {
      const like = `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      conds.push(
        or(
          ilike(devices.name, like),
          ilike(devices.address, like),
          sql`${f.q} = ANY(${devices.tags})`,
        )!,
      );
    }
    return this.db
      .select()
      .from(devices)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(asc(sql`lower(${devices.name})`), asc(devices.id));
  }

  async get(id: number): Promise<DeviceRow | undefined> {
    const [row] = await this.db.select().from(devices).where(eq(devices.id, id));
    return row;
  }

  async existing(ids: number[]): Promise<Set<number>> {
    if (!ids.length) return new Set();
    const rows = await this.db
      .select({ id: devices.id })
      .from(devices)
      .where(inArray(devices.id, ids));
    return new Set(rows.map((r) => r.id));
  }

  async create(input: DeviceInput, actor: Actor): Promise<DeviceRow> {
    const v = await this.validate(input, null);
    const [row] = await this.db.insert(devices).values(v).returning();
    await this.audit(actor, 'device.create', row!.id, { name: row!.name });
    this.bus.publish({
      type: 'device.created',
      source: 'core',
      subject: `device:${row!.id}`,
      payload: { id: row!.id, name: row!.name },
    });
    return row!;
  }

  async update(id: number, patch: Partial<DeviceInput>, actor: Actor): Promise<DeviceRow> {
    const current = await this.get(id);
    if (!current) throw new DeviceError('not_found', `Device ${id} doesn't exist.`);
    const merged: DeviceInput = {
      name: patch.name ?? current.name,
      address: patch.address !== undefined ? patch.address : current.address,
      icon: patch.icon !== undefined ? patch.icon : current.icon,
      tags: patch.tags ?? current.tags,
      parentId: patch.parentId !== undefined ? patch.parentId : current.parentId,
      typeId: patch.typeId !== undefined ? patch.typeId : current.typeId,
      // Changing type without new fields starts the new type's fields from scratch.
      fields:
        patch.fields ??
        (patch.typeId !== undefined && patch.typeId !== current.typeId ? {} : current.fields),
      notes: patch.notes !== undefined ? patch.notes : current.notes,
    };
    // A type whose module is gone can't be chosen, but a device that already has it keeps it.
    const v = await this.validate(merged, id, current.typeId);
    const [row] = await this.db
      .update(devices)
      .set({ ...v, updatedAt: new Date() })
      .where(eq(devices.id, id))
      .returning();
    const changed = Object.keys(patch).filter(
      (k) =>
        JSON.stringify(current[k as keyof DeviceRow]) !==
        JSON.stringify(row![k as keyof DeviceRow]),
    );
    if (changed.length) {
      await this.audit(actor, 'device.update', id, { changed });
      this.bus.publish({
        type: 'device.updated',
        source: 'core',
        subject: `device:${id}`,
        payload: { id, changed },
      });
    }
    return row!;
  }

  /**
   * Arrange the device's page (null: the default). Not in the activity log or an event:
   * nothing about the device itself changed.
   */
  async setLayout(id: number, layout: DeviceLayout | null): Promise<DeviceRow> {
    const [row] = await this.db
      .update(devices)
      .set({ layout })
      .where(eq(devices.id, id))
      .returning();
    if (!row) throw new DeviceError('not_found', `Device ${id} doesn't exist.`);
    return row;
  }

  /** Children are kept and move up to the top level. */
  async delete(id: number, actor: Actor): Promise<void> {
    const [row] = await this.db.delete(devices).where(eq(devices.id, id)).returning();
    if (!row) throw new DeviceError('not_found', `Device ${id} doesn't exist.`);
    await this.audit(actor, 'device.delete', id, { name: row.name });
    this.bus.publish({
      type: 'device.deleted',
      source: 'core',
      subject: `device:${id}`,
      payload: { id, name: row.name },
    });
  }

  private async validate(input: DeviceInput, id: number | null, storedTypeId?: string | null) {
    const parsed = DeviceInput.safeParse(input);
    if (!parsed.success) {
      const i = parsed.error.issues[0]!;
      throw new DeviceError('invalid', `${i.path.join('.') || 'device'}: ${i.message}`);
    }
    const d = parsed.data;
    if (d.parentId != null) {
      if (d.parentId === id) throw new DeviceError('cycle', "A device can't be its own parent.");
      // Walk up from the new parent; finding this device means a loop.
      const chain = await this.db.execute<{ id: number }>(sql`
        WITH RECURSIVE up AS (
          SELECT id, parent_id, 1 AS depth FROM core.devices WHERE id = ${d.parentId}
          UNION ALL
          SELECT p.id, p.parent_id, up.depth + 1 FROM core.devices p JOIN up ON p.id = up.parent_id WHERE up.depth < 100
        ) SELECT id FROM up`);
      if (!chain.rows.length)
        throw new DeviceError('invalid', `Parent device ${d.parentId} doesn't exist.`);
      if (id !== null && chain.rows.some((r) => r.id === id)) {
        throw new DeviceError('cycle', "That parent is inside this device; links can't loop.");
      }
    }
    let fields = (d.fields ?? {}) as Record<string, Json>;
    if (d.typeId) {
      const type = this.types().find((t) => t.id === d.typeId);
      // The stored type of a module that was uninstalled: name, notes and the rest can still
      // be edited, and its fields are kept as they are (there's no schema left to check them).
      if (!type && d.typeId !== storedTypeId)
        throw new DeviceError('invalid', `Unknown device type "${d.typeId}".`);
      if (type?.fieldsSchema) {
        let v = this.validators.get(JSON.stringify(type.fieldsSchema));
        if (!v)
          this.validators.set(
            JSON.stringify(type.fieldsSchema),
            (v = this.ajv.compile(type.fieldsSchema)),
          );
        fields = structuredClone(fields);
        if (!v(fields)) {
          const e = v.errors?.[0];
          throw new DeviceError(
            'invalid',
            `fields${e?.instancePath ?? ''} ${e?.message ?? 'are invalid'}`,
          );
        }
      }
    }
    const tags = [...new Set((d.tags ?? []).map((t) => t.toLowerCase()))];
    return {
      name: d.name,
      address: d.address ?? null,
      icon: d.icon ?? null,
      tags,
      parentId: d.parentId ?? null,
      typeId: d.typeId ?? null,
      fields,
      notes: d.notes ?? null,
    };
  }

  private audit(actor: Actor, action: string, id: number, details: Record<string, unknown>) {
    return recordActivity(this.db, {
      ...actor,
      action,
      subject: `device:${id}`,
      result: 'ok',
      details,
    });
  }
}
