import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { and, eq, like } from 'drizzle-orm';
import type pg from 'pg';
import semver from 'semver';
import { z } from 'zod';
import {
  type Actor,
  API_REVISION,
  targetsProblem,
  type AgentTarget,
  type AttentionList,
  type FormatPrefs,
  type Json,
  type Manifest,
  type ManifestPermissions,
  type StatusState,
  type WidgetIntegration,
} from '@colony/sdk';
import { RpcError } from '@colony/sdk/ipc';
import { recordActivity, type ActivityEntry } from '../activity/activity.js';
import type { AgentView } from '../agents/service.js';
import type { Db } from '../db/client.js';
import { moduleKv, moduleLogs, modules, secrets } from '../db/schema/index.js';
import type { Scheduler } from '../scheduler/scheduler.js';
import type { SecretBox } from '../secrets/secretBox.js';
import type { AllSettings, SettingsStore } from '../settings/settings.js';
import type { DeviceRow, DeviceService } from '../hub/devices.js';
import type { EventBus } from '../hub/events.js';
import type { JobService } from '../hub/jobs.js';
import { MetricError, type MetricsService } from '../hub/metrics.js';
import { CheckError, checkUrl, type CheckService } from '../hub/checks.js';
import type { NotifyService } from '../hub/notify.js';
import { SUBJECT, type StatusService } from '../hub/status.js';
import { ModuleDb } from './moduleDb.js';
import { sha256Hex, validateManifest, type ModulePackage } from './package.js';
import { addedPermissions, describePermissions, type PermissionItem } from './permissions.js';
import { onPatternSwitchedOff, timedRegExp } from './schemaRegExp.js';
import { ModuleInbox } from './inbox.js';
import { permissionError, SdkHost, type ModuleContext, type SdkHostDeps } from './sdkHost.js';
import type { PackageStore } from './store.js';
import { Supervisor, type CrashPolicy, type ModuleRunInfo } from './supervisor.js';
import type { LogEntry, WorkerSpec } from './worker.js';

/**
 * Module lifecycle (ARCHITECTURE §6.5): install → approve permissions → enable ⇄ disable →
 * upgrade (snapshot + automatic rollback) → uninstall (optional export).
 *
 * Hooks: onInstall runs once after install; onEnable whenever the module starts (enable,
 * Colony start, crash restart) and onDisable whenever it stops gracefully; onUpgrade after
 * an upgrade; onUninstall before removal.
 */

export type ModuleRow = typeof modules.$inferSelect;
export type ActorRef = Pick<ActivityEntry, 'actorType' | 'actorId'>;

