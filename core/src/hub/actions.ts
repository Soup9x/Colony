import { createHash, randomBytes } from 'node:crypto';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import { and, desc, eq, lt, type SQL } from 'drizzle-orm';
import type { Json, ManifestAction, WidgetIntegration } from '@colony/sdk';
import { recordActivity } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import { actionsLog } from '../db/schema/index.js';
import type { ModuleManager } from '../modules/manager.js';
import type { DeviceService } from './devices.js';
import type { EventBus } from './events.js';
import { timedRegExp } from '../modules/schemaRegExp.js';

/**
 * Actions (ARCHITECTURE §5.6). Modules declare them in manifest.actions and implement them in
 * the worker; this is the one path that runs them, whatever starts the run (API, widget
 * button, device page, Ctrl+K, automations): permission check → confirmation →
 * actions_log → worker → result → activity log.
 */

export interface ActionActor {
  type: 'user' | 'system' | 'apikey';
  id: string | null;
  /** Viewers only run actions with `access: 'user'`. */
  role: 'admin' | 'viewer' | 'system';
  name?: string;
  ip?: string | null;
}

export interface ActionInfo extends ManifestAction {
  /** `<moduleId>.<id>`. */
  key: string;
  moduleId: string;
  moduleName: string;
  /** Runnable now (module running and implementing it). */
  available: boolean;
  reason: string | null;
}

/** May an automation run it? Never one about the caller's own things: an automation is nobody. */
export function automatable(a: ManifestAction): boolean {
  if (a.access === 'user') return false;
  const required = (a.paramsSchema as { required?: unknown[] } | undefined)?.required;
  return a.automations ?? (!a.hidden && !required?.length);
}

export type RunOutcome =
  | { status: 'ok' | 'error'; logId: number; message: string | null; data: Json | null }
  | { status: 'confirm'; token: string; message: string };

export class ActionError extends Error {
  constructor(
    readonly code: 'not_found' | 'forbidden' | 'unavailable' | 'invalid' | 'bad_confirmation',
    message: string,
  ) {
    super(message);
  }
}

export const ACTION_LIMITS = {
  timeoutMs: 60_000,
  confirmTtlMs: 2 * 60_000,
  maxParamsBytes: 16 * 1024,
  logKeepDays: 90,
};

export class ActionService {
  private readonly ajv = new Ajv2020({
    strict: false,
    allErrors: true,
    useDefaults: true,
    code: { regExp: timedRegExp },
  });
  private readonly validators = new Map<string, ValidateFunction>();
  /** How a target reads in the confirmation ("web on nas"); set by the hub. */
  describeTarget: (target: string) => Promise<string | null> = async () => null;
  /** What an `integration:<id>` target is, for a module's handler; set by the hub. */
  integrationFor: (id: number, moduleId: string) => Promise<WidgetIntegration | null> = async () =>
    null;
  /** One-time confirmation tokens: sha256(token) → what they confirm. */
  private readonly confirmations = new Map<string, { fingerprint: string; expires: number }>();

  constructor(
    private readonly db: Db,
    private readonly modules: ModuleManager,
    private readonly devices: DeviceService,
    private readonly bus: EventBus,
  ) {}

  list(): ActionInfo[] {
    const out: ActionInfo[] = [];
    for (const m of this.modules.list()) {
      if (m.state === 'pending_approval') continue;
      for (const a of m.manifest.actions ?? []) {
        const caps = m.run.capabilities;
        let reason: string | null = null;
        if (!m.manifest.permissions?.actions || !this.modules.context(m.id)?.permissions.actions) {
          reason = "The module isn't allowed to offer actions.";
        } else if (m.state !== 'enabled') reason = `${m.name} is disabled.`;
        else if (m.run.state !== 'running') reason = `${m.name} isn't running.`;
        else if (caps && !caps.actions.includes(a.id))
          reason = `${m.name} doesn't implement this action.`;
        out.push({
          ...a,
          key: `${m.id}.${a.id}`,
          moduleId: m.id,
          moduleName: m.name,
          available: reason === null,
          reason,
        });
      }
    }
    return out;
  }

  get(key: string): ActionInfo | undefined {
    return this.list().find((a) => a.key === key);
  }

