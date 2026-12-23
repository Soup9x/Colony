/**
 * Integrations (SPEC "Integrations", ARCHITECTURE §7.1): configured connections to services,
 * of types that modules define. Created once on the Integrations page, then bound to widgets.
 *
 * - Secret fields of the type's configSchema (`writeOnly: true` or `format: "password"`, top
 *   level) are sealed in core.secrets (owner `integration:<id>`, AAD binds owner + name) and
 *   never leave the core except to the worker of the module that defines the type.
 * - "Test connection" calls the module's `integrations.<type>.test()`; a saved integration's
 *   result is its health (`integration:<id>` in status_current), re-checked every 5 minutes.
 * - The hosts in an integration's URL fields are what `"integration"` in the module's
 *   permissions.network allows.
 */
import { integrationHosts, type Json, type JsonSchemaObject, type StatusState } from '@colony/sdk';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { and, asc, count, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { recordActivity } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import { boardItems, devices, integrations, secrets } from '../db/schema/index.js';
import type { ActorRef, ModuleManager } from '../modules/manager.js';
import type { SecretBox } from '../secrets/secretBox.js';
import type { ContributionService } from './contributions.js';
import type { EventBus } from './events.js';
import type { StatusService } from './status.js';
import { timedRegExp } from '../modules/schemaRegExp.js';

export const INTEGRATION_LIMITS = {
  perModule: 200,
  checkEveryMs: 5 * 60_000,
  checkConcurrency: 4,
} as const;

export class IntegrationError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid' | 'unavailable' | 'secret_required',
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

type Row = typeof integrations.$inferSelect;

export interface IntegrationView {
  id: number;
  type: string;
  typeName: string;
  moduleId: string;
  name: string;
  /** Non-secret fields. */
  config: Record<string, Json>;
  /** Secret fields → whether a value is stored. Values are never returned. */
  secrets: Record<string, boolean>;
  deviceId: number | null;
  /** The defining module is enabled (else the integration can't be tested or used). */
  available: boolean;
  status: { state: StatusState; reason: string | null; checkedAt: string | null };
  /** Widgets bound to it, across boards. */
  usedBy: number;
  createdAt: Date;
  updatedAt: Date;
}

/** What a widget's data provider receives about its bound integration. */
export interface IntegrationContext {
  id: number;
  type: string;
  name: string;
  config: Record<string, Json>;
  /** Only for the module that defines the type; other modules get none. */
  secrets: Record<string, string>;
  status: { state: 'up' | 'degraded' | 'down' | 'unknown'; reason: string | null };
}

export const IntegrationCreate = z.object({
  type: z.string().min(3).max(120),
  name: z.string().trim().min(1).max(100),
  config: z.record(z.string(), z.unknown()).default({}),
  deviceId: z.number().int().positive().nullish(),
});
export const IntegrationPatch = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  /** Replaces the non-secret fields. Secret fields: string = set, null = clear, absent = keep. */
  config: z.record(z.string(), z.unknown()).optional(),
  deviceId: z.number().int().positive().nullable().optional(),
});
/** Test settings before saving; with `id`, stored secrets fill in the ones not given. */
export const IntegrationDraft = z.object({
  type: z.string().min(3).max(120),
  config: z.record(z.string(), z.unknown()).default({}),
  id: z.number().int().positive().optional(),
});

/** Top-level secret fields of a config schema. */
export function secretKeys(schema: JsonSchemaObject | undefined): string[] {
  const props = (schema?.properties ?? {}) as Record<string, Record<string, unknown>>;
  return Object.entries(props)
    .filter(([, p]) => p.writeOnly === true || p.format === 'password')
    .map(([k]) => k);
}

/** Integrations one combining widget asks at most. */
const MAX_COMBINED = 20;

const ajv = new Ajv2020({ allErrors: true, strict: false, code: { regExp: timedRegExp } });
addFormats.default(ajv);

export class IntegrationService {
  /** moduleId → integration id → what its hosts follow from (with the type's current schema). */
  private saved = new Map<string, Map<number, Pick<Row, 'type' | 'config'>>>();
  /** Hosts of drafts being tested right now, per module. */
  private readonly testing = new Map<string, Map<symbol, string[]>>();
  private checking = false;

