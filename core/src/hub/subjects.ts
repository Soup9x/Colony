import { and, eq, like, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { statusCurrent } from '../db/schema/index.js';

const MAX_DEPTH = 32;

/**
 * Which devices a status subject belongs to, for maintenance windows and parent/child
 * suppression. `device:<id>` is that device; other subjects use the device their status
 * rolls up into (status_current.parent) or the `resolve` hook (agents, containers).
 */
export class SubjectGraph {
  constructor(
    private readonly db: Db,
    private readonly resolve: (subject: string) => Promise<number | null> = async () => null,
  ) {}

  async deviceOf(subject: string): Promise<number | null> {
    const direct = /^device:(\d+)$/.exec(subject);
    if (direct) return Number(direct[1]);
    const [row] = await this.db
      .select({ parent: statusCurrent.parent })
      .from(statusCurrent)
      .where(and(eq(statusCurrent.subject, subject), like(statusCurrent.parent, 'device:%')))
      .limit(1);
    const viaStatus = row?.parent ? /^device:(\d+)$/.exec(row.parent) : null;
    if (viaStatus) return Number(viaStatus[1]);
    return this.resolve(subject).catch(() => null);
  }

  /** The device's parents, nearest first (not the device itself). Cycle-safe. */
  async ancestors(deviceId: number): Promise<number[]> {
    const r = await this.db.execute<{ id: number }>(sql`
      WITH RECURSIVE up(id, parent_id, depth) AS (
        SELECT id, parent_id, 0 FROM core.devices WHERE id = ${deviceId}
        UNION ALL
        SELECT d.id, d.parent_id, up.depth + 1 FROM core.devices d
        JOIN up ON d.id = up.parent_id WHERE up.depth < ${MAX_DEPTH}
      )
      SELECT id FROM up WHERE depth > 0 ORDER BY depth`);
    const seen = new Set<number>([deviceId]);
    const out: number[] = [];
    for (const { id } of r.rows) {
      if (seen.has(Number(id))) break;
      seen.add(Number(id));
      out.push(Number(id));
    }
    return out;
  }

  /** The subject's device followed by its parents; empty if it has none. */
  async chain(subject: string): Promise<number[]> {
    const id = await this.deviceOf(subject);
    return id === null ? [] : [id, ...(await this.ancestors(id))];
  }
}