  async run(
    actor: ActionActor,
    key: string,
    input: {
      target?: string | null;
      params?: Record<string, unknown>;
      confirmToken?: string;
      via?: string;
    },
    /**
     * An admin confirmed this run ahead of time, when saving the automation that starts it. Not
     * part of `input`, which routes fill from a request.
     */
    { preapproved = false }: { preapproved?: boolean } = {},
  ): Promise<RunOutcome> {
    const action = this.get(key);
    const personal = action?.access === 'user' && action.target === 'none';
    if (actor.role === 'viewer' && !personal)
      throw new ActionError('forbidden', "Viewers can't run this action.");
    if (!action) throw new ActionError('not_found', `There's no action "${key}".`);
    if (!action.available)
      throw new ActionError('unavailable', action.reason ?? "This action can't run right now.");

    const target = await this.checkTarget(action, input.target ?? null);
    const params = this.checkParams(action, input.params ?? {});

    if (action.confirm && !preapproved) {
      const fingerprint = hash(JSON.stringify([actor.type, actor.id, key, target, params]));
      if (!input.confirmToken) {
        this.sweep();
        const token = randomBytes(18).toString('base64url');
        this.confirmations.set(hash(token), {
          fingerprint,
          expires: Date.now() + ACTION_LIMITS.confirmTtlMs,
        });
        const what = target
          ? ((await this.describeTarget(target).catch(() => null)) ?? target)
          : '';
        return {
          status: 'confirm',
          token,
          message: `Run "${action.name}"${what ? ` on ${what}` : ''}?`,
        };
      }
      const c = this.confirmations.get(hash(input.confirmToken));
      this.confirmations.delete(hash(input.confirmToken));
      if (!c || c.expires < Date.now() || c.fingerprint !== fingerprint) {
        throw new ActionError(
          'bad_confirmation',
          'That confirmation expired or was for something else. Try again.',
        );
      }
    }

    const [row] = await this.db
      .insert(actionsLog)
      .values({
        actionId: key,
        moduleId: action.moduleId,
        target,
        params: personal || action.logParams === false ? {} : params,
        state: 'pending',
        actorType: actor.type,
        actorId: actor.id,
        via: input.via ?? 'api',
      })
      .returning({ id: actionsLog.id });
    const logId = row!.id;

    let status: 'ok' | 'error';
    let message: string | null;
    let data: Json | null = null;
    // While this run lasts, the module may act on agents (ctx.agents.act); never after.
    const grant = personal
      ? null
      : this.modules.grantAgentActions(action.moduleId, ACTION_LIMITS.timeoutMs);
    try {
      const worker = this.modules.supervisor.worker(action.moduleId);
      if (!worker) throw new Error(`${action.moduleName} stopped.`);
      const integration =
        action.target === 'integration' && target
          ? await this.integrationFor(Number(target.split(':')[1]), action.moduleId)
          : null;
      const raw = await worker.call(
        'action',
        {
          id: action.id,
          target,
          params,
          ...(integration ? { integration } : {}),
          actor: {
            type: actor.type === 'apikey' ? 'apiKey' : actor.type,
            ...(actor.id ? { id: actor.id } : {}),
            ...(actor.role !== 'system' ? { role: actor.role } : {}),
            ...(actor.name ? { name: actor.name } : {}),
          },
          ...(grant ? { runId: grant.runId } : {}),
        },
        ACTION_LIMITS.timeoutMs,
      );
      const r = normalize(raw);
      status = r.ok ? 'ok' : 'error';
      message = r.message;
      data = r.data;
    } catch (err) {
      status = 'error';
      message = err instanceof Error ? err.message : String(err);
    } finally {
      grant?.revoke();
    }
    await this.db
      .update(actionsLog)
      .set({
        state: status,
        // A person's own data stays theirs: admins read this log.
        message: personal ? null : (message?.slice(0, 2000) ?? null),
        result: personal ? null : data,
        finishedAt: new Date(),
      })
      .where(eq(actionsLog.id, logId));
    // Ticking off a to-do isn't news for the activity log; the actions log has it.
    if (personal) return { status, logId, message, data };
    await recordActivity(this.db, {
      actorType: actor.type === 'apikey' ? 'user' : actor.type,
      actorId: actor.id,
      action: 'action.run',
      subject: target ?? `module:${action.moduleId}`,
      result: status === 'ok' ? 'ok' : 'error',
      details: { action: key, logId, ...(message ? { message: message.slice(0, 500) } : {}) },
      ip: actor.ip ?? null,
    });
    this.bus.publish({
      type: 'action.ran',
      source: 'core',
      subject: target ?? `module:${action.moduleId}`,
      payload: { action: key, logId, status },
    });
    return { status, logId, message, data };
  }

