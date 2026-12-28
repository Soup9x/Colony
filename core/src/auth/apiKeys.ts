import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { recordActivity } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import { apiKeys, users, webhooks } from '../db/schema/index.js';
import type { User } from './sessions.js';

/**
 * API keys and incoming webhooks (ARCHITECTURE §5.12). Both are random secrets shown once;
 * only their SHA-256 is stored (they're 192-bit random, so a fast hash is enough).
 */

/** `glance` is the narrowest: only `GET /glance`, for a key that lives on a phone. */
export const SCOPES = ['read', 'write', 'actions', 'glance'] as const;
export type Scope = (typeof SCOPES)[number];
export const API_LIMITS = {
  maxKeys: 50,
  maxHooks: 50,
  hookBodyBytes: 64 * 1024,
  hookPerMinute: 60,
};

const KEY_RE = /^colony_([0-9a-f]{12})_([A-Za-z0-9_-]{32})$/;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
const newId = () => randomBytes(6).toString('hex');
const newSecret = () => randomBytes(24).toString('base64url');

/**
 * Routes an API key can never call, whatever its scopes: accounts and sign-in, keys and
 * webhooks themselves, who has access to a board, Colony's own settings, installing code (modules, updates), restores,
 * agent enrollment and the update token. Keys are for reading Colony and for scripted changes
 * to boards, devices, alerts and the like; anything that could take over Colony needs a person.
 */
export const API_KEY_DENIED: RegExp[] = [
  /^\/api\/v1\/(auth|setup|users|api-keys|webhooks|settings)(\/|$)/,
  /^\/api\/v1\/modules\/(install|upload|:id\/upgrade)$/,
  /^\/api\/v1\/updates\/(install|token|settings)$/,
  // Deleting backups too: a key that can change data must not also remove the way back.
  /^\/api\/v1\/backups\/(settings|:id|:id\/restore)$/,
  /^\/api\/v1\/system\/heartbeat$/,
  /^\/api\/v1\/agents\/(tokens|settings)$/,
  // Who may see and change a board.
  /^\/api\/v1\/boards\/:id\/access$/,
  // An automation is a standing yes to running actions, which a key's scopes can't stand for.
  /^\/api\/v1\/automations(\/|$)/,
  /^\/api\/v1\/(export|import)$/,
  /^\/api\/v1\/icons\/from-site$/,
];
/** Routes that need the `actions` scope (they run actions on hosts, containers and modules). */
export const API_KEY_ACTIONS: RegExp[] = [/^\/api\/v1\/actions\/:key\/run$/];

/** Routes a key with only the `glance` scope can call; `read` covers them too. */
export const API_KEY_GLANCE: RegExp[] = [/^\/api\/v1\/glance$/];

export function apiKeyRule(method: string, url: string): 'denied' | Scope {
  if (API_KEY_DENIED.some((r) => r.test(url))) return 'denied';
  if (API_KEY_GLANCE.some((r) => r.test(url))) return 'glance';
  if (API_KEY_ACTIONS.some((r) => r.test(url))) return 'actions';
  return method === 'GET' || method === 'HEAD' ? 'read' : 'write';
}

export class ApiKeyError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid' | 'limit',
    message: string,
  ) {
    super(message);
  }
}

export const KeyCreate = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(SCOPES)).min(1).max(SCOPES.length),
  /** Days until it stops working; none = until revoked. */
  expiresInDays: z.number().int().min(1).max(3650).nullable().default(null),
});

export interface ApiKeyView {
  id: string;
  name: string;
  scopes: Scope[];
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
}

export interface WebhookView {
  id: string;
  name: string;
  enabled: boolean;
  received: number;
  lastReceivedAt: string | null;
  createdAt: string;
}

type Actor = { actorType: 'user'; actorId: string };

export class ApiKeyService {
  private readonly hookWindows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  // ---- keys --------------------------------------------------------------------------------

  async list(): Promise<ApiKeyView[]> {
    const rows = await this.db
      .select({ k: apiKeys, username: users.username })
      .from(apiKeys)
      .innerJoin(users, eq(users.id, apiKeys.userId))
      .orderBy(asc(apiKeys.createdAt));
    return rows.map(({ k, username }) => ({
      id: k.id,
      name: k.name,
      scopes: k.scopes as Scope[],
      createdBy: username,
      createdAt: k.createdAt.toISOString(),
      expiresAt: k.expiresAt?.toISOString() ?? null,
      lastUsedAt: k.lastUsedAt?.toISOString() ?? null,
      lastUsedIp: k.lastUsedIp,
    }));
  }

  /** Make a key; the token is returned only here. */
  async create(
    input: z.infer<typeof KeyCreate>,
    actor: Actor,
  ): Promise<{ key: ApiKeyView; token: string }> {
    if ((await this.db.$count(apiKeys)) >= API_LIMITS.maxKeys)
      throw new ApiKeyError('limit', `Colony keeps at most ${API_LIMITS.maxKeys} API keys.`);
    const id = newId();
    const secret = newSecret();
    await this.db.insert(apiKeys).values({
      id,
      name: input.name,
      secretHash: sha256(secret),
      scopes: [...new Set(input.scopes)],
      userId: actor.actorId,
      expiresAt: input.expiresInDays
        ? new Date(this.now() + input.expiresInDays * 86_400_000)
        : null,
    });
    await recordActivity(this.db, {
      ...actor,
      action: 'api-key.create',
      subject: `api-key:${id}`,
      result: 'ok',
      details: { name: input.name, scopes: input.scopes },
    });
    const key = (await this.list()).find((k) => k.id === id)!;
    return { key, token: `colony_${id}_${secret}` };
  }

