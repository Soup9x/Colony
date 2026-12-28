import { and, asc, desc, eq, inArray, lt, max } from 'drizzle-orm';
import { z } from 'zod';
import type { AttentionList, ColonyEvent, Json } from '@colony/sdk';
import { recordActivity } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import { alertRules, automationRuns, automations, boards, playlists } from '../db/schema/index.js';
import type { LiveHub } from '../live/hub.js';
import type { ScreenCommand } from '../live/screens.js';
import type { Scheduler } from '../scheduler/scheduler.js';
import { ActionError, automatable, type ActionActor, type ActionService } from './actions.js';
import type { BoardService } from './boards.js';
import { NOISY_EVENTS, type EventBus } from './events.js';
import type { NotifyService } from './notify.js';
import type { StatusService } from './status.js';

/**
 * Automations (ARCHITECTURE §5.11a): "when this happens, do that". A trigger is something the
 * core knows already (a line in Needs attention, a status, an alert, an event) or a time of day;
 * the steps are a notification, a module's action or what a screen shows. Actions take the one
 * path they always take (`ActionService.run`); the admin who saves the automation confirms them
 * ahead of time. Nothing here reaches an agent or a service by itself.
 */

export const AUTOMATION_LIMITS = {
  max: 200,
  steps: 10,
  evalEveryMs: 30_000,
  /** A rule that sets itself off (or something that flaps) stops here. */
  runsPerHour: 30,
  keepRunsDays: 30,
  runsShown: 20,
};
const HOUR = 3_600_000;

const Minutes = z.number().int().min(0).max(1440);
const Text = (max: number) => z.string().trim().max(max);

export const Trigger = z.discriminatedUnion('kind', [
  /** Something shows up in Needs attention, or is gone from it. */
  z
    .object({
      kind: z.literal('problem'),
      /** As the list names it: a module's name, "Agents", "Integrations"; empty = anything. */
      source: Text(100).default(''),
      /** In its title or detail; empty = anything. */
      contains: Text(200).default(''),
      when: z.enum(['starts', 'ends']).default('starts'),
      forMin: Minutes.default(0),
    })
    .strict(),
  z
    .object({
      kind: z.literal('status'),
      subject: z.string().regex(/^(device|integration):\d{1,9}$/),
      state: z.enum(['down', 'up']),
      forMin: Minutes.default(0),
    })
    .strict(),
  z
    .object({
      kind: z.literal('alert'),
      ruleId: z.number().int().positive(),
      when: z.enum(['fired', 'resolved']).default('fired'),
    })
    .strict(),
  z
    .object({
      kind: z.literal('event'),
      type: z.string().regex(/^[a-z][a-z0-9-]*\.[a-zA-Z0-9-]+$/, 'Use an event type.'),
      /** Plain values at the top of the payload, compared as text, in any case. */
      match: z
        .record(z.string().max(50), z.string().max(200))
        .refine((m) => Object.keys(m).length <= 10, 'At most 10 filters.')
        .default({}),
    })
    .strict(),
  z
    .object({
      kind: z.literal('time'),
      at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time such as 07:30.'),
      /** 0 is Sunday. */
      days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    })
    .strict(),
]);
export type Trigger = z.infer<typeof Trigger>;

export const Step = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('notify'),
      /** Empty: what happened. Both may have {what}, {detail}, {result} and the event's values. */
      title: Text(200).default(''),
      body: Text(2000).default(''),
      severity: z.enum(['info', 'warning', 'critical']).default('info'),
      /** Empty: every channel that gets alerts. */
      channelIds: z.array(z.number().int().positive()).max(50).default([]),
    })
    .strict(),
  z
    .object({
      kind: z.literal('action'),
      action: z.string().regex(/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/),
      target: z.string().max(220).nullable().default(null),
      params: z.record(z.string(), z.unknown()).default({}),
    })
    .strict(),
  z
    .object({
      kind: z.literal('screen'),
      /** Its name on the Remote page; empty = every screen. */
      screen: Text(60).default(''),
      show: z.union([
        z.object({ boardId: z.number().int().positive() }).strict(),
        z.object({ playlistId: z.number().int().positive() }).strict(),
      ]),
    })
    .strict(),
]);
export type Step = z.infer<typeof Step>;