  /** Would this run be accepted? Throws an ActionError that says why not. */
  async check(key: string, target: string | null, params: Record<string, unknown>): Promise<void> {
    const action = this.get(key);
    if (!action) throw new ActionError('not_found', `There's no action "${key}".`);
    await this.checkTarget(action, target);
    this.checkParams(action, params);
  }

  log(filter: { actionId?: string; before?: number; limit?: number } = {}) {
    const conds: SQL[] = [];
    if (filter.actionId) conds.push(eq(actionsLog.actionId, filter.actionId));
    if (filter.before) conds.push(lt(actionsLog.id, filter.before));
    return this.db
      .select()
      .from(actionsLog)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(actionsLog.id))
      .limit(Math.min(filter.limit ?? 50, 200));
  }

  /** Targets: `device:<id>`, `container:<name>`, `integration:<id>`, or none. */
  private async checkTarget(action: ActionInfo, target: string | null): Promise<string | null> {
    if (action.target === 'none') {
      if (target) throw new ActionError('invalid', "This action doesn't take a target.");
      return null;
    }
    if (!target) throw new ActionError('invalid', `This action needs a ${action.target} target.`);
    const m = /^([a-z]+):(.{1,200})$/.exec(target);
    if (!m || m[1] !== action.target)
      throw new ActionError('invalid', `Target must look like "${action.target}:<id>".`);
    if (action.target === 'device') {
      const id = Number(m[2]);
      if (!Number.isInteger(id) || !(await this.devices.get(id)))
        throw new ActionError('invalid', `Device ${m[2]} doesn't exist.`);
    }
    return target;
  }

  private checkParams(action: ActionInfo, params: Record<string, unknown>): Record<string, Json> {
    if (JSON.stringify(params).length > ACTION_LIMITS.maxParamsBytes)
      throw new ActionError('invalid', 'Parameters are too large.');
    const copy = structuredClone(params) as Record<string, Json>;
    if (!action.paramsSchema) return copy;
    const cacheKey = JSON.stringify(action.paramsSchema);
    let v = this.validators.get(cacheKey);
    if (!v) this.validators.set(cacheKey, (v = this.ajv.compile(action.paramsSchema)));
    if (!v(copy)) {
      const e = v.errors?.[0];
      throw new ActionError(
        'invalid',
        `params${e?.instancePath ?? ''} ${e?.message ?? 'are invalid'}`,
      );
    }
    return copy;
  }

  async prune(): Promise<void> {
    const cutoff = new Date(Date.now() - ACTION_LIMITS.logKeepDays * 86_400_000);
    await this.db.delete(actionsLog).where(lt(actionsLog.startedAt, cutoff));
  }

  private sweep() {
    const now = Date.now();
    for (const [k, c] of this.confirmations) if (c.expires < now) this.confirmations.delete(k);
  }
}

function hash(s: string) {
  return createHash('sha256').update(s).digest('hex');
}

/** Handlers may return an ActionResult, a bare value (= ok with data) or nothing. */
function normalize(raw: unknown): { ok: boolean; message: string | null; data: Json | null } {
  if (
    raw &&
    typeof raw === 'object' &&
    'ok' in raw &&
    typeof (raw as { ok: unknown }).ok === 'boolean'
  ) {
    const r = raw as { ok: boolean; message?: unknown; data?: unknown };
    return {
      ok: r.ok,
      message: typeof r.message === 'string' ? r.message : null,
      data: (r.data ?? null) as Json,
    };
  }
  return { ok: true, message: null, data: (raw ?? null) as Json };
}