export class ModuleError extends Error {
  constructor(
    readonly code:
      | 'not_installed'
      | 'already_installed'
      | 'requires_unmet'
      | 'not_approved'
      | 'downgrade'
      | 'upgrade_failed'
      | 'install_failed'
      | 'no_rollback'
      | 'invalid_settings'
      | 'busy',
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface ModuleManagerDeps {
  db: Db;
  pool: pg.Pool;
  databaseUrl: string;
  dataDir: string;
  coreVersion: string;
  safeMode: boolean;
  defaultMemoryMb: number;
  mock: boolean;
  secretBox: SecretBox;
  settings: SettingsStore;
  scheduler: Scheduler;
  store: PackageStore;
  bus: EventBus;
  status: StatusService;
  jobs: JobService;
  devices: DeviceService;
  metrics: MetricsService;
  checks: CheckService;
  notify: NotifyService;
  policy?: Partial<CrashPolicy>;
  resolver?: SdkHostDeps['resolver'];
  log: {
    info(o: object, m?: string): void;
    warn(o: object, m?: string): void;
    error(o: object, m?: string): void;
  };
}

export interface ModuleView {
  id: string;
  name: string;
  version: string;
  previousVersion: string | null;
  pendingVersion: string | null;
  state: ModuleRow['state'];
  source: ModuleRow['source'];
  manifest: Manifest;
  permissions: PermissionItem[];
  /** Permissions a pending install/upgrade asks for that aren't approved yet. */
  pendingPermissions: PermissionItem[];
  run: ModuleRunInfo;
  canRollback: boolean;
  /** Things that don't block installing but limit what the module can do. */
  warnings: string[];
  /** Current settings, without secret fields. */
  settings: Record<string, Json>;
  /** Secret settings fields → whether a value is stored. */
  secretSettings: Record<string, boolean>;
  installedAt: Date;
  updatedAt: Date;
}

const HOOK_TIMEOUT_MS = 30_000;
const LOG_LEVEL = { debug: 10, info: 20, warn: 30, error: 40 } as const;

const ajv = new Ajv2020({
  allErrors: true,
  strict: false,
  useDefaults: true,
  // The schema is the module's: its patterns run with a time limit.
  code: { regExp: timedRegExp },
});

/**
 * Settings fields that hold secrets (`writeOnly: true` or `format: "password"` at the top
 * level of settingsSchema). They're sealed in core.secrets, never stored in the settings
 * column and never returned to the browser.
 */
export function secretSettingKeys(manifest: Manifest): string[] {
  const props = (manifest.settingsSchema?.properties ?? {}) as Record<
    string,
    { writeOnly?: boolean; format?: string }
  >;
  return Object.entries(props)
    .filter(([, p]) => p && (p.writeOnly === true || p.format === 'password'))
    .map(([k]) => k);
}

const SECRET_SETTING_PREFIX = '_setting.';

function stripKeys(settings: Record<string, Json>, keys: string[]): Record<string, Json> {
  const out = { ...settings };
  for (const k of keys) delete out[k];
  return out;
}

/** Validate module settings against its settingsSchema, filling defaults. */
export function validateSettings(
  manifest: Manifest,
  input: Record<string, unknown>,
): Record<string, Json> {
  const settings = structuredClone(input);
  if (!manifest.settingsSchema) return settings as Record<string, Json>;
  const validate = ajv.compile(manifest.settingsSchema);
  if (!validate(settings)) {
    const msg = (validate.errors ?? [])
      .map((e) => `${e.instancePath || 'settings'} ${e.message ?? ''}`)
      .join('; ');
    throw new ModuleError('invalid_settings', `Invalid settings: ${msg}`, validate.errors);
  }
  return settings as Record<string, Json>;
}

export class ModuleManager {
  readonly host: SdkHost;
  readonly supervisor: Supervisor;
  readonly moduleDb: ModuleDb;
  /** What other machines send to modules (sdk.inbox). */
  readonly inbox: ModuleInbox;
  private readonly rows = new Map<string, ModuleRow>();
  private readonly locks = new Map<string, Promise<unknown>>();
  /** Modules being started by a lifecycle operation that runs its own hooks. */
  private readonly quietStart = new Set<string>();
  private prefs: FormatPrefs | null = null;
  /** Which secret settings each module has set (for the UI; values never leave the core). */
  private readonly secretSet = new Map<string, Set<string>>();
  /** Hosts of the module's integrations (set by the hub; `"integration"` in permissions.network). */
  integrationHosts: (moduleId: string) => string[] = () => [];
  widgetHosts: (moduleId: string) => string[] = () => [];
  /** Collectors (name, version) of the agents connected now (set by the hub). */
  connectedCollectors: () => { name: string; version: number }[] = () => [];
  /** The agent gateway, for sdk.agents and ctx.agents.act (set by the hub). */
  agentAccess: {
    list(): Promise<AgentView[]>;
    setTargets(moduleId: string, collector: string, targets: Record<string, AgentTarget[]>): void;
    act(
      id: string,
      collector: string,
      action: string,
      params: unknown,
    ): Promise<{ ok: boolean; error?: string; data?: unknown }>;
  } | null = null;
  /**
   * Grants for ctx.agents.act, one per running action (ActionService): runId → module. An
   * agent action is only possible while an action the user confirmed is running.
   */
  private readonly agentGrants = new Map<
    string,
    { moduleId: string; expires: number; calls: number }
  >();

  /** Let `moduleId` act on agents while one of its actions runs; revoke when it ends. */
  grantAgentActions(moduleId: string, ttlMs: number): { runId: string; revoke(): void } {
    const now = Date.now();
    for (const [k, g] of this.agentGrants) if (g.expires < now) this.agentGrants.delete(k);
    const runId = randomBytes(18).toString('base64url');
    this.agentGrants.set(runId, { moduleId, expires: now + ttlMs, calls: 0 });
    return { runId, revoke: () => void this.agentGrants.delete(runId) };
  }

  constructor(private readonly deps: ModuleManagerDeps) {
    this.moduleDb = new ModuleDb(deps.databaseUrl, deps.db, deps.pool, deps.secretBox);
    this.host = new SdkHost({
      db: deps.db,
      secretBox: deps.secretBox,
      scheduler: deps.scheduler,
      getModule: (id) => this.context(id),
      getWorker: (id) => this.supervisor.worker(id),
      onScheduleError: (id, err) =>
        this.writeLog(id, {
          level: 'error',
          msg: `Scheduled task failed: ${String((err as Error)?.message ?? err)}`,
          source: 'core',
        }),
      ...(deps.resolver ? { resolver: deps.resolver } : {}),
    });
    // sdk.db.query: runs as the module's own database role (no permission needed: it can
    // only reach its own schema).
    this.host.register(
      'db.query',
      z.object({
        sql: z.string().min(1).max(100_000),
        params: z.array(z.unknown()).max(1000).default([]),
      }),
      (ctx, p) => this.moduleDb.query(ctx.id, p.sql, p.params),
    );
    this.registerServices();
    this.registerHub();
    this.registerData();
    this.registerChecks();
    this.inbox = new ModuleInbox(deps.db, (id) =>
      this.context(id)?.permissions.inbox ? this.supervisor.worker(id) : null,
    );
    this.registerInbox();
    this.host.register(
      'notify',
      z.object({
        title: z.string().min(1).max(200),
        body: z.string().max(4000).optional(),
        severity: z.enum(['info', 'warning', 'critical']).optional(),
        subject: z.string().max(200).optional(),
        dedupKey: z.string().max(200).optional(),
        userId: z.uuid().optional(),
        link: z
          .string()
          .max(500)
          .regex(/^\/(?![/\\])/, 'Use a path in Colony, like /m/my-module.')
          .optional(),
      }),
      async (ctx, p) => {
        const r = await this.deps.notify.send(`module:${ctx.id}`, p);
        if (r.result === 'rate_limited')
          throw new RpcError('Too many notifications; slow down.', 'ERR_RATE_LIMIT');
        return { channels: r.channels };
      },
    );
    this.supervisor = new Supervisor({
      safeMode: deps.safeMode,
      ...(deps.policy ? { policy: deps.policy } : {}),
      onSdkCall: (id, method, params) => this.host.handle(id, method, params),
      onLog: (id, e) => this.writeLog(id, e),
      onState: (id, info) => {
        if (info.state !== 'running') {
          this.host.cleanup(id);
          this.dropSubscriptions(id);
        }
        this.reportRunState(id, info.state, info.reason);
        if (info.state === 'failed' || info.state === 'backoff') {
          deps.log.warn(
            { module: id, state: info.state, reason: info.reason },
            'module worker not running',
          );
        }
      },
      onStarted: async (id, worker) => {
        if (this.quietStart.has(id)) return;
        await worker.call('hook', { name: 'onEnable' }, HOOK_TIMEOUT_MS).catch((err: Error) => {
          worker.kill(`onEnable failed: ${err.message}`);
        });
      },
    });
    onPatternSwitchedOff((pattern, why) =>
      deps.log.warn(
        { pattern, why },
        "a pattern in a module's schema is too slow and was switched off; values no longer match it",
      ),
    );
    deps.settings.onChange((s) => {
      this.prefs = prefsOf(s);
      for (const id of this.rows.keys()) this.supervisor.updateInit(id, { prefs: this.prefs });
      for (const id of this.supervisor.running())
        this.supervisor.worker(id)?.notify('prefsChanged', { prefs: this.prefs });
    });
  }

  // ---- queries ---------------------------------------------------------------------------

  context(id: string): ModuleContext | undefined {
    const row = this.rows.get(id);
    if (!row) return undefined;
    const next = this.upgrading.get(id);
    return {
      id,
      version: next?.version ?? row.version,
      manifest: next?.manifest ?? row.manifest,
      permissions: next?.permissions ?? row.approvedPermissions ?? {},
      integrationHosts: this.integrationHosts(id),
      widgetHosts: this.widgetHosts(id),
    };
  }

  /** An enabled module's frontend.js, if `version` is the installed one. */
  async frontendScript(id: string, version: string): Promise<Buffer | null> {
    const row = this.rows.get(id);
    if (!row || row.version !== version || row.state !== 'enabled') return null;
    return this.deps.store.readFile(id, version, 'frontend.js').catch(() => null);
  }

  get(id: string): ModuleRow | undefined {
    return this.rows.get(id);
  }

  view(id: string): ModuleView {
    const row = this.require(id);
    const pendingManifest = row.pendingVersion ? this.pendingManifests.get(id) : undefined;
    const pending =
      row.state === 'pending_approval'
        ? describePermissions(row.manifest.permissions)
        : pendingManifest
          ? addedPermissions(row.approvedPermissions, pendingManifest.permissions)
          : [];
    return {
      id,
      name: row.manifest.name,
      version: row.version,
      previousVersion: row.previousVersion,
      pendingVersion: row.pendingVersion,
      state: row.state,
      source: row.source,
      manifest: row.manifest,
      permissions: describePermissions(row.approvedPermissions ?? {}),
      pendingPermissions: pending,
      run: this.supervisor.info(id),
      canRollback: Boolean(row.previousVersion && row.rollbackSnapshot),
      warnings: this.warnings(row.manifest),
      settings: stripKeys(row.settings as Record<string, Json>, secretSettingKeys(row.manifest)),
      secretSettings: Object.fromEntries(
        secretSettingKeys(row.manifest).map((k) => [k, this.secretSet.get(id)?.has(k) ?? false]),
      ),
      installedAt: row.installedAt,
      updatedAt: row.updatedAt,
    };
  }

  /** Module worker crashes since start (core metrics). */
  get crashCount(): number {
    return this.supervisor.totalCrashes;
  }

  list(): ModuleView[] {
    return [...this.rows.keys()].sort().map((id) => this.view(id));
  }

  /** Manifests of upgrades waiting for approval (kept in memory; re-read from the store). */
  private readonly pendingManifests = new Map<string, Manifest>();

  /**
   * Modules in the middle of an upgrade: the new version's worker is running (migrateSettings,
   * onUpgrade, onEnable) before the row is updated, and its sdk calls are checked against the
   * new manifest and the permissions it will have, not the old version's.
   */
  private readonly upgrading = new Map<
    string,
    Pick<ModuleContext, 'version' | 'manifest' | 'permissions'>
  >();

  private require(id: string): ModuleRow {
    const row = this.rows.get(id);
    if (!row) throw new ModuleError('not_installed', `Module "${id}" is not installed.`);
    return row;
  }

  /** Serialize lifecycle operations per module. */
  private async locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(id) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.locks.set(id, next);
    try {
      return await next;
    } finally {
      if (this.locks.get(id) === next) this.locks.delete(id);
    }
  }

  // ---- startup / shutdown --------------------------------------------------------------

  async init(): Promise<void> {
    this.prefs = prefsOf(await this.deps.settings.get());
    for (const row of await this.deps.db.select().from(modules)) {
      this.rows.set(row.id, row);
      await this.loadSecretSettings(row.id);
      await this.defineJobs(row);
      if (row.pendingVersion && this.deps.store.has(row.id, row.pendingVersion)) {
        const m = await this.readStoredManifest(row.id, row.pendingVersion).catch(() => null);
        if (m) this.pendingManifests.set(row.id, m);
      }
    }
    for (const row of this.rows.values()) {
      if (row.state !== 'enabled') continue;
      if (this.deps.safeMode) continue;
      try {
        await this.moduleDb.provision(row.id); // also resets the role password
        await this.startWorker(row);
      } catch (err) {
        this.deps.log.error({ module: row.id, err }, 'module failed to start');
      }
    }
  }

  async shutdown(): Promise<void> {
    await Promise.all(this.supervisor.running().map((id) => this.stopWorker(id)));
    await this.supervisor.stopAll();
    await this.moduleDb.closeAll();
  }

  // ---- workers ---------------------------------------------------------------------------

  private spec(
    row: ModuleRow,
    version = row.version,
    settings = row.settings,
    manifest = row.manifest,
  ): WorkerSpec {
    return {
      moduleId: row.id,
      version,
      packageDir: this.deps.store.dir(row.id, version),
      memoryMb: Math.min(manifest.resources?.memoryMb ?? this.deps.defaultMemoryMb, 1024),
      init: {
        settings: settings as Record<string, Json>,
        prefs: this.prefs ?? prefsOf(null),
        mock: this.deps.mock,
      },
    };
  }

  private async startWorker(
    row: ModuleRow,
    opts: {
      quiet?: boolean;
      version?: string;
      settings?: Record<string, unknown>;
      manifest?: Manifest;
    } = {},
  ) {
    if (opts.quiet) this.quietStart.add(row.id);
    try {
      const manifest = opts.manifest ?? row.manifest;
      const settings = await this.withSecrets(
        row.id,
        manifest,
        (opts.settings ?? row.settings) as Record<string, Json>,
      );
      await this.supervisor.start(this.spec(row, opts.version, settings, manifest));
    } finally {
      this.quietStart.delete(row.id);
    }
  }

  /** onDisable (best effort), then stop. */
  private async stopWorker(id: string) {
    const w = this.supervisor.worker(id);
    if (w) {
      await w.call('hook', { name: 'onDisable' }, HOOK_TIMEOUT_MS).catch((err: Error) =>
        this.writeLog(id, {
          level: 'warn',
          msg: `onDisable failed: ${err.message}`,
          source: 'core',
        }),
      );
    }
    await this.supervisor.stop(id);
  }

  private async hook(
    id: string,
    name: 'onInstall' | 'onUpgrade' | 'onUninstall' | 'onEnable',
    args?: Json,
  ) {
    const w = this.supervisor.worker(id);
    if (!w) throw new Error('Module is not running.');
    await w.call('hook', { name, ...(args !== undefined ? { args } : {}) }, HOOK_TIMEOUT_MS);
  }

  /** Give an upgraded/new worker a moment to crash before calling it healthy. */
  private async healthy(id: string, ms = 500): Promise<void> {
    await new Promise((r) => setTimeout(r, ms));
    const info = this.supervisor.info(id);
    if (info.state !== 'running') throw new Error(info.reason ?? `Module is ${info.state}.`);
  }

  // ---- secret settings ------------------------------------------------------------------

  private async loadSecretSettings(id: string) {
    const rows = await this.deps.db
      .select({ name: secrets.name })
      .from(secrets)
      .where(
        and(eq(secrets.owner, `module:${id}`), like(secrets.name, `${SECRET_SETTING_PREFIX}%`)),
      );
    this.secretSet.set(id, new Set(rows.map((r) => r.name.slice(SECRET_SETTING_PREFIX.length))));
  }

  /** Settings with the module's secret fields filled in (only ever sent to its worker). */
  private async withSecrets(
    id: string,
    manifest: Manifest,
    settings: Record<string, Json>,
  ): Promise<Record<string, Json>> {
    const keys = secretSettingKeys(manifest);
    if (!keys.length) return settings;
    const owner = `module:${id}`;
    const rows = await this.deps.db
      .select()
      .from(secrets)
      .where(and(eq(secrets.owner, owner), like(secrets.name, `${SECRET_SETTING_PREFIX}%`)));
    const out = { ...settings };
    for (const r of rows) {
      const k = r.name.slice(SECRET_SETTING_PREFIX.length);
      if (keys.includes(k)) out[k] = this.deps.secretBox.open(r.value, `${owner}:${r.name}`);
    }
    return out;
  }

  private async storeSecretSetting(id: string, key: string, value: string | null) {
    const owner = `module:${id}`;
    const name = `${SECRET_SETTING_PREFIX}${key}`;
    if (value === null) {
      await this.deps.db
        .delete(secrets)
        .where(and(eq(secrets.owner, owner), eq(secrets.name, name)));
    } else {
      const sealed = this.deps.secretBox.seal(value, `${owner}:${name}`);
      await this.deps.db
        .insert(secrets)
        .values({ owner, name, value: sealed })
        .onConflictDoUpdate({
          target: [secrets.owner, secrets.name],
          set: { value: sealed, updatedAt: new Date() },
        });
    }
    await this.loadSecretSettings(id);
  }

  // ---- status, events, jobs -------------------------------------------------------------

  /** Event subscriptions per module: subId → unsubscribe. */
  private readonly subscriptions = new Map<string, Map<string, () => void>>();

  private dropSubscriptions(id: string) {
    for (const off of this.subscriptions.get(id)?.values() ?? []) off();
    this.subscriptions.delete(id);
  }

  /** The module's own `module:<id>` subject reflects its worker (reported by the core). */
  private reportRunState(id: string, state: string, reason: string | null) {
    const map: Record<string, StatusState | undefined> = {
      running: 'up',
      backoff: 'degraded',
      failed: 'down',
    };
    const s = map[state];
    const row = this.rows.get(id);
    if (!row) return;
    const set = s
      ? this.deps.status.set({
          subject: `module:${id}`,
          source: 'core',
          state: s,
          reason: s === 'up' ? null : reason,
        })
      : row.state === 'enabled'
        ? Promise.resolve(false) // stopping for a restart/upgrade: no news yet
        : this.deps.status.clear({ subject: `module:${id}` });
    void set.catch((err: unknown) =>
      this.deps.log.error({ module: id, err }, 'status update failed'),
    );
  }

  private registerHub() {
    this.host.register(
      'status.set',
      z.object({
        state: z.enum(['up', 'degraded', 'down', 'unknown']),
        reason: z.string().max(500).nullish(),
        subject: z.string().max(200).optional(),
      }),
      async (ctx, p) => {
        const subject = p.subject ?? `module:${ctx.id}`;
        const own = `module:${ctx.id}`;
        if (
          !SUBJECT.test(subject) ||
          subject === 'core' ||
          subject === 'backup' ||
          (subject.startsWith('module:') && subject !== own)
        ) {
          throw new RpcError(`A module can't report status for "${subject}".`, 'ERR_PERMISSION');
        }
        await this.deps.status.set({
          subject,
          source: own,
          state: p.state,
          reason: p.reason ?? null,
        });
        return null;
      },
    );
    this.host.register(
      'events.publish',
      z.object({
        type: z.string().min(3).max(100),
        payload: z.unknown(),
        subject: z.string().max(200).optional(),
      }),
      (ctx, p) => {
        try {
          this.deps.bus.publish({
            type: p.type,
            source: `module:${ctx.id}`,
            payload: (p.payload ?? null) as Json,
            ...(p.subject ? { subject: p.subject } : {}),
          });
        } catch (err) {
          throw new RpcError((err as Error).message, 'ERR_INVALID');
        }
        return null;
      },
    );
    this.host.register(
      'events.subscribe',
      z.object({ subId: z.string().min(1).max(50), type: z.string().min(1).max(100) }),
      (ctx, p) => {
        const subs = this.subscriptions.get(ctx.id) ?? new Map<string, () => void>();
        if (subs.size >= 100)
          throw new RpcError('Too many event subscriptions (max 100).', 'ERR_LIMIT');
        subs.get(p.subId)?.();
        subs.set(
          p.subId,
          this.deps.bus.subscribe(p.type, (event) => {
            // A module doesn't receive its own events back.
            if (event.source === `module:${ctx.id}`) return;
            // Agent readings only for collectors it may read (permissions as approved now).
            if (event.type === 'agent.sample') {
              const c = (event.payload as { collector?: unknown } | null)?.collector;
              const allowed = this.context(ctx.id)?.permissions.agentCollectors ?? [];
              if (typeof c !== 'string' || !allowed.includes(c)) return;
            }
            this.supervisor.worker(ctx.id)?.notify('event', { subId: p.subId, event });
          }),
        );
        this.subscriptions.set(ctx.id, subs);
        return null;
      },
    );
    this.host.register(
      'jobs.enqueue',
      z.object({
        type: z.string().min(1).max(100),
        data: z.unknown(),
        delaySec: z
          .number()
          .int()
          .min(0)
          .max(7 * 86400)
          .optional(),
      }),
      async (ctx, p) => {
        const decl = ctx.manifest.jobs?.find((j) => j.id === p.type);
        if (!decl)
          throw new RpcError(`Job "${p.type}" is not declared in manifest.jobs.`, 'ERR_INVALID');
        const data = (p.data ?? null) as Json;
        if (JSON.stringify(data).length > 256 * 1024)
          throw new RpcError('Job data is larger than 256 KB.', 'ERR_LIMIT');
        return this.deps.jobs.enqueue(jobQueue(ctx.id, p.type), data, {
          title: decl.name,
          ...(p.delaySec ? { delaySec: p.delaySec } : {}),
          actor: { type: 'module', id: ctx.id },
        });
      },
    );
    this.host.register(
      'jobs.progress',
      z.object({
        jobId: z.string().max(100),
        fraction: z.number(),
        message: z.string().max(500).optional(),
      }),
      async (ctx, p) => {
        const job = await this.deps.jobs.get(p.jobId);
        if (!job || job.owner !== `module:${ctx.id}`)
          throw new RpcError("Not this module's job.", 'ERR_PERMISSION');
        await this.deps.jobs.progress(p.jobId, p.fraction, p.message);
        return null;
      },
    );
  }

  private registerInbox() {
    const needInbox = (ctx: ModuleContext) => {
      if (!ctx.permissions.inbox) throw permissionError('inbox');
    };
    this.host.register(
      'inbox.create',
      z.object({ name: z.string().trim().min(1).max(100) }),
      async (ctx, p) => {
        needInbox(ctx);
        const made = await this.inbox.create(ctx.id, p.name);
        await recordActivity(this.deps.db, {
          actorType: 'module',
          actorId: ctx.id,
          action: 'inbox.create',
          subject: `inbox:${made.id}`,
          result: 'ok',
          details: { name: made.name },
        });
        return made;
      },
    );
    this.host.register('inbox.list', z.object({}), (ctx) => {
      needInbox(ctx);
      return this.inbox.list(ctx.id);
    });
    this.host.register('inbox.remove', z.object({ id: z.string().max(64) }), async (ctx, p) => {
      needInbox(ctx);
      await this.inbox.remove(ctx.id, p.id);
      await recordActivity(this.deps.db, {
        actorType: 'module',
        actorId: ctx.id,
        action: 'inbox.remove',
        subject: `inbox:${p.id}`,
        result: 'ok',
      });
      return null;
    });
  }

  /** What needs attention, over every module; the hub sets it. */
  attention: (() => Promise<AttentionList>) | null = null;
  /** The integrations of a module's own types, with their settings; the hub sets it. */
  integrationsOf: (moduleId: string, types: string[]) => Promise<WidgetIntegration[]> =
    async () => [];

  private registerData() {
    this.host.register('attention.list', z.object({}), async (ctx) => {
      if (!ctx.permissions.attention) throw permissionError('attention');
      if (!this.attention) throw new RpcError('Not available yet.', 'ERR_UNAVAILABLE');
      return this.attention();
    });
    const needDevices = (ctx: ModuleContext) => {
      if (!ctx.permissions.devices) throw permissionError('devices: read');
    };
    const toSdk = (d: DeviceRow) => ({
      id: d.id,
      name: d.name,
      address: d.address,
      icon: d.icon,
      tags: d.tags,
      parentId: d.parentId,
      typeId: d.typeId,
      fields: d.fields as Record<string, Json>,
    });
    const agentAccess = () => {
      if (!this.agentAccess) throw new RpcError('Agents are not available.', 'ERR_UNAVAILABLE');
      return this.agentAccess;
    };
    this.host.register('agents.list', z.object({}), async (ctx) => {
      const allowed = ctx.permissions.agentCollectors ?? [];
      if (!allowed.length) throw permissionError('agents (permissions.agentCollectors)');
      return (await agentAccess().list())
        .filter((a) => !a.revokedAt)
        .map((a) => ({
          id: a.id,
          name: a.name,
          hostname: a.hostname,
          os: a.os,
          online: a.online,
          lastSeenAt: a.lastSeenAt,
          allowActions: a.allowActions,
          deviceId: a.deviceId,
          collectors: a.collectors.map((c) => c.name).filter((n) => allowed.includes(n)),
          targets: Object.fromEntries(
            Object.entries(a.targets).filter(([name]) => allowed.includes(name)),
          ),
        }));
    });
    this.host.register(
      'agents.setTargets',
      z.object({
        collector: z.string().max(32),
        targets: z.record(z.string().max(64), z.unknown()),
      }),
      (ctx, p) => {
        if (!(ctx.permissions.agentCollectors ?? []).includes(p.collector))
          throw permissionError(`collector "${p.collector}" is not in permissions.agentCollectors`);
        const problem = targetsProblem(p.collector, p.targets);
        if (problem) throw new RpcError(problem, 'ERR_INVALID');
        agentAccess().setTargets(ctx.id, p.collector, p.targets as Record<string, AgentTarget[]>);
        return null;
      },
    );
    this.host.register(
      'agents.act',
      z.object({
        runId: z.string().min(1).max(100),
        agentId: z.string().min(1).max(100),
        collector: z.string().regex(/^[a-z][a-z0-9-]*$/),
        action: z.string().regex(/^[a-z][a-z0-9-]*$/),
        params: z.unknown(),
      }),
      async (ctx, p) => {
        const grant = this.agentGrants.get(p.runId);
        if (!grant || grant.moduleId !== ctx.id || grant.expires < Date.now())
          throw permissionError('agents.act outside a running action');
        if (++grant.calls > 20)
          throw new RpcError('Too many agent actions in one run (max 20).', 'ERR_LIMIT');
        if (!ctx.permissions.actions) throw permissionError('actions');
        if (!(ctx.permissions.agentCollectors ?? []).includes(p.collector))
          throw permissionError(`collector "${p.collector}" is not in permissions.agentCollectors`);
        if (JSON.stringify(p.params ?? null).length > 16 * 1024)
          throw new RpcError('Parameters are too large.', 'ERR_INVALID');
        const access = agentAccess();
        const agent = (await access.list()).find((a) => a.id === p.agentId && !a.revokedAt);
        if (!agent) throw new RpcError(`There's no agent ${p.agentId}.`, 'ERR_NOT_FOUND');
        if (!agent.online) throw new RpcError(`${agent.name} is offline.`, 'ERR_UNAVAILABLE');
        if (!agent.allowActions)
          throw new RpcError(
            `${agent.name} doesn't allow actions (it was installed without --allow-actions).`,
            'ERR_PERMISSION',
          );
        const col = agent.collectors.find((c) => c.name === p.collector);
        if (!col?.actions?.includes(p.action))
          throw new RpcError(
            `${agent.name} has no ${p.collector} action "${p.action}" (agent too old?).`,
            'ERR_UNAVAILABLE',
          );
        this.deps.log.info(
          { module: ctx.id, agent: agent.id, collector: p.collector, action: p.action },
          'module action on an agent',
        );
        const r = await access.act(agent.id, p.collector, p.action, p.params ?? null);
        if (!r.ok) throw new RpcError(r.error ?? 'The agent refused.', 'ERR_AGENT');
        return (r.data ?? null) as Json;
      },
    );
    this.host.register(
      'devices.list',
      z.object({
        filter: z
          .object({ tag: z.string().max(40).optional(), typeId: z.string().max(100).optional() })
          .nullish(),
      }),
      async (ctx, p) => {
        needDevices(ctx);
        return (await this.deps.devices.list(p.filter ?? {})).map(toSdk);
      },
    );
    this.host.register('devices.get', z.object({ id: z.number().int() }), async (ctx, p) => {
      needDevices(ctx);
      const d = await this.deps.devices.get(p.id);
      return d ? toSdk(d) : null;
    });
    const wrap = async <T>(fn: () => Promise<T>) => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof MetricError) throw new RpcError(err.message, 'ERR_INVALID');
        throw err;
      }
    };
    this.host.register(
      'metrics.write',
      z.object({ samples: z.array(z.any()).max(1000) }),
      (ctx, p) =>
        wrap(async () => {
          await this.deps.metrics.write(ctx.id, p.samples);
          return null;
        }),
    );
    this.host.register(
      'metrics.query',
      z.object({
        key: z.string().max(100),
        deviceId: z.number().int().optional(),
        from: z.string().max(40),
        to: z.string().max(40).optional(),
        resolution: z.enum(['raw', '5m', '1h']).optional(),
        agg: z.enum(['avg', 'min', 'max', 'last']).optional(),
        module: z.string().max(40).optional(),
        tags: z.record(z.string(), z.string()).optional(),
      }),
      (ctx, p) =>
        wrap(() => {
          const { module, ...q } = p;
          return this.deps.metrics.query({
            ...q,
            ...(module === '*' ? {} : { module: module ?? ctx.id }),
          } as never);
        }),
    );
  }

  /** sdk.checks: checks the core runs (permission `checks`); results only. */
  private registerChecks() {
    const need = (ctx: ModuleContext) => {
      if (!ctx.permissions.checks) throw permissionError('checks');
    };
    const key = z.string().min(1).max(100);
    const wrap = async <T>(fn: () => Promise<T>) => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof CheckError)
          throw new RpcError(err.message, err.code === 'limit' ? 'ERR_LIMIT' : 'ERR_INVALID');
        throw err;
      }
    };
    const check = z.object({
      key,
      url: z.string().max(2000),
      intervalSec: z.number().int().optional(),
    });
    // `http` takes web addresses only; `watch` also ping, tcp and dns.
    for (const [method, webOnly] of [
      ['checks.http', true],
      ['checks.watch', false],
    ] as const) {
      const input = webOnly ? check : check.extend({ dnsServer: z.string().max(300).optional() });
      this.host.register(method, input, (ctx, p) => {
        need(ctx);
        return wrap(async () =>
          this.deps.checks.ensure(ctx.id, p.key, {
            url: checkUrl(p.url, webOnly),
            ...(p.intervalSec ? { intervalSec: p.intervalSec } : {}),
            ...('dnsServer' in p && typeof p.dnsServer === 'string'
              ? { dnsServer: p.dnsServer }
              : {}),
          }),
        );
      });
    }
    this.host.register('checks.run', z.object({ key }), async (ctx, p) => {
      need(ctx);
      return this.deps.checks.runNow(ctx.id, p.key);
    });
    this.host.register('checks.get', z.object({ key }), async (ctx, p) => {
      need(ctx);
      return this.deps.checks.get(ctx.id, p.key);
    });
    this.host.register('checks.list', z.object({}).nullish(), async (ctx) => {
      need(ctx);
      return this.deps.checks.list(ctx.id);
    });
    this.host.register('checks.remove', z.object({ key }), async (ctx, p) => {
      need(ctx);
      await this.deps.checks.remove(ctx.id, p.key);
      return null;
    });
  }

  /** (Re)declare a module's job queues; jobs run in its worker. */
  private async defineJobs(row: ModuleRow, previous?: Manifest) {
    for (const j of previous?.jobs ?? []) {
      if (!row.manifest.jobs?.some((n) => n.id === j.id))
        await this.deps.jobs.undefine(jobQueue(row.id, j.id));
    }
    for (const j of row.manifest.jobs ?? []) {
      await this.deps.jobs.define(
        jobQueue(row.id, j.id),
        {
          owner: `module:${row.id}`,
          title: j.name,
          ...(j.retries !== undefined ? { retries: j.retries } : {}),
          ...(j.timeoutSec ? { timeoutSec: j.timeoutSec } : {}),
        },
        async (data, ctx) => {
          const worker = this.supervisor.worker(row.id);
          if (!worker)
            throw new Error(`${row.manifest.name} isn't running; the job will be retried.`);
          const timeoutMs = (j.timeoutSec ?? 600) * 1000;
          return worker.call('job', { id: j.id, jobId: ctx.jobId, data }, timeoutMs);
        },
      );
    }
  }

  private async undefineJobs(m: Manifest) {
    for (const j of m.jobs ?? []) await this.deps.jobs.undefine(jobQueue(m.id, j.id));
  }

  // ---- requirements ----------------------------------------------------------------------

  /**
   * Soft requirements: consumed services nobody provides yet, and agent collectors (which
   * only exist on agents). The module installs and runs; affected features report degraded.
   */
  warnings(m: Pick<Manifest, 'id' | 'consumes' | 'requires'>): string[] {
    const out: string[] = [];
    for (const ref of m.consumes ?? []) {
      if (!this.findProvider(ref, m.id))
        out.push(`Uses the "${ref}" service, which no installed module provides yet.`);
    }
    const connected = this.connectedCollectors();
    for (const [c, range] of Object.entries(m.requires?.collectors ?? {})) {
      // Only while no connected agent has a version of it that fits.
      if (connected.some((x) => x.name === c && semver.satisfies(`${x.version}.0.0`, range)))
        continue;
      out.push(
        `Needs the "${c}" collector (${range}) on an agent; it has data once an agent with it connects.`,
      );
    }
    return out;
  }

  /** An installed, enabled module providing a version of `ref` ("name@^1", "name@1", "name"). */
  findProvider(ref: string, except?: string): string | null {
    const [name, range = '*'] = ref.split('@');
    const want = /^\d+$/.test(range) ? `^${range}` : range;
    for (const row of this.rows.values()) {
      if (row.id === except || row.state !== 'enabled') continue;
      for (const p of row.manifest.provides ?? []) {
        const [pname, major] = p.split('@');
        if (pname === name && semver.satisfies(`${major}.0.0`, want)) return row.id;
      }
    }
    return null;
  }

  /** sdk.services.call: only services the caller declared in `consumes`. */
  private registerServices() {
    this.host.register(
      'services.call',
      z.object({
        ref: z.string().min(1).max(100),
        method: z.string().min(1).max(100),
        args: z.unknown(),
      }),
      async (ctx, p) => {
        const [name] = p.ref.split('@');
        const declared = (ctx.manifest.consumes ?? []).some((c) => c.split('@')[0] === name);
        if (!declared) {
          throw new RpcError(
            `This module doesn't declare "${name}" in manifest.consumes.`,
            'ERR_PERMISSION',
          );
        }
        return this.callService(
          p.ref,
          p.method,
          (p.args ?? null) as Json,
          { type: 'system', id: `module:${ctx.id}` },
          30_000,
          ctx.id,
        );
      },
    );
  }

  /** Call a service some module provides, for a module (`except`: not its own) or a person. */
  async callService(
    ref: string,
    method: string,
    args: Json,
    actor: Actor,
    timeoutMs: number,
    except?: string,
  ): Promise<unknown> {
    const providerId = this.findProvider(ref, except);
    const worker = providerId ? this.supervisor.worker(providerId) : null;
    if (!providerId || !worker) {
      throw new RpcError(
        providerId
          ? `The module providing "${ref}" (${providerId}) isn't running right now.`
          : `No installed module provides "${ref}".`,
        'ERR_NO_PROVIDER',
      );
    }
    const types = (this.get(providerId)?.manifest.integrationTypes ?? []).map(
      (t) => `${providerId}.${t.id}`,
    );
    const integrations = types.length ? await this.integrationsOf(providerId, types) : [];
    return worker.call(
      'service',
      { name: ref.split('@')[0]!, method, args, actor, integrations },
      timeoutMs,
    );
  }

  /** Reasons a manifest can't be installed here, in plain language. Empty = OK. */
  unmetRequirements(m: Pick<Manifest, 'requires'>): string[] {
    const out: string[] = [];
    const revision = m.requires?.apiRevision ?? 1;
    if (revision > API_REVISION) {
      out.push(
        `Needs a newer Colony (module API revision ${revision}; this one has ${API_REVISION}). Update Colony first.`,
      );
    }
    const core = m.requires?.core;
    if (
      core &&
      !semver.satisfies(semver.coerce(this.deps.coreVersion) ?? '0.0.0', core, {
        includePrerelease: true,
      })
    ) {
      out.push(`Needs Colony ${core}; this is Colony ${this.deps.coreVersion}.`);
    }
    for (const [dep, range] of Object.entries(m.requires?.modules ?? {})) {
      const row = this.rows.get(dep);
      if (!row) out.push(`Needs the "${dep}" module (${range}). Install it first.`);
      else if (!semver.satisfies(row.version, range)) {
        out.push(`Needs "${dep}" ${range}; version ${row.version} is installed.`);
      }
    }
    return out;
  }

  private checkRequirements(m: Manifest) {
    const unmet = this.unmetRequirements(m);
    if (unmet.length) throw new ModuleError('requires_unmet', unmet.join(' '), unmet);
  }

  // ---- install ---------------------------------------------------------------------------

  async install(
    pkg: ModulePackage,
    opts: { source: ModuleRow['source']; approve: boolean; actor: ActorRef },
  ): Promise<ModuleView> {
    const m = pkg.manifest;
    return this.locked(m.id, async () => {
      if (this.rows.has(m.id)) {
        throw new ModuleError(
          'already_installed',
          `Module "${m.id}" is already installed; upgrade it instead.`,
        );
      }
      this.checkRequirements(m);
      const needsApproval = describePermissions(m.permissions).length > 0;
      const approved = !needsApproval || opts.approve;
      let settings: Record<string, Json>;
      try {
        settings = validateSettings(m, {});
      } catch {
        settings = {}; // required settings without defaults: the admin fills them in later
      }
      settings = stripKeys(settings, secretSettingKeys(m));

      await this.deps.store.write(pkg);
      try {
        // The empty schema and role are Colony's own doing. The module's migrations are its
        // code: they wait, like its backend, until the admin has approved it.
        await this.moduleDb.provision(m.id);
        if (approved) await this.moduleDb.migrate(m.id, migrationsOf(pkg));
        const [row] = await this.deps.db
          .insert(modules)
          .values({
            id: m.id,
            version: m.version,
            state: approved ? 'disabled' : 'pending_approval',
            source: opts.source,
            sha256: pkg.sha256,
            manifest: m,
            approvedPermissions: approved ? (m.permissions ?? {}) : null,
            settings,
          })
          .returning();
        this.rows.set(m.id, row!);
        await this.defineJobs(row!);
        if (approved) await this.firstStart(m.id);
      } catch (err) {
        await this.purge(m.id).catch(() => {});
        await this.audit(opts.actor, 'module.install', m.id, 'error', {
          version: m.version,
          error: (err as Error).message,
        });
        if (err instanceof ModuleError) throw err;
        throw new ModuleError(
          'install_failed',
          `Installing ${m.name} failed: ${(err as Error).message}`,
        );
      }
      await this.audit(opts.actor, 'module.install', m.id, 'ok', {
        version: m.version,
        source: opts.source,
        approved,
      });
      return this.view(m.id);
    });
  }

  /** onInstall once, then enable (onEnable). A failing onInstall undoes the install. */
  private async firstStart(id: string) {
    const row = this.require(id);
    await this.startWorker(row, { quiet: true });
    await this.hook(id, 'onInstall');
    await this.hook(id, 'onEnable');
    await this.healthy(id, 100);
    await this.setRow(id, { state: 'enabled' });
  }

  /** Approve a pending install or upgrade (exactly the permissions it asks for). */
  async approve(id: string, actor: ActorRef): Promise<ModuleView> {
    return this.locked(id, async () => {
      const row = this.require(id);
      if (row.state === 'pending_approval') {
        // Held back at install. A migration that fails leaves the module waiting for approval.
        try {
          const pkg = await this.readStoredPackage(id, row.version);
          await this.moduleDb.provision(id);
          await this.moduleDb.migrate(id, migrationsOf(pkg));
        } catch (err) {
          await this.audit(actor, 'module.approve', id, 'error', {
            version: row.version,
            error: (err as Error).message,
          });
          throw new ModuleError(
            'install_failed',
            `Setting up ${row.manifest.name} failed: ${(err as Error).message}`,
          );
        }
        await this.setRow(id, {
          approvedPermissions: row.manifest.permissions ?? {},
          state: 'disabled',
        });
        await this.audit(actor, 'module.approve', id, 'ok', {
          version: row.version,
          permissions: describePermissions(row.manifest.permissions).map((p) => p.key),
        });
        try {
          await this.firstStart(id);
        } catch (err) {
          await this.supervisor.stop(id);
          throw new ModuleError(
            'install_failed',
            `Starting ${row.manifest.name} failed: ${(err as Error).message}`,
          );
        }
        return this.view(id);
      }
      if (row.pendingVersion) {
        const pkg = await this.readStoredPackage(id, row.pendingVersion);
        await this.audit(actor, 'module.approve', id, 'ok', { version: row.pendingVersion });
        await this.performUpgrade(row, pkg, { approve: true, actor, source: row.source });
        return this.view(id);
      }
      return this.view(id);
    });
  }

  // ---- enable / disable / restart --------------------------------------------------------

  async enable(id: string, actor: ActorRef): Promise<ModuleView> {
    return this.locked(id, async () => {
      const row = this.require(id);
      if (row.state === 'pending_approval') {
        throw new ModuleError(
          'not_approved',
          "Approve the module's permissions before enabling it.",
        );
      }
      await this.setRow(id, { state: 'enabled' });
      await this.moduleDb.provision(id);
      try {
        await this.startWorker(this.require(id));
      } catch (err) {
        await this.audit(actor, 'module.enable', id, 'error', { error: (err as Error).message });
        throw new ModuleError(
          'install_failed',
          `${row.manifest.name} didn't start: ${(err as Error).message}`,
        );
      }
      await this.audit(actor, 'module.enable', id, 'ok');
      return this.view(id);
    });
  }

  async disable(id: string, actor: ActorRef): Promise<ModuleView> {
    return this.locked(id, async () => {
      this.require(id);
      await this.stopWorker(id);
      await this.supervisor.stop(id, 'Disabled.');
      await this.setRow(id, { state: 'disabled' });
      await this.deps.status.clear({ subject: `module:${id}` });
      await this.deps.status.clear({ source: `module:${id}` });
      await this.audit(actor, 'module.disable', id, 'ok');
      return this.view(id);
    });
  }

  /** Manual restart, also the way out of the `failed` state. */
  async restart(id: string, actor: ActorRef): Promise<ModuleView> {
    return this.locked(id, async () => {
      const row = this.require(id);
      if (row.state !== 'enabled')
        throw new ModuleError('not_approved', 'Only enabled modules can be restarted.');
      await this.stopWorker(id);
      await this.moduleDb.provision(id);
      await this.startWorker(row).catch(() => {});
      await this.audit(
        actor,
        'module.restart',
        id,
        this.supervisor.info(id).state === 'running' ? 'ok' : 'error',
      );
      return this.view(id);
    });
  }

  // ---- settings --------------------------------------------------------------------------

  async updateSettings(
    id: string,
    input: Record<string, unknown>,
    actor: ActorRef,
  ): Promise<ModuleView> {
    return this.locked(id, async () => {
      const row = this.require(id);
      const secretKeys = secretSettingKeys(row.manifest);
      // Secret fields: a string sets it, null clears it, leaving it out keeps the stored value.
      const current = await this.withSecrets(id, row.manifest, {});
      const merged: Record<string, unknown> = { ...input };
      const changes: Record<string, string | null> = {};
      for (const k of secretKeys) {
        const v = input[k];
        if (v === undefined || v === '') {
          if (current[k] !== undefined) merged[k] = current[k];
          else delete merged[k];
        } else if (v === null) {
          delete merged[k];
          changes[k] = null;
        } else if (typeof v === 'string') {
          changes[k] = v;
        }
      }
      const full = validateSettings(row.manifest, merged);
      const settings = stripKeys(full, secretKeys);
      for (const [k, v] of Object.entries(changes)) await this.storeSecretSetting(id, k, v);
      await this.setRow(id, { settings });
      // Also for the next crash restart, which reuses what the worker was started with.
      this.supervisor.updateInit(id, { settings: full });
      this.supervisor.worker(id)?.notify('settingsChanged', { settings: full });
      await this.audit(actor, 'module.settings', id, 'ok', { keys: Object.keys(input) });
      return this.view(id);
    });
  }

  // ---- upgrade / rollback ----------------------------------------------------------------

  async upgrade(
    pkg: ModulePackage,
    opts: { source: ModuleRow['source']; approve: boolean; actor: ActorRef },
  ): Promise<ModuleView> {
    const id = pkg.manifest.id;
    return this.locked(id, async () => {
      const row = this.require(id);
      const to = pkg.manifest.version;
      const sameDevBuild = opts.source === 'dev' && to === row.version && pkg.sha256 !== row.sha256;
      if (!sameDevBuild && !semver.gt(to, row.version)) {
        throw new ModuleError(
          'downgrade',
          `${row.manifest.name} ${to} is not newer than the installed ${row.version}. Use rollback to go back.`,
        );
      }
      this.checkRequirements(pkg.manifest);
      await this.deps.store.write(pkg);
      const added = addedPermissions(row.approvedPermissions, pkg.manifest.permissions);
      if (added.length && !opts.approve) {
        await this.setRow(id, { pendingVersion: to });
        this.pendingManifests.set(id, pkg.manifest);
        await this.audit(opts.actor, 'module.upgrade', id, 'ok', {
          to,
          waitingForApproval: added.map((a) => a.key),
        });
        return this.view(id);
      }
      await this.performUpgrade(row, pkg, opts);
      return this.view(id);
    });
  }

  private async performUpgrade(
    row: ModuleRow,
    pkg: ModulePackage,
    opts: { approve: boolean; actor: ActorRef; source: ModuleRow['source'] },
  ) {
    const id = row.id;
    const from = row.version;
    const to = pkg.manifest.version;
    const wasEnabled = row.state === 'enabled';
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const snapshot = join(
      this.deps.dataDir,
      'modules',
      id,
      '.snapshots',
      `${stamp}-${from}-to-${to}.dump`,
    );
    let step = 'snapshot';
    try {
      await this.moduleDb.snapshot(id, snapshot);
      await writeFile(
        `${snapshot}.json`,
        JSON.stringify({
          version: from,
          sha256: row.sha256,
          manifest: row.manifest,
          settings: row.settings,
          approvedPermissions: row.approvedPermissions,
          source: row.source,
        }),
      );
      step = 'stop';
      await this.stopWorker(id);
      step = 'migrations';
      await this.moduleDb.provision(id);
      await this.moduleDb.migrate(id, migrationsOf(pkg));
      step = 'start';
      this.upgrading.set(id, {
        version: to,
        manifest: pkg.manifest,
        // Only what the admin approved: `upgrade` holds a version that asks for more.
        permissions: opts.approve
          ? (pkg.manifest.permissions ?? {})
          : (row.approvedPermissions ?? {}),
      });
      await this.startWorker(row, {
        quiet: true,
        version: to,
        settings: row.settings,
        manifest: pkg.manifest,
      });
      step = 'migrateSettings';
      const w = this.supervisor.worker(id)!;
      let settings = row.settings as Record<string, Json>;
      if (w.capabilities?.migrateSettings) {
        settings = (await w.call(
          'migrateSettings',
          { from, to, settings },
          HOOK_TIMEOUT_MS,
        )) as Record<string, Json>;
      }
      try {
        settings = validateSettings(pkg.manifest, settings);
      } catch {
        /* keep what we have; the admin can fix settings in the UI */
      }
      settings = stripKeys(settings, secretSettingKeys(pkg.manifest));
      const full = await this.withSecrets(id, pkg.manifest, settings);
      this.supervisor.updateInit(id, { settings: full });
      w.notify('settingsChanged', { settings: full });
      step = 'onUpgrade';
      await this.hook(id, 'onUpgrade', { from, to });
      if (wasEnabled) {
        step = 'onEnable';
        await this.hook(id, 'onEnable');
      }
      step = 'health check';
      await this.healthy(id);
      if (!wasEnabled) await this.supervisor.stop(id, 'Disabled.');

      await this.setRow(id, {
        version: to,
        previousVersion: from,
        pendingVersion: null,
        sha256: pkg.sha256,
        manifest: pkg.manifest,
        settings,
        source: opts.source,
        rollbackSnapshot: snapshot,
        ...(opts.approve ? { approvedPermissions: pkg.manifest.permissions ?? {} } : {}),
      });
      this.upgrading.delete(id);
      this.pendingManifests.delete(id);
      await this.defineJobs(this.require(id), row.manifest);
      await this.deps.store.prune(id, [to, from]);
      await this.pruneSnapshots(id, snapshot);
      await this.audit(opts.actor, 'module.upgrade', id, 'ok', { from, to });
    } catch (err) {
      const reason = `${step}: ${(err as Error).message}`;
      this.deps.log.error(
        { module: id, from, to, step, err },
        'module upgrade failed; rolling back',
      );
      await this.supervisor.stop(id, 'Upgrade failed.').catch(() => {});
      this.upgrading.delete(id);
      // Nothing was changed before the worker stopped, so there is nothing to put back then.
      const touched = step !== 'snapshot' && step !== 'stop';
      const restoreError = touched
        ? await this.moduleDb.restore(id, snapshot).then(
            () => null,
            (e: Error) => {
              this.deps.log.error(
                { module: id, snapshot, err: e },
                'restoring the pre-upgrade snapshot failed',
              );
              return e.message;
            },
          )
        : null;
      await this.setRow(id, { pendingVersion: null });
      this.pendingManifests.delete(id);
      // With its data in an unknown state the old version stays stopped: starting it could
      // make things worse. The admin restarts it after putting the data right.
      let started = false;
      if (wasEnabled && restoreError === null) {
        await this.moduleDb.provision(id).catch(() => {});
        started = await this.startWorker(this.require(id)).then(
          () => true,
          () => false,
        );
      }
      await this.deps.store.prune(id, [from, row.previousVersion]);
      await this.audit(opts.actor, 'module.upgrade', id, 'error', {
        from,
        to,
        step,
        error: (err as Error).message,
        dataRestored: touched ? restoreError === null : null,
        ...(restoreError !== null ? { restoreError, snapshot } : {}),
      });
      throw new ModuleError(
        'upgrade_failed',
        `Upgrading ${row.manifest.name} to ${to} failed at ${reason}. ${upgradeOutcome({
          name: row.manifest.name,
          from,
          touched,
          restoreError,
          snapshot,
          wasEnabled,
          started,
        })}`,
      );
    }
  }

  /** Go back to the previous version, restoring the data snapshot taken before the upgrade. */
  async rollback(id: string, actor: ActorRef): Promise<ModuleView> {
    return this.locked(id, async () => {
      const row = this.require(id);
      const prev = row.previousVersion;
      if (!prev || !row.rollbackSnapshot || !this.deps.store.has(id, prev)) {
        throw new ModuleError('no_rollback', 'There is no previous version to roll back to.');
      }
      const meta = JSON.parse(await readFile(`${row.rollbackSnapshot}.json`, 'utf8')) as {
        sha256: string;
        manifest: Manifest;
        settings: Record<string, Json>;
        approvedPermissions: ManifestPermissions | null;
        source: ModuleRow['source'];
      };
      const wasEnabled = row.state === 'enabled';
      await this.stopWorker(id);
      await this.moduleDb.restore(id, row.rollbackSnapshot);
      await this.setRow(id, {
        version: prev,
        previousVersion: null,
        pendingVersion: null,
        sha256: meta.sha256,
        manifest: meta.manifest,
        settings: meta.settings,
        approvedPermissions: meta.approvedPermissions,
        source: meta.source,
        rollbackSnapshot: null,
      });
      if (wasEnabled) {
        await this.moduleDb.provision(id);
        await this.startWorker(this.require(id)).catch(() => {});
      }
      await this.defineJobs(this.require(id), row.manifest);
      await this.deps.store.prune(id, [prev]);
      await this.audit(actor, 'module.rollback', id, 'ok', { from: row.version, to: prev });
      return this.view(id);
    });
  }

  private async pruneSnapshots(id: string, keep: string) {
    const dir = join(this.deps.dataDir, 'modules', id, '.snapshots');
    for (const f of await readdir(dir).catch(() => [] as string[])) {
      const p = join(dir, f);
      if (p !== keep && p !== `${keep}.json`) await rm(p, { force: true });
    }
  }

  // ---- uninstall -------------------------------------------------------------------------

  async uninstall(
    id: string,
    opts: { exportData: boolean; actor: ActorRef },
  ): Promise<{ exportDir: string | null }> {
    return this.locked(id, async () => {
      const row = this.require(id);
      const dependents = [...this.rows.values()].filter(
        (r) => r.id !== id && r.manifest.requires?.modules?.[id],
      );
      if (dependents.length) {
        throw new ModuleError(
          'requires_unmet',
          `Uninstall ${dependents.map((d) => d.manifest.name).join(', ')} first; ${dependents.length === 1 ? 'it needs' : 'they need'} ${row.manifest.name}.`,
        );
      }
      if (this.supervisor.worker(id)) {
        await this.hook(id, 'onUninstall').catch((err: Error) =>
          this.writeLog(id, {
            level: 'warn',
            msg: `onUninstall failed: ${err.message}`,
            source: 'core',
          }),
        );
      }
      await this.supervisor.remove(id);
      let exportDir: string | null = null;
      if (opts.exportData) {
        exportDir = join(
          this.deps.dataDir,
          'exports',
          `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}`,
        );
        await mkdir(exportDir, { recursive: true, mode: 0o700 });
        await this.moduleDb.snapshot(id, join(exportDir, 'schema.dump'));
        const kv = await this.deps.db.select().from(moduleKv).where(eq(moduleKv.moduleId, id));
        await writeFile(join(exportDir, 'kv.json'), JSON.stringify(kv, null, 2));
        await writeFile(
          join(exportDir, 'module.json'),
          JSON.stringify({ id, version: row.version, settings: row.settings }, null, 2),
        );
      }
      await this.purge(id);
      await this.audit(opts.actor, 'module.uninstall', id, 'ok', {
        version: row.version,
        exportDir,
      });
      return { exportDir };
    });
  }

  /** Remove every trace of a module (uninstall, or a failed install). */
  private async purge(id: string) {
    const row = this.rows.get(id);
    await this.supervisor.remove(id);
    if (row) await this.undefineJobs(row.manifest);
    await this.deps.status.clear({ subject: `module:${id}` });
    await this.deps.status.clear({ source: `module:${id}` });
    await this.moduleDb.drop(id);
    await this.deps.checks.removeAll(id);
    await this.deps.db.delete(moduleKv).where(eq(moduleKv.moduleId, id));
    await this.deps.db.delete(secrets).where(eq(secrets.owner, `module:${id}`));
    await this.deps.db.delete(moduleLogs).where(eq(moduleLogs.moduleId, id));
    await this.deps.db.delete(modules).where(eq(modules.id, id));
    this.rows.delete(id);
    this.pendingManifests.delete(id);
    await this.deps.store.removeAll(id);
  }

  // ---- helpers ---------------------------------------------------------------------------

  private async setRow(id: string, patch: Partial<ModuleRow>) {
    const [row] = await this.deps.db
      .update(modules)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(modules.id, id))
      .returning();
    if (row) this.rows.set(id, row);
  }

  private async readStoredManifest(id: string, version: string): Promise<Manifest> {
    return validateManifest(
      JSON.parse(await this.deps.store.readFile(id, version, 'manifest.json').then(String)),
    );
  }

  /** Rebuild a package object from an unpacked version in the store (approved upgrades). */
  private async readStoredPackage(id: string, version: string): Promise<ModulePackage> {
    const manifest = await this.readStoredManifest(id, version);
    const meta = await this.deps.store.meta(id, version);
    const files = new Map<string, Uint8Array>();
    const migrations = (
      await readdir(join(this.deps.store.dir(id, version), 'migrations')).catch(
        () => [] as string[],
      )
    )
      .filter((f) => f.endsWith('.sql'))
      .sort();
    for (const f of migrations)
      files.set(`migrations/${f}`, await this.deps.store.readFile(id, version, `migrations/${f}`));
    return { manifest, files, sha256: meta?.sha256 ?? '', migrations };
  }

  private writeLog(id: string, e: LogEntry) {
    void this.deps.db
      .insert(moduleLogs)
      .values({
        moduleId: id,
        level: LOG_LEVEL[e.level],
        message: e.msg,
        data: e.data ? { ...e.data, source: e.source } : { source: e.source },
      })
      .catch(() => {});
  }

  private audit(
    actor: ActorRef,
    action: string,
    id: string,
    result: 'ok' | 'error',
    details?: Record<string, unknown>,
  ) {
    const event = LIFECYCLE_EVENTS[action];
    if (event && result === 'ok' && !details?.waitingForApproval) {
      this.deps.bus.publish({
        type: event,
        source: 'core',
        subject: `module:${id}`,
        payload: { id, ...(details as Record<string, Json>) },
      });
    }
    return recordActivity(this.deps.db, {
      ...actor,
      action,
      subject: `module:${id}`,
      result,
      ...(details ? { details } : {}),
    });
  }
}

