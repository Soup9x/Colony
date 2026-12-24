import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { InboxAddress, InboxMessage } from '@colony/sdk';
import { RpcError } from '@colony/sdk/ipc';
import type { Db } from '../db/client.js';
import { moduleInbox } from '../db/schema/index.js';
import type { ModuleWorker } from './worker.js';

/**
 * sdk.inbox: addresses of a module's own that other machines send to (ARCHITECTURE §5.12). Like
 * an incoming webhook, but what arrives goes to that one module and is neither an event nor
 * logged: it may hold things nobody else should read. Only the SHA-256 of a token is kept.
 */
export const INBOX_LIMITS = {
  perModule: 50,
  bodyBytes: 1024 * 1024,
  perMinute: 600,
  /** Being handled at a time, per module. */
  concurrency: 20,
  timeoutMs: 10_000,
  answerBytes: 64 * 1024,
};

export type InboxTarget = { id: string; name: string; moduleId: string };
type Refusal = 'bad' | 'busy';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export class ModuleInbox {
  private readonly windows = new Map<string, { start: number; count: number }>();
  private readonly running = new Map<string, number>();

  constructor(
    private readonly db: Db,
    private readonly getWorker: (moduleId: string) => ModuleWorker | null,
    private readonly now: () => number = Date.now,
  ) {}

  async create(moduleId: string, name: string): Promise<InboxAddress & { token: string }> {
    const have = await this.db.$count(moduleInbox, eq(moduleInbox.moduleId, moduleId));
    if (have >= INBOX_LIMITS.perModule)
      throw new RpcError(`Too many addresses (max ${INBOX_LIMITS.perModule}).`, 'ERR_LIMIT');
    const id = randomBytes(6).toString('hex');
    const token = randomBytes(24).toString('base64url');
    const [row] = await this.db
      .insert(moduleInbox)
      .values({ id, moduleId, name, tokenHash: sha256(token) })
      .returning();
    return { ...view(row!), token };
  }

  async list(moduleId: string): Promise<InboxAddress[]> {
    const rows = await this.db
      .select()
      .from(moduleInbox)
      .where(eq(moduleInbox.moduleId, moduleId))
      .orderBy(asc(moduleInbox.createdAt), asc(moduleInbox.id));
    return rows.map(view);
  }

  async remove(moduleId: string, id: string): Promise<void> {
    await this.db
      .delete(moduleInbox)
      .where(and(eq(moduleInbox.id, id), eq(moduleInbox.moduleId, moduleId)));
    this.windows.delete(id);
  }

  /** Who a call is for, before its body is read. */
  async check(
    id: string,
    token: string | undefined,
  ): Promise<{ to: InboxTarget } | { why: Refusal }> {
    if (!/^[0-9a-f]{12}$/.test(id) || !token) return { why: 'bad' };
    const [row] = await this.db.select().from(moduleInbox).where(eq(moduleInbox.id, id));
    if (!row || !timingSafeEqual(Buffer.from(row.tokenHash), Buffer.from(sha256(token))))
      return { why: 'bad' };
    const now = this.now();
    const w = this.windows.get(id);
    if (!w || now - w.start >= 60_000) this.windows.set(id, { start: now, count: 1 });
    else if (++w.count > INBOX_LIMITS.perMinute) return { why: 'busy' };
    // Noted at most once a minute.
    if (!row.lastReceivedAt || now - row.lastReceivedAt.getTime() > 60_000)
      await this.db
        .update(moduleInbox)
        .set({ lastReceivedAt: new Date(now) })
        .where(eq(moduleInbox.id, id));
    return { to: { id, name: row.name, moduleId: row.moduleId } };
  }

  /** Hand it to the module. `unavailable`: it isn't running, or has too much to do. */
  async deliver(
    to: InboxTarget,
    message: Omit<InboxMessage, 'address'>,
  ): Promise<{ answer: unknown } | { why: 'unavailable' | 'failed'; error?: string }> {
    const worker = this.getWorker(to.moduleId);
    const n = this.running.get(to.moduleId) ?? 0;
    if (!worker || n >= INBOX_LIMITS.concurrency) return { why: 'unavailable' };
    this.running.set(to.moduleId, n + 1);
    try {
      const answer = await worker.call(
        'receive',
        { address: { id: to.id, name: to.name }, ...message },
        INBOX_LIMITS.timeoutMs,
      );
      if (Buffer.byteLength(JSON.stringify(answer ?? null)) > INBOX_LIMITS.answerBytes)
        return { why: 'failed', error: 'its answer is too large' };
      return { answer };
    } catch (err) {
      return { why: 'failed', error: (err as Error).message };
    } finally {
      this.running.set(to.moduleId, this.running.get(to.moduleId)! - 1);
    }
  }
}

const view = (r: typeof moduleInbox.$inferSelect): InboxAddress => ({
  id: r.id,
  name: r.name,
  path: `/api/v1/inbox/${r.id}`,
  createdAt: r.createdAt.toISOString(),
  lastReceivedAt: r.lastReceivedAt?.toISOString() ?? null,
});