  constructor(
    private readonly db: Db,
    private readonly bus: EventBus,
    private readonly status: StatusService,
    private readonly secretBox: SecretBox,
    private readonly modules: ModuleManager,
    private readonly contributions: ContributionService,
  ) {}

  async init(): Promise<void> {
    const rows = await this.db.select().from(integrations);
    this.saved = new Map();
    for (const r of rows) this.remember(r);
  }

  /** What `"integration"` in this module's permissions.network allows right now. */
  hostsFor(moduleId: string): string[] {
    const out = new Set<string>();
    for (const r of this.saved.get(moduleId)?.values() ?? []) {
      const schema = this.typeInfo(r.type)?.schema;
      integrationHosts(r.config as Record<string, Json>, schema).forEach((x) => out.add(x));
    }
    for (const h of this.testing.get(moduleId)?.values() ?? []) h.forEach((x) => out.add(x));
    return [...out];
  }

  private remember(r: Row) {
    let m = this.saved.get(r.moduleId);
    if (!m) this.saved.set(r.moduleId, (m = new Map()));
    m.set(r.id, { type: r.type, config: r.config });
  }

  // ---- types -------------------------------------------------------------------------------

  /** A type from any installed module (enabled or not), with whether it's usable. */
  private typeInfo(key: string) {
    const dot = key.indexOf('.');
    const moduleId = key.slice(0, dot);
    const id = key.slice(dot + 1);
    const m = this.modules.list().find((x) => x.id === moduleId);
    const t = m?.manifest.integrationTypes?.find((x) => x.id === id);
    if (!m || !t) return undefined;
    return {
      key,
      moduleId,
      id,
      name: t.name,
      schema: t.configSchema,
      enabled: m.state === 'enabled',
    };
  }

  private requireType(key: string, mustBeEnabled = true) {
    const t = this.typeInfo(key);
    if (!t) throw new IntegrationError('invalid', `There's no integration type "${key}".`);
    if (mustBeEnabled && !t.enabled) {
      throw new IntegrationError('unavailable', `The ${t.moduleId} module isn't enabled.`);
    }
    return t;
  }

  // ---- reads -------------------------------------------------------------------------------

  async list(): Promise<IntegrationView[]> {
    const rows = await this.db.select().from(integrations).orderBy(asc(integrations.name));
    return this.views(rows);
  }

  async get(id: number): Promise<IntegrationView> {
    const [row] = await this.db.select().from(integrations).where(eq(integrations.id, id));
    if (!row) throw new IntegrationError('not_found', `There's no integration ${id}.`);
    return (await this.views([row]))[0]!;
  }

  private async views(rows: Row[]): Promise<IntegrationView[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const owners = ids.map((id) => `integration:${id}`);
    const stored = await this.db
      .select({ owner: secrets.owner, name: secrets.name })
      .from(secrets)
      .where(inArray(secrets.owner, owners));
    const usage = await this.db
      .select({ id: boardItems.integrationId, n: count() })
      .from(boardItems)
      .where(inArray(boardItems.integrationId, ids))
      .groupBy(boardItems.integrationId);
    const out: IntegrationView[] = [];
    for (const r of rows) {
      const t = this.typeInfo(r.type);
      const owner = `integration:${r.id}`;
      const have = new Set(stored.filter((s) => s.owner === owner).map((s) => s.name));
      const st = await this.status.get(owner);
      out.push({
        id: r.id,
        type: r.type,
        typeName: t?.name ?? r.type,
        moduleId: r.moduleId,
        name: r.name,
        config: r.config as Record<string, Json>,
        secrets: Object.fromEntries(secretKeys(t?.schema).map((k) => [k, have.has(k)])),
        deviceId: r.deviceId,
        available: Boolean(t?.enabled),
        status: {
          state: st.state,
          reason: st.reason ?? null,
          checkedAt: st.checkedAt ? new Date(st.checkedAt).toISOString() : null,
        },
        usedBy: Number(usage.find((u) => u.id === r.id)?.n ?? 0),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      });
    }
    return out;
  }

  // ---- writes ------------------------------------------------------------------------------

