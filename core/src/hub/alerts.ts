import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ColonyEvent, Json } from '@colony/sdk';
import { recordActivity } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import { alertRules, alertStates, devices, statusCurrent } from '../db/schema/index.js';
import type { Severity } from './channels.js';
import { matches, type EventBus } from './events.js';
import type { NotifyService } from './notify.js';
import type { StatusService } from './status.js';

/**
 * The alert engine (ARCHITECTURE §5.11). Metric and status rules are evaluated every 30 s;
 * each (rule, subject) moves ok → pending → firing → resolved, so a condition has to hold
 * for the rule's duration before anyone hears about it, and a recovery notice follows a
 * firing notice. Event rules notify when a matching event is published. Before firing,
 * the subject's parent devices are checked: if one is down, the alert is held back (the
 * switch is the problem, not everything behind it). Notifications go through the hub, so
 * maintenance windows, dedup and cooldowns apply.
 */

export const ALERT_LIMITS = { maxRules: 200, evalEveryMs: 30_000, metricWindowMs: 60_000 };

/** Event types a rule can't watch: too frequent to be an alert. */
const NOISY_EVENTS = new Set(['agent.sample', 'agent.updated', 'action.ran', 'board.updated']);

const MetricKey = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_.-]{0,99}$/, 'Use a metric key such as cpu.percent.');
const Minutes = z.number().int().min(0).max(1440);

export const Scope = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }),
  z.object({ kind: z.literal('device'), deviceId: z.number().int().positive() }),
  z.object({ kind: z.literal('tag'), tag: z.string().trim().min(1).max(50) }),
  z.object({ kind: z.literal('module'), moduleId: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/) }),
]);
export type Scope = z.infer<typeof Scope>;

export const MetricCondition = z.object({
  key: MetricKey,
  op: z.enum(['above', 'below']),
  threshold: z.number().finite(),
  forMin: Minutes,
});
export const StatusCondition = z.object({
  /** down: down only; degraded: degraded or down. */
  state: z.enum(['down', 'degraded']),
  forMin: Minutes,
});
export const EventCondition = z.object({
  type: z
    .string()
    .regex(
      /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)*(\.\*)?$/,
      'Use an event type such as container.stopped.',
    ),
  /** Top-level payload fields that must equal these values. */
  match: z
    .record(z.string().max(50), z.union([z.string().max(200), z.number(), z.boolean()]))
    .refine((m) => Object.keys(m).length <= 10, 'At most 10 filters.')
    .default({}),
});

const RuleBase = z.object({
  name: z.string().trim().min(1).max(100),
  enabled: z.boolean().default(true),
  scope: Scope.default({ kind: 'all' }),
  severity: z.enum(['info', 'warning', 'critical']).default('warning'),
  channelIds: z.array(z.number().int().positive()).max(50).default([]),
});
export const RuleInput = z.discriminatedUnion('kind', [
  RuleBase.extend({ kind: z.literal('metric'), condition: MetricCondition }),
  RuleBase.extend({ kind: z.literal('status'), condition: StatusCondition }),
  RuleBase.extend({ kind: z.literal('event'), condition: EventCondition }),
]);
export type RuleInput = z.infer<typeof RuleInput>;

export type RuleView = RuleInput & { id: number; createdAt: string; updatedAt: string };

export interface AlertView {
  ruleId: number;
  rule: string;
  severity: Severity;
  subject: string;
  subjectName: string;
  state: 'pending' | 'firing';
  since: string;
  firedAt: string | null;
  value: number | null;
  notified: boolean;
  reason: string | null;
}

export class AlertError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid' | 'limit',
    message: string,
  ) {
    super(message);
  }
}

type Actor = { actorType: 'user' | 'system'; actorId?: string | null };
type Row = typeof alertRules.$inferSelect;
type StateRow = typeof alertStates.$inferSelect;

/** What one evaluation saw for a subject: breached or not, or no data (leave it alone). */
interface Observation {
  breached: boolean | null;
  value?: number;
  reason?: string;
}

const fmt = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(Math.abs(v) < 10 ? 2 : 1));