export const AutomationInput = z
  .object({
    name: z.string().trim().min(1).max(100),
    enabled: z.boolean().default(true),
    trigger: Trigger,
    steps: z.array(Step).min(1).max(AUTOMATION_LIMITS.steps),
    /** After it ran for one thing, how long it leaves that thing alone. */
    cooldownMin: Minutes.default(5),
    /** "Run these without asking me each time": needed as soon as a step is an action. */
    approved: z.boolean().default(false),
  })
  .strict();
export type AutomationInput = z.infer<typeof AutomationInput>;

export interface StepResult {
  status: 'ok' | 'error' | 'skipped';
  message: string;
}
export interface RunView {
  id: number;
  startedAt: string;
  cause: string;
  status: 'ok' | 'error' | 'held';
  results: StepResult[];
}
export type AutomationView = AutomationInput & { id: number; lastRun: RunView | null };

/** What set a run off. */
interface Cause {
  /** The thing it's about: the cooldown is per thing. */
  key: string;
  what: string;
  detail?: string;
  /** For the list of runs, when `what` alone wouldn't say it. */
  log?: string;
  subject?: string;
  values?: Record<string, string>;
}

export class AutomationError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid' | 'limit' | 'not_approved',
    message: string,
  ) {
    super(message);
  }
}

type Row = typeof automations.$inferSelect;
interface Rule extends AutomationInput {
  id: number;
  seen: unknown;
  updatedAt: Date;
}

interface SeenProblem {
  title: string;
  detail?: string;
  source: string;
  since: number;
  /** It ran for this one, or needn't. */
  counted: boolean;
}
type SeenProblems = Record<string, SeenProblem>;
interface SeenStatus {
  since: number | null;
  counted: boolean;
}

type Actor = { actorType: 'user' | 'system'; actorId?: string | null };

/** "{what}" and the like, filled in; what isn't known stays as it was typed. */
export function fill(text: string, values: Record<string, string>): string {
  return text.replace(/\{([A-Za-z][A-Za-z0-9_]*)\}/g, (all, k: string) =>
    Object.hasOwn(values, k) ? values[k]! : all,
  );
}

/** The plain values at the top of a payload, as text. */
export function plainValues(payload: Json): Record<string, string> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  return Object.fromEntries(
    Object.entries(payload).flatMap(([k, v]) =>
      v === null || typeof v === 'object' ? [] : [[k, String(v).slice(0, 500)]],
    ),
  );
}

const lower = (s: string) => s.trim().toLowerCase();

export class AutomationService {
  private rules: Rule[] = [];
  private evaluating = false;
  private started = false;
  private unsubscribe: (() => void) | null = null;
  /** `<id> <key>` → when it last ran for that. */
  private readonly ran = new Map<string, number>();
  /** Starts of the last hour, per automation. */
  private readonly recent = new Map<number, number[]>();
  /** When it was last written down that it ran too often. */
  private readonly heldAt = new Map<number, number>();
  private readonly running = new Set<Promise<unknown>>();

  constructor(
    private readonly d: {
      db: Db;
      bus: EventBus;
      status: StatusService;
      notify: NotifyService;
      actions: ActionService;
      boards: BoardService;
      scheduler: Scheduler;
      attention: { list(): Promise<AttentionList> };
      live: () => Pick<LiveHub, 'screens' | 'tellScreen'>;
      nameOf: (subject: string) => Promise<string | null>;
      /** Is this module on and answering? `null`: there's no such module (any more), or it's off. */
      moduleRunning: (id: string) => boolean | null;
      log: { warn(o: object, m?: string): void };
      now?: () => number;
    },
  ) {}

  private now = () => this.d.now?.() ?? Date.now();

  async start(): Promise<void> {
    this.started = true;
    await this.reload();
    this.unsubscribe = this.d.bus.subscribe('*', (e) => this.onEvent(e));
  }

  stop(): void {
    this.started = false;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.d.scheduler.cancelAll('automations');
  }

  /** Wait for runs that were set off (tests). */
  async settled(): Promise<void> {
    while (this.running.size) await Promise.all(this.running);
  }