  /** Split posted config into plain fields and secret changes; validate the merged result. */
  private prepare(
    schema: JsonSchemaObject,
    posted: Record<string, unknown>,
    storedSecrets: Record<string, string>,
  ): { config: Record<string, Json>; secretChanges: Record<string, string | null> } {
    const keys = secretKeys(schema);
    const config: Record<string, Json> = {};
    const secretChanges: Record<string, string | null> = {};
    for (const [k, v] of Object.entries(posted)) {
      if (keys.includes(k)) {
        if (v === null || v === '') secretChanges[k] = null;
        else if (typeof v === 'string') secretChanges[k] = v;
        else throw new IntegrationError('invalid', `"${k}" must be a string.`);
      } else if (v !== undefined) {
        config[k] = v as Json;
      }
    }
    const merged: Record<string, unknown> = { ...config };
    for (const k of keys) {
      const v = k in secretChanges ? secretChanges[k] : storedSecrets[k];
      if (typeof v === 'string') merged[k] = v;
    }
    const validate = ajv.compile(schema);
    if (!validate(merged)) {
      const issues = (validate.errors ?? []).map((e) => ({
        path: e.instancePath || '/',
        message: e.message ?? 'invalid',
      }));
      throw new IntegrationError(
        'invalid',
        `The settings don't match the type: ${issues.map((i) => `${i.path} ${i.message}`).join('; ')}`,
        { issues },
      );
    }
    return { config, secretChanges };
  }

  /**
   * A stored secret goes only to the hosts it was saved for. Settings that point somewhere
   * new must bring the secret with them: otherwise changing the address (which a write-scope
   * API key can do) would hand the stored key or password to whoever runs the new address.
   * Addresses only the browser opens (`x-colony-link`) aren't among those hosts.
   */
  private requireSecretsFor(
    schema: JsonSchemaObject,
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    stored: Record<string, string>,
    secretChanges: Record<string, string | null>,
  ) {
    const had = new Set(integrationHosts(before, schema));
    const added = integrationHosts(after, schema).filter((h) => !had.has(h));
    if (!added.length) return;
    const missing = Object.keys(stored).filter((k) => !(k in secretChanges));
    if (!missing.length) return;
    throw new IntegrationError(
      'secret_required',
      `The address changed (${added.join(', ')}): enter ${missing.join(', ')} again.`,
      { fields: missing },
    );
  }

  private async checkDevice(deviceId: number | null | undefined) {
    if (deviceId == null) return;
    const [d] = await this.db
      .select({ id: devices.id })
      .from(devices)
      .where(eq(devices.id, deviceId));
    if (!d) throw new IntegrationError('invalid', `There's no device ${deviceId}.`);
  }

  async create(
    input: z.infer<typeof IntegrationCreate>,
    actor: ActorRef,
  ): Promise<IntegrationView> {
    const t = this.requireType(input.type);
    const [{ n }] = (await this.db
      .select({ n: count() })
      .from(integrations)
      .where(eq(integrations.moduleId, t.moduleId))) as [{ n: number }];
    if (Number(n) >= INTEGRATION_LIMITS.perModule) {
      throw new IntegrationError('invalid', `At most ${INTEGRATION_LIMITS.perModule} per module.`);
    }
    await this.checkDevice(input.deviceId);
    const { config, secretChanges } = this.prepare(t.schema, input.config, {});
    const row = await this.db.transaction(async (tx) => {
      const [r] = await tx
        .insert(integrations)
        .values({
          type: t.key,
          moduleId: t.moduleId,
          name: input.name,
          config,
          deviceId: input.deviceId ?? null,
        })
        .returning();
      await this.writeSecrets(tx, r!.id, secretChanges);
      return r!;
    });
    this.remember(row);
    await this.audit(actor, 'integration.create', row.id, { type: t.key, name: row.name });
    this.publish('integration.created', row);
    void this.check(row.id).catch(() => {});
    return this.get(row.id);
  }