export class AlertService {
  private rules: RuleView[] = [];
  private evaluating = false;
  private unsubscribe: (() => void) | null = null;
  /** `<ruleId>:<subject>` of firing alerts whose notification the cooldown or rate limit held. */
  private readonly owed = new Set<string>();

  constructor(
    private readonly db: Db,
    private readonly bus: EventBus,
    private readonly status: StatusService,
    private readonly notify: NotifyService,
    private readonly now: () => number = Date.now,
    private readonly log?: { warn(o: object, m?: string): void },
  ) {}

  async start(): Promise<void> {
    await this.reload();
    this.unsubscribe = this.bus.subscribe('*', (e) => this.onEvent(e));
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  private async reload() {
    const rows = await this.db.select().from(alertRules).orderBy(asc(alertRules.id));
    this.rules = rows.map(view);
  }

  // ---- rules -------------------------------------------------------------------------------

  list(): Promise<RuleView[]> {
    return this.db
      .select()
      .from(alertRules)
      .orderBy(asc(alertRules.name), asc(alertRules.id))
      .then((r) => r.map(view));
  }

  async get(id: number): Promise<RuleView> {
    const [r] = await this.db.select().from(alertRules).where(eq(alertRules.id, id));
    if (!r) throw new AlertError('not_found', `There's no alert rule ${id}.`);
    return view(r);
  }

  private async check(input: RuleInput) {
    if (input.kind === 'event') {
      const t = input.condition.type;
      if (NOISY_EVENTS.has(t) || t === '*' || t === 'agent.*')
        throw new AlertError('invalid', `"${t}" happens too often to alert on.`);
    }
    if (input.scope.kind === 'device') {
      const [d] = await this.db
        .select({ id: devices.id })
        .from(devices)
        .where(eq(devices.id, input.scope.deviceId));
      if (!d) throw new AlertError('invalid', `Device ${input.scope.deviceId} doesn't exist.`);
    }
  }

  async create(input: RuleInput, actor: Actor): Promise<RuleView> {
    if ((await this.db.$count(alertRules)) >= ALERT_LIMITS.maxRules)
      throw new AlertError('limit', `Colony keeps at most ${ALERT_LIMITS.maxRules} alert rules.`);
    await this.check(input);
    const [row] = await this.db.insert(alertRules).values(columns(input)).returning();
    await this.reload();
    await this.audit(actor, 'alert-rule.create', row!.id, { name: input.name, kind: input.kind });
    return view(row!);
  }

  async update(id: number, input: RuleInput, actor: Actor): Promise<RuleView> {
    const before = await this.get(id);
    await this.check(input);
    const [row] = await this.db
      .update(alertRules)
      .set({ ...columns(input), updatedAt: new Date() })
      .where(eq(alertRules.id, id))
      .returning();
    // A different condition or scope means different alerts: start over (silently).
    const changed =
      before.kind !== input.kind ||
      JSON.stringify(before.condition) !== JSON.stringify(input.condition) ||
      JSON.stringify(before.scope) !== JSON.stringify(input.scope) ||
      !input.enabled;
    if (changed) await this.db.delete(alertStates).where(eq(alertStates.ruleId, id));
    await this.reload();
    await this.audit(actor, 'alert-rule.update', id, { name: input.name });
    return view(row!);
  }

  async delete(id: number, actor: Actor): Promise<void> {
    const [row] = await this.db.delete(alertRules).where(eq(alertRules.id, id)).returning();
    if (!row) throw new AlertError('not_found', `There's no alert rule ${id}.`);
    await this.reload();
    await this.audit(actor, 'alert-rule.delete', id, { name: row.name });
  }

  /** Pending and firing alerts. */
  async current(): Promise<AlertView[]> {
    const rows = await this.db
      .select({ s: alertStates, name: alertRules.name, severity: alertRules.severity })
      .from(alertStates)
      .innerJoin(alertRules, eq(alertRules.id, alertStates.ruleId))
      .orderBy(asc(alertStates.since));
    const names = await this.subjectNames(rows.map((r) => r.s.subject));
    return rows.map(({ s, name, severity }) => ({
      ruleId: s.ruleId,
      rule: name,
      severity,
      subject: s.subject,
      subjectName: names.get(s.subject) ?? s.subject,
      state: s.state,
      since: s.since.toISOString(),
      firedAt: s.firedAt?.toISOString() ?? null,
      value: s.value,
      notified: s.notified,
      reason: s.reason,
    }));
  }

  // ---- evaluation --------------------------------------------------------------------------

  /** One pass over the metric and status rules (every 30 s). */
  async evaluate(): Promise<void> {
    if (this.evaluating) return;
    this.evaluating = true;
    try {
      for (const rule of this.rules) {
        if (!rule.enabled || rule.kind === 'event') continue;
        try {
          const seen =
            rule.kind === 'metric'
              ? await this.observeMetric(rule)
              : await this.observeStatus(rule);
          await this.apply(rule, seen);
        } catch (err) {
          this.log?.warn({ err, rule: rule.id }, 'alert rule evaluation failed');
        }
      }
    } finally {
      this.evaluating = false;
    }
  }

  private async scopeDevices(scope: Scope): Promise<number[] | null> {
    if (scope.kind === 'device') return [scope.deviceId];
    if (scope.kind === 'tag') {
      const rows = await this.db
        .select({ id: devices.id })
        .from(devices)
        .where(sql`${scope.tag} = ANY(${devices.tags})`);
      return rows.map((r) => r.id);
    }
    return null;
  }

  private async observeMetric(
    rule: RuleView & { kind: 'metric' },
  ): Promise<Map<string, Observation>> {
    const c = rule.condition;
    const ids = await this.scopeDevices(rule.scope);
    const out = new Map<string, Observation>();
    const candidates =
      ids ?? (await this.db.select({ id: devices.id }).from(devices)).map((d) => d.id);
    for (const id of candidates) out.set(`device:${id}`, { breached: null });
    if (!candidates.length) return out;
    const since = new Date(this.now() - ALERT_LIMITS.metricWindowMs);
    const r = await this.db.execute<{ device_id: number; value: number }>(sql`
      SELECT device_id, avg(value) AS value FROM metrics.samples
      WHERE key = ${c.key} AND time > ${since.toISOString()}::timestamptz
        AND device_id = ANY(${sql.param(candidates)}::int[])
        ${rule.scope.kind === 'module' ? sql`AND module_id = ${rule.scope.moduleId}` : sql``}
      GROUP BY device_id`);
    for (const row of r.rows) {
      const value = Number(row.value);
      const breached = c.op === 'above' ? value > c.threshold : value < c.threshold;
      out.set(`device:${row.device_id}`, { breached, value });
    }
    return out;
  }

  private async observeStatus(
    rule: RuleView & { kind: 'status' },
  ): Promise<Map<string, Observation>> {
    let subjects: string[];
    if (rule.scope.kind === 'module') {
      const rows = await this.db
        .selectDistinct({ subject: statusCurrent.subject })
        .from(statusCurrent)
        .where(eq(statusCurrent.source, `module:${rule.scope.moduleId}`));
      subjects = rows.map((r) => r.subject);
    } else {
      const ids =
        (await this.scopeDevices(rule.scope)) ??
        (await this.db.select({ id: devices.id }).from(devices)).map((d) => d.id);
      subjects = ids.map((id) => `device:${id}`);
    }
    const out = new Map<string, Observation>();
    const states = await this.status.getMany(subjects);
    for (const subject of subjects) {
      const s = states.get(subject);
      if (!s || s.state === 'unknown') {
        out.set(subject, { breached: null });
        continue;
      }
      const breached = rule.condition.state === 'down' ? s.state === 'down' : s.state !== 'up';
      out.set(subject, { breached, ...(s.reason ? { reason: s.reason } : {}) });
    }
    return out;
  }

  private async apply(rule: RuleView, seen: Map<string, Observation>) {
    const now = this.now();
    const forMs = 'forMin' in rule.condition ? rule.condition.forMin * 60_000 : 0;
    const existing = await this.db
      .select()
      .from(alertStates)
      .where(eq(alertStates.ruleId, rule.id));
    const byS = new Map(existing.map((s) => [s.subject, s]));
    // Subjects no longer in scope (device removed, scope changed): forget them quietly.
    const gone = existing.filter((s) => !seen.has(s.subject)).map((s) => s.subject);
    if (gone.length)
      await this.db
        .delete(alertStates)
        .where(and(eq(alertStates.ruleId, rule.id), inArray(alertStates.subject, gone)));

    for (const [subject, o] of seen) {
      const s = byS.get(subject);
      if (o.breached === null) continue;
      if (!o.breached) {
        if (s?.state === 'pending') await this.drop(rule.id, subject);
        else if (s?.state === 'firing') await this.resolve(rule, s, o);
        continue;
      }
      if (!s) {
        const row = {
          ruleId: rule.id,
          subject,
          state: 'pending' as const,
          since: new Date(now),
          value: o.value ?? null,
          reason: o.reason ?? null,
        };
        await this.db.insert(alertStates).values(row).onConflictDoNothing();
        if (forMs === 0) await this.fire(rule, { ...row, firedAt: null, notified: false }, o);
      } else if (s.state === 'pending') {
        if (now - s.since.getTime() >= forMs) await this.fire(rule, s, o);
        else await this.touch(rule.id, subject, o);
      } else {
        await this.touch(rule.id, subject, o);
        if (this.owed.has(`${rule.id}:${subject}`)) await this.notifyLate(rule, s, o);
      }
    }
  }

  /**
   * A firing alert whose notification was held by the cooldown or the rate limit (it flapped,
   * or many fired at once) and is still firing: send it now. Without this, an alert that
   * resolves and fires again within the cooldown stays silent however long it then lasts.
   */
  private async notifyLate(rule: RuleView, s: StateRow, o: Observation) {
    const key = `${rule.id}:${s.subject}`;
    if (await this.downParent(s.subject)) return;
    const subjectName = (await this.subjectNames([s.subject])).get(s.subject) ?? s.subject;
    const msg = describe(rule, subjectName, o);
    const { result: r } = await this.notify.send(
      'core:alerts',
      {
        title: msg.title,
        body: msg.body,
        severity: rule.severity,
        subject: s.subject,
        dedupKey: `alert:${rule.id}:${s.subject}`,
      },
      { channelIds: rule.channelIds },
    );
    if (r === 'deduplicated' || r === 'rate_limited') return;
    this.owed.delete(key);
    if (r !== 'sent') return;
    await this.db
      .update(alertStates)
      .set({ notified: true })
      .where(and(eq(alertStates.ruleId, rule.id), eq(alertStates.subject, s.subject)));
  }

  private touch(ruleId: number, subject: string, o: Observation) {
    return this.db
      .update(alertStates)
      .set({ value: o.value ?? null, reason: o.reason ?? null })
      .where(and(eq(alertStates.ruleId, ruleId), eq(alertStates.subject, subject)));
  }

  private drop(ruleId: number, subject: string) {
    this.owed.delete(`${ruleId}:${subject}`);
    return this.db
      .delete(alertStates)
      .where(and(eq(alertStates.ruleId, ruleId), eq(alertStates.subject, subject)));
  }

  /** The nearest parent device that is down, if any (the subject's own device excluded). */
  private async downParent(subject: string): Promise<string | null> {
    const parents = (await this.notify.subjects.chain(subject)).slice(1);
    if (!parents.length) return null;
    const states = await this.status.getMany(parents.map((id) => `device:${id}`));
    const down = parents.find((id) => states.get(`device:${id}`)?.state === 'down');
    if (down === undefined) return null;
    return (await this.subjectNames([`device:${down}`])).get(`device:${down}`) ?? null;
  }

  private async fire(rule: RuleView, s: StateRow, o: Observation) {
    const subjectName = (await this.subjectNames([s.subject])).get(s.subject) ?? s.subject;
    const parent = await this.downParent(s.subject);
    const msg = describe(rule, subjectName, o);
    let notified = false;
    if (parent) {
      await recordActivity(this.db, {
        actorType: 'system',
        actorId: 'core:alerts',
        action: 'alert.suppressed',
        subject: s.subject,
        result: 'ok',
        details: { rule: rule.name, title: msg.title, parent },
      });
    } else {
      const { result: r } = await this.notify.send(
        'core:alerts',
        {
          title: msg.title,
          body: msg.body,
          severity: rule.severity,
          subject: s.subject,
          dedupKey: `alert:${rule.id}:${s.subject}`,
        },
        { channelIds: rule.channelIds },
      );
      notified = r === 'sent';
      if (r === 'deduplicated' || r === 'rate_limited') this.owed.add(`${rule.id}:${s.subject}`);
    }
    const firedAt = new Date(this.now());
    await this.db
      .update(alertStates)
      .set({
        state: 'firing',
        firedAt,
        notified,
        value: o.value ?? null,
        reason: parent ? `Held back: ${parent} is down.` : (o.reason ?? null),
      })
      .where(and(eq(alertStates.ruleId, rule.id), eq(alertStates.subject, s.subject)));
    await recordActivity(this.db, {
      actorType: 'system',
      actorId: 'core:alerts',
      action: 'alert.fired',
      subject: s.subject,
      result: 'ok',
      details: { rule: rule.name, ruleId: rule.id, title: msg.title, notified },
    });
    this.bus.publish({
      type: 'alert.fired',
      source: 'core',
      subject: s.subject,
      payload: {
        ruleId: rule.id,
        rule: rule.name,
        severity: rule.severity,
        value: o.value ?? null,
      },
    });
  }

  private async resolve(rule: RuleView, s: StateRow, o: Observation) {
    await this.drop(rule.id, s.subject);
    const subjectName = (await this.subjectNames([s.subject])).get(s.subject) ?? s.subject;
    const msg = describe(rule, subjectName, o, true);
    if (s.notified) {
      await this.notify.send(
        'core:alerts',
        {
          title: msg.title,
          body: msg.body,
          severity: rule.severity,
          subject: s.subject,
          dedupKey: `alert:${rule.id}:${s.subject}:resolved`,
        },
        { channelIds: rule.channelIds, recovery: true },
      );
    }
    await recordActivity(this.db, {
      actorType: 'system',
      actorId: 'core:alerts',
      action: 'alert.resolved',
      subject: s.subject,
      result: 'ok',
      details: { rule: rule.name, ruleId: rule.id, title: msg.title, notified: s.notified },
    });
    this.bus.publish({
      type: 'alert.resolved',
      source: 'core',
      subject: s.subject,
      payload: { ruleId: rule.id, rule: rule.name, value: o.value ?? null },
    });
  }

  // ---- event rules -------------------------------------------------------------------------

  private async onEvent(e: ColonyEvent) {
    if (e.type === 'alert.fired' || e.type === 'alert.resolved' || NOISY_EVENTS.has(e.type)) {
      // Alerts on alerts would loop through the hub; the noisy ones can't have rules.
      return;
    }
    for (const rule of this.rules) {
      if (!rule.enabled || rule.kind !== 'event') continue;
      if (!matches(rule.condition.type, e.type)) continue;
      if (!payloadMatches(rule.condition.match, e.payload)) continue;
      if (!(await this.eventInScope(rule.scope, e))) continue;
      const subjectName = e.subject
        ? ((await this.subjectNames([e.subject])).get(e.subject) ?? e.subject)
        : null;
      const title = `${rule.name}: ${e.type}${subjectName ? ` (${subjectName})` : ''}`;
      const payload = e.payload === null ? '' : JSON.stringify(e.payload);
      await this.notify.send(
        'core:alerts',
        {
          title,
          ...(payload
            ? { body: payload.length > 1000 ? `${payload.slice(0, 1000)}…` : payload }
            : {}),
          severity: rule.severity,
          ...(e.subject ? { subject: e.subject } : {}),
          dedupKey: `alert:${rule.id}:${e.subject ?? ''}:${e.type}`,
        },
        { channelIds: rule.channelIds },
      );
    }
  }

  private async eventInScope(scope: Scope, e: ColonyEvent): Promise<boolean> {
    if (scope.kind === 'all') return true;
    if (scope.kind === 'module') return e.source === `module:${scope.moduleId}`;
    if (!e.subject) return false;
    const chain = await this.notify.subjects.chain(e.subject);
    if (scope.kind === 'device') return chain.includes(scope.deviceId);
    if (!chain.length) return false;
    const rows = await this.db
      .select({ id: devices.id })
      .from(devices)
      .where(and(inArray(devices.id, chain), sql`${scope.tag} = ANY(${devices.tags})`))
      .limit(1);
    return rows.length > 0;
  }

  // ---- helpers -----------------------------------------------------------------------------

  private async subjectNames(subjects: string[]): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        subjects
          .map((s) => /^device:(\d+)$/.exec(s)?.[1])
          .filter(Boolean)
          .map(Number),
      ),
    ];
    const out = new Map<string, string>();
    if (ids.length) {
      const rows = await this.db
        .select({ id: devices.id, name: devices.name })
        .from(devices)
        .where(inArray(devices.id, ids));
      for (const r of rows) out.set(`device:${r.id}`, r.name);
    }
    for (const s of subjects) {
      if (out.has(s)) continue;
      const container = /^container:[^/]+\/(.+)$/.exec(s);
      out.set(s, container ? container[1]! : s);
    }
    return out;
  }

  private audit(actor: Actor, action: string, id: number, details: Record<string, unknown>) {
    return recordActivity(this.db, {
      actorType: actor.actorType,
      actorId: actor.actorId ?? null,
      action,
      subject: `alert-rule:${id}`,
      result: 'ok',
      details,
    });
  }
}

