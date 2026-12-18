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
