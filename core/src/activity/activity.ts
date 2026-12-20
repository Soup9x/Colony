import { and, desc, eq, gte, like, lt, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { activityLog } from '../db/schema/index.js';

export type ActivityEntry = {
  actorType: 'user' | 'system' | 'module' | 'agent' | 'anonymous' | 'cli';
  actorId?: string | null;
  action: string;
  subject?: string | null;
  result: 'ok' | 'error' | 'denied';
  details?: Record<string, unknown>;
  ip?: string | null;
};

/**
 * The single way to write to the activity log. Never throws: losing an audit line must
 * not break the action being audited, but the failure is logged.
 */
export async function recordActivity(
  db: Db,
  entry: ActivityEntry,
  log?: { error: (o: object, m: string) => void },
): Promise<void> {
  try {
    await db.insert(activityLog).values({
      actorType: entry.actorType,
      actorId: entry.actorId ?? null,
      action: entry.action,
      subject: entry.subject ?? null,
      result: entry.result,
      details: entry.details ?? {},
      ip: entry.ip ?? null,
    });
  } catch (err) {
    log?.error({ err, action: entry.action }, 'failed to write activity log');
  }
}

export const ACTIVITY_LIMITS = {
  /** Entries older than this are dropped by the daily housekeeping job. */
  retentionDays: 365,
  /** ...and so are the oldest ones beyond this many, whatever their age. */
  maxRows: 1_000_000,
};

/** Trim the log to its retention window and row limit. Returns how many entries went. */
export async function pruneActivity(db: Db, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - ACTIVITY_LIMITS.retentionDays * 86_400_000);
  const old = await db.delete(activityLog).where(lt(activityLog.time, cutoff));
  // The newest `maxRows` stay: everything up to the id just beyond them goes.
  const extra = await db.delete(activityLog).where(
    sql`${activityLog.id} <= (
      SELECT a.id FROM ${activityLog} a
      ORDER BY a.id DESC OFFSET ${ACTIVITY_LIMITS.maxRows} LIMIT 1
    )`,
  );
  return (old.rowCount ?? 0) + (extra.rowCount ?? 0);
}

export interface ActivityQuery {
  /** Free text: words must all match (action, subject, actor, details). */
  q?: string;
  actorType?: ActivityEntry['actorType'];
  actorId?: string;
  /** Exact subject, or a kind prefix ending in ':' ("module:"). */
  subject?: string;
  /** Exact action, or a prefix ending in '.' ("module."). */
  action?: string;
  result?: ActivityEntry['result'];
  since?: Date;
  until?: Date;
  /** Keyset cursor: only entries with a smaller id. */
  before?: number;
  limit?: number;
}

export type ActivityRow = typeof activityLog.$inferSelect;

/** Newest first, keyset-paginated. Returns the rows and the cursor for the next page. */
export async function searchActivity(
  db: Db,
  f: ActivityQuery,
): Promise<{ items: ActivityRow[]; next: number | null }> {
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const conds: SQL[] = [];
  const words = (f.q ?? '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}_]+/u)
    .filter(Boolean)
    .slice(0, 10);
  if (words.length) {
    // Prefix match on each word; words are sanitized above so the tsquery can't be malformed.
    const tsq = words.map((w) => `${w}:*`).join(' & ');
    conds.push(sql`search @@ to_tsquery('simple', ${tsq})`);
  }
  if (f.actorType) conds.push(eq(activityLog.actorType, f.actorType));
  if (f.actorId) conds.push(eq(activityLog.actorId, f.actorId));
  if (f.subject)
    conds.push(
      f.subject.endsWith(':')
        ? like(activityLog.subject, `${escapeLike(f.subject)}%`)
        : eq(activityLog.subject, f.subject),
    );
  if (f.action)
    conds.push(
      f.action.endsWith('.')
        ? like(activityLog.action, `${escapeLike(f.action)}%`)
        : eq(activityLog.action, f.action),
    );
  if (f.result) conds.push(eq(activityLog.result, f.result));
  if (f.since) conds.push(gte(activityLog.time, f.since));
  if (f.until) conds.push(lt(activityLog.time, f.until));
  if (f.before) conds.push(lt(activityLog.id, f.before));
  const items = await db
    .select()
    .from(activityLog)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(activityLog.id))
    .limit(limit + 1);
  const more = items.length > limit;
  if (more) items.pop();
  return { items, next: more ? (items.at(-1)?.id ?? null) : null };
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}
