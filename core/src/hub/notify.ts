import type { Notification } from '@colony/sdk';
import { recordActivity } from '../activity/activity.js';
import type { Db } from '../db/client.js';

/**
 * Notifications (ARCHITECTURE §5.11). Until Phase 7 adds channels (Discord, email) and the
 * alert engine, they're recorded in the activity log only, but the contract is final: dedup
 * by key within a cooldown, and a per-source rate limit so a buggy module can't flood.
 */

export const NOTIFY_LIMITS = {
  cooldownMs: 15 * 60_000,
  perSourcePerMinute: 20,
  titleMax: 200,
  bodyMax: 4000,
};

export type NotifyResult = 'sent' | 'deduplicated' | 'rate_limited';

export class NotifyService {
  private readonly recent = new Map<string, number>();
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  async send(source: string, n: Notification): Promise<NotifyResult> {
    const now = this.now();
    const w = this.windows.get(source);
    if (!w || now - w.start >= 60_000) this.windows.set(source, { start: now, count: 1 });
    else if (++w.count > NOTIFY_LIMITS.perSourcePerMinute) return 'rate_limited';

    const key = `${source}|${n.dedupKey ?? `${n.subject ?? ''}|${n.title}`}`;
    const last = this.recent.get(key);
    if (last !== undefined && now - last < NOTIFY_LIMITS.cooldownMs) return 'deduplicated';
    this.recent.set(key, now);
    if (this.recent.size > 5000) {
      for (const [k, t] of this.recent)
        if (now - t >= NOTIFY_LIMITS.cooldownMs) this.recent.delete(k);
    }

    await recordActivity(this.db, {
      actorType: source.startsWith('module:') ? 'module' : 'system',
      actorId: source,
      action: 'notification.sent',
      subject: n.subject ?? null,
      result: 'ok',
      details: {
        title: n.title.slice(0, NOTIFY_LIMITS.titleMax),
        ...(n.body ? { body: n.body.slice(0, NOTIFY_LIMITS.bodyMax) } : {}),
        severity: n.severity ?? 'info',
        channels: [],
      },
    });
    return 'sent';
  }
}