/** Only the rule's own fields (callers may pass a whole RuleView). */
function columns(input: RuleInput) {
  const { name, enabled, kind, condition, scope, severity, channelIds } = input;
  return { name, enabled, kind, condition, scope, severity, channelIds };
}

function view(r: Row): RuleView {
  return {
    id: r.id,
    name: r.name,
    enabled: r.enabled,
    kind: r.kind,
    condition: r.condition,
    scope: r.scope,
    severity: r.severity,
    channelIds: r.channelIds,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  } as RuleView;
}

/**
 * Compared as text: the rule editor is a text box, so its `exitCode=1` is the string "1"
 * while the event carries the number.
 */
export function payloadMatches(
  match: Record<string, string | number | boolean>,
  payload: Json,
): boolean {
  const entries = Object.entries(match);
  if (!entries.length) return true;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  return entries.every(([k, v]) => {
    const got = (payload as Record<string, Json>)[k];
    if (got === null || got === undefined || typeof got === 'object') return false;
    return String(got) === String(v);
  });
}

function describe(
  rule: RuleView,
  subject: string,
  o: Observation,
  resolved = false,
): { title: string; body: string } {
  const foot = `Rule: ${rule.name}`;
  if (rule.kind === 'metric') {
    const c = rule.condition;
    const v = o.value !== undefined ? fmt(o.value) : '?';
    if (resolved) {
      return {
        title: `Resolved: ${subject} ${c.key} is back to ${v}`,
        body: `It's no longer ${c.op} ${fmt(c.threshold)}.\n${foot}`,
      };
    }
    return {
      title: `${subject}: ${c.key} is ${v}`,
      body: `${c.op === 'above' ? 'Above' : 'Below'} ${fmt(c.threshold)}${c.forMin ? ` for ${c.forMin} min` : ''}.\n${foot}`,
    };
  }
  if (rule.kind === 'status') {
    if (resolved) return { title: `Resolved: ${subject} is up again`, body: foot };
    const what = rule.condition.state === 'down' ? 'down' : 'not healthy';
    return {
      title: `${subject} is ${what}`,
      body: `${o.reason ? `${o.reason}\n` : ''}${rule.condition.forMin ? `For ${rule.condition.forMin} min. ` : ''}${foot}`,
    };
  }
  return { title: `${rule.name}: ${subject}`, body: foot };
}