  async update(
    id: number,
    patch: z.infer<typeof IntegrationPatch>,
    actor: ActorRef,
  ): Promise<IntegrationView> {
    const [cur] = await this.db.select().from(integrations).where(eq(integrations.id, id));
    if (!cur) throw new IntegrationError('not_found', `There's no integration ${id}.`);
    const t = this.requireType(cur.type, false);
    if (patch.deviceId !== undefined) await this.checkDevice(patch.deviceId);
    let config = cur.config as Record<string, Json>;
    let secretChanges: Record<string, string | null> = {};
    if (patch.config) {
      const stored = await this.openSecrets(id);
      ({ config, secretChanges } = this.prepare(t.schema, patch.config, stored));
      this.requireSecretsFor(
        t.schema,
        cur.config as Record<string, Json>,
        config,
        stored,
        secretChanges,
      );
    }
    const row = await this.db.transaction(async (tx) => {
      const [r] = await tx
        .update(integrations)
        .set({
          ...(patch.name ? { name: patch.name } : {}),
          ...(patch.deviceId !== undefined ? { deviceId: patch.deviceId } : {}),
          config,
          updatedAt: new Date(),
        })
        .where(eq(integrations.id, id))
        .returning();
      await this.writeSecrets(tx, id, secretChanges);
      return r!;
    });
    this.remember(row);
    await this.audit(actor, 'integration.update', id, {
      fields: Object.keys(patch),
      ...(Object.keys(secretChanges).length ? { secrets: Object.keys(secretChanges) } : {}),
    });
    this.publish('integration.updated', row);
    if (patch.config && t.enabled) void this.check(id).catch(() => {});
    return this.get(id);
  }

  async delete(id: number, actor: ActorRef): Promise<void> {
    const [row] = await this.db.delete(integrations).where(eq(integrations.id, id)).returning();
    if (!row) throw new IntegrationError('not_found', `There's no integration ${id}.`);
    await this.db.delete(secrets).where(eq(secrets.owner, `integration:${id}`));
    await this.status.clear({ subject: `integration:${id}` });
    this.saved.get(row.moduleId)?.delete(id);
    await this.audit(actor, 'integration.delete', id, { type: row.type, name: row.name });
    this.publish('integration.deleted', row);
  }