const LIFECYCLE_EVENTS: Record<string, string> = {
  'module.install': 'module.installed',
  'module.uninstall': 'module.uninstalled',
  'module.upgrade': 'module.upgraded',
  'module.rollback': 'module.upgraded',
  'module.enable': 'module.enabled',
  'module.disable': 'module.disabled',
};

/** What a failed upgrade left behind, for the error the admin reads. Says only what happened. */
export function upgradeOutcome(o: {
  name: string;
  from: string;
  /** Whether the upgrade got as far as changing data (migrations or later). */
  touched: boolean;
  restoreError: string | null;
  snapshot: string;
  wasEnabled: boolean;
  started: boolean;
}): string {
  if (o.restoreError !== null) {
    return (
      `Version ${o.from} is still installed, but putting its data back failed (${o.restoreError}), ` +
      `so the data may be partly upgraded. ${o.name} was left stopped. ` +
      `The snapshot taken before the upgrade is at ${o.snapshot}.`
    );
  }
  const data = o.touched
    ? `Version ${o.from} and its data were restored.`
    : `Version ${o.from} is still installed and its data was not changed.`;
  if (o.wasEnabled && !o.started) return `${data} It didn't start again; check its logs.`;
  return data;
}

function jobQueue(moduleId: string, jobId: string) {
  return `module.${moduleId}.${jobId}`;
}

function migrationsOf(pkg: ModulePackage) {
  return pkg.migrations.map((name) => {
    const data = pkg.files.get(`migrations/${name}`)!;
    return { name, sql: Buffer.from(data).toString('utf8'), sha256: sha256Hex(data) };
  });
}

function prefsOf(s: AllSettings | null): FormatPrefs {
  return {
    timezone: s?.timezone ?? 'UTC',
    timeFormat: s?.timeFormat ?? '24h',
    dateFormat: s?.dateFormat ?? 'YYYY-MM-DD',
    temperatureUnit: s?.temperatureUnit ?? 'C',
    dataUnit: s?.dataUnit ?? 'iec',
  };
}