  private async reload(): Promise<void> {
    const rows = await this.d.db.select().from(automations).orderBy(asc(automations.id));
    this.rules = rows.map(ruleOf);
    this.reschedule();
  }

  /** The times of day, in Colony's time zone: again after a rule or the zone changed. */
  reschedule(): void {
    if (!this.started) return;
    this.d.scheduler.cancelAll('automations');
    for (const rule of this.rules) {
      if (!rule.enabled || rule.trigger.kind !== 'time') continue;
      const { at, days } = rule.trigger;
      const [h, m] = at.split(':').map(Number);
      this.d.scheduler.cron(
        `${m} ${h} * * ${[...new Set(days)].sort().join(',')}`,
        () => void this.fire(rule, { key: '', what: rule.name, log: `At ${at}` }, true),
        { owner: 'automations', name: `automation-${rule.id}` },
      );
    }
  }

  // ---- keeping them ------------------------------------------------------------------------

  async list(): Promise<AutomationView[]> {
    const { db } = this.d;
    const rows = await db
      .select()
      .from(automations)
      .orderBy(asc(automations.name), asc(automations.id));
    const newest = db
      .select({ id: max(automationRuns.id) })
      .from(automationRuns)
      .groupBy(automationRuns.automationId);
    const last = new Map(
      (await db.select().from(automationRuns).where(inArray(automationRuns.id, newest))).map(
        (r) => [r.automationId, runView(r)],
      ),
    );
    return rows.map((r) => viewOf(r, last.get(r.id) ?? null));
  }

  async runs(id: number): Promise<RunView[]> {
    await this.get(id);
    const rows = await this.d.db
      .select()
      .from(automationRuns)
      .where(eq(automationRuns.automationId, id))
      .orderBy(desc(automationRuns.id))
      .limit(AUTOMATION_LIMITS.runsShown);
    return rows.map(runView);
  }

  private async get(id: number): Promise<Rule> {
    const [r] = await this.d.db.select().from(automations).where(eq(automations.id, id));
    if (!r) throw new AutomationError('not_found', `There's no automation ${id}.`);
    return ruleOf(r);
  }

  /** Everything it names has to exist, so that it doesn't fail the first time it matters. */
  private async check(input: AutomationInput): Promise<void> {
    if (input.steps.some((s) => s.kind === 'action') && !input.approved)
      throw new AutomationError(
        'not_approved',
        'Its actions run without anyone there to confirm them. Agree to that first.',
      );
    // One that is off may name what is gone: switching it off always works.
    if (!input.enabled) return;
    const invalid = (message: string) => new AutomationError('invalid', message);
    const t = input.trigger;
    if (t.kind === 'event') {
      if (NOISY_EVENTS.has(t.type)) throw invalid(`"${t.type}" happens too often to act on.`);
      if (!this.d.bus.declared().some((e) => e.type === t.type))
        throw invalid(`No installed module has the event "${t.type}".`);
    }
    if (t.kind === 'alert') {
      const [r] = await this.d.db
        .select({ id: alertRules.id })
        .from(alertRules)
        .where(eq(alertRules.id, t.ruleId));
      if (!r) throw invalid('That alert rule no longer exists.');
    }
    if (t.kind === 'status' && (await this.d.nameOf(t.subject).catch(() => null)) === null)
      throw invalid('What it watches no longer exists.');
    for (const s of input.steps) {
      if (s.kind === 'action') {
        const action = this.d.actions.get(s.action);
        if (action && !automatable(action))
          throw invalid(`"${action.name}" can't be used in an automation.`);
        await this.d.actions.check(s.action, s.target, s.params).catch((err: unknown) => {
          throw err instanceof ActionError ? invalid(err.message) : err;
        });
        if (
          s.target?.startsWith('integration:') &&
          !(await this.d.nameOf(s.target).catch(() => null))
        )
          throw invalid('The integration of an action no longer exists.');
      }
      if (s.kind === 'screen') {
        const there =
          'boardId' in s.show
            ? await this.d.db.$count(boards, eq(boards.id, s.show.boardId))
            : await this.d.db.$count(playlists, eq(playlists.id, s.show.playlistId));
        if (!there) throw invalid('The board or playlist to show no longer exists.');
      }
    }
  }