  private async writeSecrets(
    tx: Pick<Db, 'insert' | 'delete'>,
    id: number,
    changes: Record<string, string | null>,
  ) {
    const owner = `integration:${id}`;
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) {
        await tx.delete(secrets).where(and(eq(secrets.owner, owner), eq(secrets.name, name)));
      } else {
        const sealed = this.secretBox.seal(value, `${owner}:${name}`);
        await tx
          .insert(secrets)
          .values({ owner, name, value: sealed })
          .onConflictDoUpdate({
            target: [secrets.owner, secrets.name],
            set: { value: sealed, updatedAt: new Date() },
          });
      }
    }
  }

  private async openSecrets(id: number): Promise<Record<string, string>> {
    const owner = `integration:${id}`;
    const rows = await this.db.select().from(secrets).where(eq(secrets.owner, owner));
    return Object.fromEntries(
      rows.map((r) => [r.name, this.secretBox.open(r.value, `${owner}:${r.name}`)]),
    );
  }

  // ---- test and health ---------------------------------------------------------------------

  /** Ask the module whether these settings work. Hosts in them are allowed for the call. */
  private async runTest(
    moduleId: string,
    key: string,
    config: Record<string, Json>,
    secretValues: Record<string, string>,
  ): Promise<{ state: StatusState; reason: string | null }> {
    const token = Symbol('test');
    let m = this.testing.get(moduleId);
    if (!m) this.testing.set(moduleId, (m = new Map()));
    m.set(token, integrationHosts(config, this.typeInfo(key)?.schema));
    try {
      const r = await this.contributions.testIntegration(key, config, secretValues);
      const state = (['up', 'degraded', 'down', 'unknown'] as const).includes(
        r.state as StatusState,
      )
        ? (r.state as StatusState)
        : 'unknown';
      return { state, reason: r.reason?.slice(0, 500) ?? null };
    } finally {
      m.delete(token);
    }
  }

  /** Test a saved integration and record the result as its health. */
  async check(id: number, actor?: ActorRef) {
    const [row] = await this.db.select().from(integrations).where(eq(integrations.id, id));
    if (!row) throw new IntegrationError('not_found', `There's no integration ${id}.`);
    this.requireType(row.type);
    const result = await this.runTest(
      row.moduleId,
      row.type,
      row.config as Record<string, Json>,
      await this.openSecrets(id),
    );
    const changed = await this.status.set({
      subject: `integration:${id}`,
      source: 'core',
      state: result.state,
      reason: result.reason,
      ...(row.deviceId ? { parent: `device:${row.deviceId}` } : {}),
    });
    // Once per outage, so an event alert rule can cover "an integration went down".
    if (changed && result.state === 'down') {
      this.bus.publish({
        type: 'integration.down',
        source: 'core',
        subject: `integration:${id}`,
        payload: {
          id,
          name: row.name,
          type: row.type,
          moduleId: row.moduleId,
          reason: result.reason,
        },
      });
    }
    if (actor) {
      await this.audit(
        actor,
        'integration.test',
        id,
        { state: result.state },
        result.state === 'down',
      );
    }
    return result;
  }

  /** Test settings that aren't saved (the form's "Test connection"). Nothing is recorded. */
  async testDraft(input: z.infer<typeof IntegrationDraft>) {
    const t = this.requireType(input.type);
    let stored: Record<string, string> = {};
    let saved: Record<string, unknown> = {};
    if (input.id !== undefined) {
      const [row] = await this.db.select().from(integrations).where(eq(integrations.id, input.id));
      if (!row || row.type !== t.key) {
        throw new IntegrationError('not_found', `There's no ${t.name} integration ${input.id}.`);
      }
      stored = await this.openSecrets(input.id);
      saved = row.config as Record<string, Json>;
    }
    const { config, secretChanges } = this.prepare(t.schema, input.config, stored);
    this.requireSecretsFor(t.schema, saved, config, stored, secretChanges);
    const secretValues = { ...stored };
    for (const [k, v] of Object.entries(secretChanges)) {
      if (v === null) delete secretValues[k];
      else secretValues[k] = v;
    }
    return this.runTest(t.moduleId, t.key, config, secretValues);
  }

  /** The periodic health check: every integration whose module is enabled. */
  async checkAll(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const rows = await this.db
        .select({ id: integrations.id, type: integrations.type })
        .from(integrations);
      const queue = rows.filter((r) => this.typeInfo(r.type)?.enabled);
      const worker = async () => {
        for (let r = queue.shift(); r; r = queue.shift()) await this.check(r.id).catch(() => {});
      };
      await Promise.all(Array.from({ length: INTEGRATION_LIMITS.checkConcurrency }, worker));
    } finally {
      this.checking = false;
    }
  }

  // ---- for widgets ---------------------------------------------------------------------------

  /** What a widget of `moduleId` gets for its bound integration (secrets only for the owner). */
  async forWidget(id: number, moduleId: string): Promise<IntegrationContext | null> {
    const [row] = await this.db.select().from(integrations).where(eq(integrations.id, id));
    if (!row) return null;
    const st = await this.status.get(`integration:${id}`);
    return {
      id: row.id,
      type: row.type,
      name: row.name,
      config: row.config as Record<string, Json>,
      secrets: row.moduleId === moduleId ? await this.openSecrets(id) : {},
      status: { state: st.state, reason: st.reason ?? null },
    };
  }

  /** Every integration a widget accepting `types` can use, by name (combinesIntegrations). */
  async allForWidget(types: string[], moduleId: string): Promise<IntegrationContext[]> {
    if (!types.length) return [];
    const rows = await this.db
      .select({ id: integrations.id })
      .from(integrations)
      .where(types.includes('*') ? undefined : inArray(integrations.type, types))
      .orderBy(asc(integrations.name), asc(integrations.id))
      .limit(MAX_COMBINED);
    const all = await Promise.all(rows.map((r) => this.forWidget(r.id, moduleId)));
    return all.filter((x) => x !== null);
  }

  /** Is integration `id` one a widget accepting `types` may bind? */
  async bindable(id: number, types: string[]): Promise<boolean> {
    const [row] = await this.db
      .select({ type: integrations.type })
      .from(integrations)
      .where(eq(integrations.id, id));
    return Boolean(row && (types.includes('*') || types.includes(row.type)));
  }

  // ---- helpers -------------------------------------------------------------------------------

  private publish(type: string, row: Row) {
    this.bus.publish({
      type,
      source: 'core',
      subject: `integration:${row.id}`,
      payload: { id: row.id, type: row.type, moduleId: row.moduleId },
    });
  }

  private audit(
    actor: ActorRef,
    action: string,
    id: number,
    details: Record<string, unknown>,
    failed = false,
  ) {
    return recordActivity(this.db, {
      ...actor,
      action,
      subject: `integration:${id}`,
      result: failed ? 'error' : 'ok',
      details,
    });
  }
}