  async revoke(id: string, actor: Actor): Promise<void> {
    const [row] = await this.db.delete(apiKeys).where(eq(apiKeys.id, id)).returning();
    if (!row) throw new ApiKeyError('not_found', `There's no API key ${id}.`);
    await recordActivity(this.db, {
      ...actor,
      action: 'api-key.revoke',
      subject: `api-key:${id}`,
      result: 'ok',
      details: { name: row.name },
    });
  }

  /** The key and its user for an Authorization header value, or null. */
  async verify(
    token: string,
    ip: string,
  ): Promise<{ id: string; name: string; scopes: Scope[]; user: User } | null> {
    const m = KEY_RE.exec(token);
    if (!m) return null;
    const [row] = await this.db
      .select({ k: apiKeys, user: users })
      .from(apiKeys)
      .innerJoin(users, eq(users.id, apiKeys.userId))
      .where(eq(apiKeys.id, m[1]!));
    if (!row || !same(row.k.secretHash, sha256(m[2]!))) return null;
    if (row.k.expiresAt && row.k.expiresAt.getTime() <= this.now()) return null;
    // Touch at most once a minute.
    if (!row.k.lastUsedAt || this.now() - row.k.lastUsedAt.getTime() > 60_000) {
      await this.db
        .update(apiKeys)
        .set({ lastUsedAt: new Date(this.now()), lastUsedIp: ip })
        .where(eq(apiKeys.id, row.k.id));
    }
    return { id: row.k.id, name: row.k.name, scopes: row.k.scopes as Scope[], user: row.user };
  }

  // ---- webhooks ----------------------------------------------------------------------------

  async listHooks(): Promise<WebhookView[]> {
    const rows = await this.db.select().from(webhooks).orderBy(asc(webhooks.createdAt));
    return rows.map((h) => ({
      id: h.id,
      name: h.name,
      enabled: h.enabled,
      received: h.received,
      lastReceivedAt: h.lastReceivedAt?.toISOString() ?? null,
      createdAt: h.createdAt.toISOString(),
    }));
  }

  async createHook(name: string, actor: Actor): Promise<{ hook: WebhookView; token: string }> {
    if ((await this.db.$count(webhooks)) >= API_LIMITS.maxHooks)
      throw new ApiKeyError('limit', `Colony keeps at most ${API_LIMITS.maxHooks} webhooks.`);
    const id = newId();
    const token = newSecret();
    await this.db.insert(webhooks).values({ id, name, tokenHash: sha256(token) });
    await recordActivity(this.db, {
      ...actor,
      action: 'webhook.create',
      subject: `webhook:${id}`,
      result: 'ok',
      details: { name },
    });
    return { hook: (await this.listHooks()).find((h) => h.id === id)!, token };
  }

  /** A new token; the old one stops working at once. */
  async rotateHook(id: string, actor: Actor): Promise<{ token: string }> {
    const token = newSecret();
    const [row] = await this.db
      .update(webhooks)
      .set({ tokenHash: sha256(token) })
      .where(eq(webhooks.id, id))
      .returning();
    if (!row) throw new ApiKeyError('not_found', `There's no webhook ${id}.`);
    await recordActivity(this.db, {
      ...actor,
      action: 'webhook.rotate',
      subject: `webhook:${id}`,
      result: 'ok',
    });
    return { token };
  }

  async updateHook(
    id: string,
    patch: { name?: string; enabled?: boolean },
    actor: Actor,
  ): Promise<WebhookView> {
    const [row] = await this.db.update(webhooks).set(patch).where(eq(webhooks.id, id)).returning();
    if (!row) throw new ApiKeyError('not_found', `There's no webhook ${id}.`);
    await recordActivity(this.db, {
      ...actor,
      action: 'webhook.update',
      subject: `webhook:${id}`,
      result: 'ok',
      details: patch,
    });
    return (await this.listHooks()).find((h) => h.id === id)!;
  }

  async deleteHook(id: string, actor: Actor): Promise<void> {
    const [row] = await this.db.delete(webhooks).where(eq(webhooks.id, id)).returning();
    if (!row) throw new ApiKeyError('not_found', `There's no webhook ${id}.`);
    await recordActivity(this.db, {
      ...actor,
      action: 'webhook.delete',
      subject: `webhook:${id}`,
      result: 'ok',
      details: { name: row.name },
    });
  }

  /**
   * Check an incoming call. `bad`: unknown hook or wrong token (counts as a failure for the
   * caller's address); `off`: turned off; `busy`: over its per-minute limit.
   */
  async receive(
    id: string,
    token: string | undefined,
  ): Promise<{ ok: true; name: string } | { ok: false; why: 'bad' | 'off' | 'busy' }> {
    if (!/^[0-9a-f]{12}$/.test(id) || !token) return { ok: false, why: 'bad' };
    const [h] = await this.db.select().from(webhooks).where(eq(webhooks.id, id));
    if (!h || !same(h.tokenHash, sha256(token))) return { ok: false, why: 'bad' };
    if (!h.enabled) return { ok: false, why: 'off' };
    const now = this.now();
    const w = this.hookWindows.get(id);
    if (!w || now - w.start >= 60_000) this.hookWindows.set(id, { start: now, count: 1 });
    else if (++w.count > API_LIMITS.hookPerMinute) return { ok: false, why: 'busy' };
    await this.db
      .update(webhooks)
      .set({ received: sql`${webhooks.received} + 1`, lastReceivedAt: new Date(now) })
      .where(and(eq(webhooks.id, id)));
    return { ok: true, name: h.name };
  }
}