  async create(input: AutomationInput, actor: Actor): Promise<AutomationView> {
    if ((await this.d.db.$count(automations)) >= AUTOMATION_LIMITS.max)
      throw new AutomationError(
        'limit',
        `Colony keeps at most ${AUTOMATION_LIMITS.max} automations.`,
      );
    await this.check(input);
    const [row] = await this.d.db
      .insert(automations)
      .values({ ...input, updatedAt: new Date() })
      .returning();
    await this.reload();
    await this.audit(actor, 'automation.create', row!);
    return viewOf(row!, null);
  }

  async update(id: number, input: AutomationInput, actor: Actor): Promise<void> {
    const before = await this.get(id);
    await this.check(input);
    const again =
      (input.enabled && !before.enabled) ||
      JSON.stringify(before.trigger) !== JSON.stringify(input.trigger);
    const [row] = await this.d.db
      .update(automations)
      // Watching something else, or again: what is wrong already isn't news.
      .set({ ...input, updatedAt: new Date(), ...(again ? { seen: null } : {}) })
      .where(eq(automations.id, id))
      .returning();
    await this.reload();
    await this.audit(actor, 'automation.update', row!);
  }

  async delete(id: number, actor: Actor): Promise<void> {
    const [row] = await this.d.db.delete(automations).where(eq(automations.id, id)).returning();
    if (!row) throw new AutomationError('not_found', `There's no automation ${id}.`);
    this.recent.delete(id);
    await this.reload();
    await this.audit(actor, 'automation.delete', row);
  }

  private audit(actor: Actor, action: string, row: Row) {
    const steps = row.steps as Step[];
    return recordActivity(this.d.db, {
      actorType: actor.actorType,
      actorId: actor.actorId ?? null,
      action,
      subject: `automation:${row.id}`,
      result: 'ok',
      details: {
        name: row.name,
        enabled: row.enabled,
        actions: steps.flatMap((s) => (s.kind === 'action' ? [s.action] : [])),
      },
    });
  }

  // ---- triggers ----------------------------------------------------------------------------

  /** One pass over what has to be looked at: problems and statuses. */
  async evaluate(): Promise<void> {
    if (this.evaluating) return;
    this.evaluating = true;
    try {
      const on = this.rules.filter((r) => r.enabled);
      const problems = on.filter((r) => r.trigger.kind === 'problem');
      const jobs: [Rule, () => Promise<unknown>][] = on
        .filter((r) => r.trigger.kind === 'status')
        .map((r) => [r, () => this.lookAtStatus(r)]);
      if (problems.length) {
        const list = await this.d.attention.list().catch((err: unknown) => {
          this.d.log.warn({ err }, 'automations: no list of problems');
          return null;
        });
        // During maintenance the list leaves things out, which doesn't mean they're fixed.
        const quiet = (await this.d.notify.listWindows()).some((w) => w.active);
        if (list)
          for (const r of problems) jobs.push([r, () => this.lookAtProblems(r, list, quiet)]);
      }
      for (const [rule, look] of jobs) {
        await look().catch((err: unknown) =>
          this.d.log.warn({ err, automation: rule.id }, 'automation trigger failed'),
        );
      }
    } finally {
      this.evaluating = false;
    }
  }

