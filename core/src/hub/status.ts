import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import type { StatusState } from '@colony/sdk';
import { recordActivity } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import { statusCurrent } from '../db/schema/index.js';
import type { EventBus } from './events.js';

/**
 * The status model (ARCHITECTURE §5.4). Reporters set the state of a subject; a state
 * *transition* writes one activity entry and publishes `status.changed`. Rollups take the
 * worst state over a subject's reports and its children; `unknown` never counts as a problem.
 */

export interface StatusReport {
  subject: string;
  source: string;
  state: StatusState;
  reason: string | null;
  parent: string | null;
  changedAt: Date;
  checkedAt: Date;
}

export interface RolledUp {
  subject: string;
  state: StatusState;
  reason: string | null;
  changedAt: Date | null;
  checkedAt: Date | null;
  reports: StatusReport[];
}

const RANK: Record<StatusState, number> = { unknown: 0, up: 1, degraded: 2, down: 3 };

/** Worst state, ignoring unknown unless that's all there is. */
export function worst(states: StatusState[]): StatusState {
  let best: StatusState = 'unknown';
  for (const s of states) if (RANK[s] > RANK[best]) best = s;
  return best;
}

export const SUBJECT = /^(core|backup|[a-z][a-z0-9-]*:[^\s]{1,200})$/;

export class StatusService {
  constructor(
    private readonly db: Db,
    private readonly bus: EventBus,
  ) {}

  /** Record a report; returns true when the state changed. */
  async set(input: {
    subject: string;
    source: string;
    state: StatusState;
    reason?: string | null;
    parent?: string | null;
  }): Promise<boolean> {
    if (!SUBJECT.test(input.subject)) throw new Error(`Invalid status subject "${input.subject}".`);
    const reason = input.reason?.slice(0, 500) ?? null;
    const parent = input.parent ?? null;
    const prev = await this.db.transaction(async (tx) => {
      const [old] = await tx
        .select({ state: statusCurrent.state })
        .from(statusCurrent)
        .where(
          and(eq(statusCurrent.subject, input.subject), eq(statusCurrent.source, input.source)),
        )
        .for('update');
      const changed = !old || old.state !== input.state;
      await tx
        .insert(statusCurrent)
        .values({
          subject: input.subject,
          source: input.source,
          state: input.state,
          reason,
          parent,
        })
        .onConflictDoUpdate({
          target: [statusCurrent.subject, statusCurrent.source],
          set: {
            state: input.state,
            reason,
            parent,
            checkedAt: sql`now()`,
            ...(changed ? { changedAt: sql`now()` } : {}),
          },
        });
      return { old: old?.state ?? null, changed };
    });
    // A brand-new subject reporting `unknown` isn't news.
    const transition = prev.changed && !(prev.old === null && input.state === 'unknown');
    if (transition) {
      await recordActivity(this.db, {
        actorType: input.source.startsWith('module:') ? 'module' : 'system',
        actorId: input.source,
        action: 'status.changed',
        subject: input.subject,
        result: 'ok',
        details: { from: prev.old, to: input.state, ...(reason ? { reason } : {}) },
      });
      this.bus.publish({
        type: 'status.changed',
        source: 'core',
        subject: input.subject,
        payload: {
          subject: input.subject,
          reportedBy: input.source,
          from: prev.old,
          to: input.state,
          reason,
        },
      });
    }
    return transition;
  }

  /** Drop reports (a module was disabled or removed). */
  async clear(filter: { subject?: string; source?: string }): Promise<void> {
    const conds = [];
    if (filter.subject) conds.push(eq(statusCurrent.subject, filter.subject));
    if (filter.source) conds.push(eq(statusCurrent.source, filter.source));
    if (!conds.length) return;
    await this.db.delete(statusCurrent).where(and(...conds));
  }

  /** A subject's rolled-up status: its own reports plus all descendants (via `parent`). */
  async get(subject: string): Promise<RolledUp> {
    const rows = await this.db.execute<{
      subject: string;
      source: string;
      state: StatusState;
      reason: string | null;
      parent: string | null;
      changed_at: Date;
      checked_at: Date;
    }>(sql`
      WITH RECURSIVE tree(subject) AS (
        -- Start from the name, not its rows: a device often has no reports of its own,
        -- only children (its agent, its VMs) that name it as their parent.
        SELECT ${subject}::text
        UNION
        SELECT s.subject FROM core.status_current s JOIN tree t ON s.parent = t.subject
      )
      SELECT s.* FROM core.status_current s JOIN tree t ON s.subject = t.subject LIMIT 5000`);
    const reports: StatusReport[] = rows.rows.map((r) => ({
      subject: r.subject,
      source: r.source,
      state: r.state,
      reason: r.reason,
      parent: r.parent,
      changedAt: new Date(r.changed_at),
      checkedAt: new Date(r.checked_at),
    }));
    return rollup(subject, reports);
  }

  async getMany(subjects: string[]): Promise<Map<string, RolledUp>> {
    const out = new Map<string, RolledUp>();
    for (const s of subjects) out.set(s, await this.get(s));
    return out;
  }

  /** How many subjects have a known state. */
  async known(): Promise<number> {
    const [r] = await this.db
      .select({ n: sql<number>`count(DISTINCT ${statusCurrent.subject})::int` })
      .from(statusCurrent)
      .where(ne(statusCurrent.state, 'unknown'));
    return r?.n ?? 0;
  }

  /** Every subject that's currently degraded or down (worst report per subject). */
  async problems(): Promise<RolledUp[]> {
    const rows = await this.db
      .select()
      .from(statusCurrent)
      .where(inArray(statusCurrent.state, ['degraded', 'down']));
    const bySubject = new Map<string, StatusReport[]>();
    for (const r of rows) {
      const list = bySubject.get(r.subject) ?? [];
      list.push(r);
      bySubject.set(r.subject, list);
    }
    return [...bySubject.entries()]
      .map(([s, reports]) => rollup(s, reports))
      .sort((a, b) => RANK[b.state] - RANK[a.state] || a.subject.localeCompare(b.subject));
  }
}

function rollup(subject: string, reports: StatusReport[]): RolledUp {
  if (!reports.length)
    return { subject, state: 'unknown', reason: null, changedAt: null, checkedAt: null, reports };
  const state = worst(reports.map((r) => r.state));
  const culprit = reports
    .filter((r) => r.state === state)
    .sort((a, b) => b.changedAt.getTime() - a.changedAt.getTime())[0];
  return {
    subject,
    state,
    reason: culprit?.reason ?? null,
    changedAt: culprit?.changedAt ?? null,
    checkedAt: new Date(Math.max(...reports.map((r) => r.checkedAt.getTime()))),
    reports,
  };
}