  private async lookAtProblems(rule: Rule, list: AttentionList, quiet: boolean): Promise<void> {
    const t = rule.trigger as Trigger & { kind: 'problem' };
    const now = this.now();
    const before = rule.seen as SeenProblems | null;
    const seen: SeenProblems = {};
    const ended: [string, SeenProblem][] = [];
    const wanted = list.items.filter(
      (i) =>
        (!t.source || lower(i.source) === lower(t.source)) &&
        (!t.contains || lower(`${i.title} ${i.detail ?? ''}`).includes(lower(t.contains))),
    );
    for (const i of wanted) {
      const old = before?.[i.key];
      const s: SeenProblem = {
        title: i.title,
        ...(i.detail ? { detail: i.detail } : {}),
        source: i.source,
        since: old?.since ?? now,
        // The first look only notes what is wrong already.
        counted: old?.counted ?? before === null,
      };
      if (!s.counted && now - s.since >= t.forMin * 60_000) {
        // One the cooldown holds back stays uncounted: it runs later, if it's still there.
        s.counted = t.when === 'ends' || this.fire(rule, causeOf(i.key, s));
      }
      seen[i.key] = s;
    }
    for (const [key, s] of Object.entries(before ?? {})) {
      if (seen[key]) continue;
      const known = this.stillKnown(key, s, list, quiet);
      if (known === 'unsure') seen[key] = s;
      else if (known === 'fixed' && s.counted) ended.push([key, s]);
    }
    if (t.when === 'ends')
      for (const [key, s] of ended)
        this.fire(rule, causeOf(key, { ...s, title: `Fixed: ${s.title}` }));
    await this.remember(rule, seen);
  }

  /** A problem that isn't in the list any more: is it over, or did nobody look? */
  private stillKnown(
    key: string,
    s: SeenProblem,
    list: AttentionList,
    quiet: boolean,
  ): 'fixed' | 'unsure' | 'gone' {
    if (quiet || list.more > 0 || list.unchecked.includes(s.source)) return 'unsure';
    const at = key.slice(0, key.indexOf(':'));
    if (at === 'status' || at === 'alert') return 'fixed';
    const running = this.d.moduleRunning(at);
    return running === null ? 'gone' : running ? 'fixed' : 'unsure';
  }

  private async lookAtStatus(rule: Rule): Promise<void> {
    const t = rule.trigger as Trigger & { kind: 'status' };
    const s = await this.d.status.get(t.subject);
    if (s.state === 'unknown') return;
    const now = this.now();
    const before = rule.seen as SeenStatus | null;
    // "Degraded" still answers: that is neither going down nor something to come back from.
    const is = (s.state === 'down') === (t.state === 'down');
    if (!is) return this.remember(rule, { since: null, counted: false } satisfies SeenStatus);
    const seen: SeenStatus = {
      since: before?.since ?? now,
      counted: before?.counted ?? true,
    };
    if (!seen.counted && now - seen.since! >= t.forMin * 60_000) {
      if (t.state === 'down' && (await this.d.notify.maintenanceFor(t.subject))) return;
      const name = (await this.d.nameOf(t.subject)) ?? t.subject;
      seen.counted = this.fire(rule, {
        key: t.subject,
        subject: t.subject,
        what: t.state === 'down' ? `${name} is down` : `${name} is back`,
        ...(s.reason ? { detail: s.reason } : {}),
        values: { name },
      });
    }
    await this.remember(rule, seen);
  }

  private async remember(rule: Rule, seen: SeenProblems | SeenStatus): Promise<void> {
    if (JSON.stringify(rule.seen) === JSON.stringify(seen)) return;
    rule.seen = seen;
    // Not over a change made in the meantime, which starts afresh.
    await this.d.db
      .update(automations)
      .set({ seen })
      .where(and(eq(automations.id, rule.id), eq(automations.updatedAt, rule.updatedAt)));
  }

  private async onEvent(e: ColonyEvent): Promise<void> {
    if (NOISY_EVENTS.has(e.type)) return;
    const values = plainValues(e.payload);
    for (const rule of this.rules) {
      const t = rule.trigger;
      if (!rule.enabled) continue;
      if (t.kind === 'alert') {
        if (e.type !== `alert.${t.when}` || values.ruleId !== String(t.ruleId)) continue;
        const name = e.subject ? await this.d.nameOf(e.subject).catch(() => null) : null;
        const what = `${name ? `${name}: ` : ''}${values.rule}`;
        this.fire(rule, {
          key: e.subject ?? '',
          ...(e.subject ? { subject: e.subject } : {}),
          what: t.when === 'fired' ? what : `Resolved: ${what}`,
          ...(values.value ? { detail: `The value is ${values.value}.` } : {}),
          values: { ...values, ...(name ? { name } : {}) },
        });
      } else if (t.kind === 'event' && t.type === e.type) {
        if (!Object.entries(t.match).every(([k, v]) => lower(values[k] ?? '') === lower(v)))
          continue;
        const declared = this.d.bus
          .declared()
          .find((d) => d.type === e.type && d.source === e.source);
        this.fire(rule, {
          key: `${e.subject ?? ''} ${values.name ?? ''}`,
          ...(e.subject ? { subject: e.subject } : {}),
          what: declared?.description?.replace(/\.$/, '') ?? e.type,
          detail: (declared?.fields ?? [])
            .flatMap((f) => (values[f.key] ? [`${f.title ?? f.key}: ${values[f.key]}`] : []))
            .join(', '),
          values,
        });
      }
    }
  }

  // ---- running -----------------------------------------------------------------------------

  /** Run it for this cause. False: it ran for the same thing too short a time ago. */
  private fire(rule: Rule, cause: Cause, always = false): boolean {
    const now = this.now();
    const key = `${rule.id} ${cause.key}`;
    const last = this.ran.get(key);
    if (!always && last !== undefined && now - last < rule.cooldownMin * 60_000) return false;
    this.ran.set(key, now);
    if (this.ran.size > 5000)
      for (const [k, at] of this.ran) if (now - at > 24 * HOUR) this.ran.delete(k);

    const recent = (this.recent.get(rule.id) ?? []).filter((at) => now - at < HOUR);
    if (recent.length >= AUTOMATION_LIMITS.runsPerHour) {
      if (now - (this.heldAt.get(rule.id) ?? -Infinity) >= HOUR) {
        this.heldAt.set(rule.id, now);
        this.track(this.record(rule, cause, now, 'held', []));
      }
      return true;
    }
    this.recent.set(rule.id, [...recent, now]);
    this.track(this.perform(rule, cause));
    return true;
  }

  private track(p: Promise<unknown>) {
    const run = p
      .catch((err: unknown) => this.d.log.warn({ err }, 'automation run failed'))
      .finally(() => this.running.delete(run));
    this.running.add(run);
  }

  /** "Run now": every step for real, whatever the trigger says. */
  async runNow(id: number, by: string): Promise<RunView> {
    const rule = await this.get(id);
    return this.perform(rule, { key: '', what: rule.name, log: `Run by ${by}` });
  }

  private async perform(rule: Rule, cause: Cause): Promise<RunView> {
    const at = this.now();
    const results: StepResult[] = [];
    // In order, and one that fails doesn't keep the rest from running: the notification that
    // comes after a restart matters most when the restart failed.
    for (const step of rule.steps) {
      const done = results.map((r) => r.message).filter(Boolean);
      results.push(
        await this.step(rule, step, cause, done.join(' '), at).catch((err: unknown) => ({
          status: 'error' as const,
          message: err instanceof Error ? err.message : String(err),
        })),
      );
    }
    const status = results.some((r) => r.status === 'error') ? 'error' : 'ok';
    return this.record(rule, cause, at, status, results);
  }

  private async record(
    rule: Rule,
    cause: Cause,
    at: number,
    status: RunView['status'],
    results: StepResult[],
  ): Promise<RunView> {
    const text = cause.log ?? [cause.what, cause.detail].filter(Boolean).join(' · ');
    const [row] = await this.d.db
      .insert(automationRuns)
      .values({
        automationId: rule.id,
        startedAt: new Date(at),
        cause: text.slice(0, 500),
        status,
        results: results.map((r) => ({ ...r, message: r.message.slice(0, 500) })),
      })
      .returning();
    await recordActivity(this.d.db, {
      actorType: 'system',
      actorId: 'core:automations',
      action: status === 'held' ? 'automation.held' : 'automation.ran',
      subject: `automation:${rule.id}`,
      result: status === 'error' ? 'error' : 'ok',
      details: { name: rule.name, cause: text.slice(0, 500) },
    });
    return runView(row!);
  }

  private async step(
    rule: Rule,
    step: Step,
    cause: Cause,
    result: string,
    at: number,
  ): Promise<StepResult> {
    if (step.kind === 'notify') {
      const values = {
        ...cause.values,
        what: cause.what,
        detail: cause.detail ?? '',
        result,
      };
      const body = step.body
        ? fill(step.body, values)
        : [cause.detail, result].filter(Boolean).join('\n');
      const r = await this.d.notify.send(
        'core:automations',
        {
          title: step.title ? fill(step.title, values) : cause.what,
          ...(body ? { body } : {}),
          severity: step.severity,
          ...(cause.subject ? { subject: cause.subject } : {}),
          // The automation has a cooldown of its own.
          dedupKey: `automation:${rule.id}:${cause.key}:${at}:${rule.steps.indexOf(step)}`,
        },
        { channelIds: step.channelIds },
      );
      if (r.result === 'suppressed')
        return { status: 'skipped', message: 'Held back by maintenance.' };
      if (r.result !== 'sent')
        return { status: 'error', message: 'Too many notifications at once.' };
      return r.channels
        ? { status: 'ok', message: '' }
        : { status: 'error', message: 'No notification channel is set up for this.' };
    }

    if (step.kind === 'action') {
      const actor: ActionActor = {
        type: 'system',
        id: `automation:${rule.id}`,
        role: 'system',
        name: rule.name,
      };
      const action = this.d.actions.get(step.action);
      if (action && !automatable(action))
        return { status: 'error', message: `"${action.name}" can't be used in an automation.` };
      const r = await this.d.actions.run(
        actor,
        step.action,
        { target: step.target, params: step.params, via: 'automation' },
        { preapproved: rule.approved },
      );
      if (r.status === 'confirm')
        return { status: 'error', message: 'This action needs a yes: save the automation again.' };
      return {
        status: r.status,
        message: r.message ?? (r.status === 'ok' ? '' : `${action?.name ?? step.action} failed.`),
      };
    }

    return this.show(step);
  }

  private async show(step: Step & { kind: 'screen' }): Promise<StepResult> {
    const live = this.d.live();
    const on = live.screens().filter((s) => !step.screen || lower(s.name) === lower(step.screen));
    if (!on.length)
      return {
        status: 'skipped',
        message: step.screen ? `No screen named ${step.screen} is on.` : 'No screen is on.',
      };
    let told = 0;
    let hidden = 0;
    for (const s of on) {
      let command: ScreenCommand;
      if ('boardId' in step.show) {
        // Never a board that the person signed in there may not see.
        if (!(await this.d.boards.visibleTo(step.show.boardId, s.userId))) {
          hidden++;
          continue;
        }
        command = { type: 'show', boardId: step.show.boardId };
      } else {
        if (!(await this.d.db.$count(playlists, eq(playlists.id, step.show.playlistId))))
          return { status: 'error', message: 'The playlist no longer exists.' };
        command = { type: 'play', playlistId: step.show.playlistId };
      }
      if (live.tellScreen(s, command)) told++;
    }
    if (told) return { status: 'ok', message: '' };
    return hidden
      ? { status: 'error', message: "Whoever is signed in on that screen can't see this board." }
      : { status: 'skipped', message: 'The screen went away.' };
  }

  async prune(): Promise<void> {
    const cutoff = new Date(this.now() - AUTOMATION_LIMITS.keepRunsDays * 24 * HOUR);
    await this.d.db.delete(automationRuns).where(lt(automationRuns.startedAt, cutoff));
  }
}

const causeOf = (key: string, s: SeenProblem): Cause => ({
  key,
  what: s.title,
  ...(s.detail ? { detail: s.detail } : {}),
  values: { source: s.source },
});

function ruleOf(r: Row): Rule {
  return {
    id: r.id,
    name: r.name,
    enabled: r.enabled,
    trigger: r.trigger as Trigger,
    steps: r.steps as Step[],
    cooldownMin: r.cooldownMin,
    approved: r.approved,
    seen: r.seen,
    updatedAt: r.updatedAt,
  };
}

function viewOf(r: Row, lastRun: RunView | null): AutomationView {
  const { id, name, enabled, trigger, steps, cooldownMin, approved } = ruleOf(r);
  return { id, name, enabled, trigger, steps, cooldownMin, approved, lastRun };
}

function runView(r: typeof automationRuns.$inferSelect): RunView {
  return {
    id: r.id,
    startedAt: r.startedAt.toISOString(),
    cause: r.cause,
    status: r.status,
    results: r.results as StepResult[],
  };
}
