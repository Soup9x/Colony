import { and, asc, eq, gt, inArray, lt, lte } from 'drizzle-orm';
import { z } from 'zod';
import type { Notification } from '@colony/sdk';
import { recordActivity } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import {
  devices,
  maintenanceWindows,
  notificationChannels,
  secrets,
  users,
} from '../db/schema/index.js';
import type { SecretBox } from '../secrets/secretBox.js';
import {
  CHANNEL_SECRETS,
  CHANNEL_TYPES,
  ChannelError,
  SEVERITY_RANK,
  sendDiscord,
  sendEmail,
  sendNtfy,
  sendSlack,
  sendTeams,
  validateChannel,
  type ChannelType,
  type EmailConfig,
  type Message,
  type NtfyConfig,
  type Severity,
} from './channels.js';
import { SubjectGraph } from './subjects.js';

/**
 * The notification hub (ARCHITECTURE §5.11). Everything that notifies (modules through
 * `sdk.notify`, the alert engine) goes through `send()`: a per-source rate limit, dedup by
 * key within a cooldown, maintenance windows, then delivery to the channels whose minimum
 * severity it meets. Delivery is queued in the process with retries; each attempt's outcome
 * shows on the channel (last sent, last error) and failures in the activity log.
 */

export const NOTIFY_LIMITS = {
  cooldownMs: 15 * 60_000,
  perSourcePerMinute: 20,
  /** The core's own sources (alerts): many devices can go down at once. */
  corePerMinute: 300,
  titleMax: 200,
  bodyMax: 4000,
  retryDelaysMs: [10_000, 60_000, 300_000],
  maxQueued: 1000,
  maxChannels: 50,
  maxWindows: 200,
};

export type NotifyResult = 'sent' | 'deduplicated' | 'rate_limited' | 'suppressed';
/** What happened, and how many channels the notification goes (or went) to. */
export interface NotifyOutcome {
  result: NotifyResult;
  channels: number;
}

export interface SendOptions {
  /** Only these channels (still filtered by enabled and minimum severity); default all. */
  channelIds?: number[];
  /** A resolved alert. */
  recovery?: boolean;
}

export class NotifyError extends Error {
  constructor(
    readonly code: 'not_found' | 'invalid' | 'limit',
    message: string,
  ) {
    super(message);
  }
}

type Actor = { actorType: 'user' | 'system'; actorId?: string | null };

export interface ChannelView {
  id: number;
  name: string;
  type: ChannelType;
  config: Record<string, unknown>;
  minSeverity: Severity;
  enabled: boolean;
  /** Gets alerts and modules' notifications for everyone. */
  alerts: boolean;
  /** Also gets this person's own reminders. */
  userId: string | null;
  /** Which secret fields are set. Their values are never returned. */
  secrets: Record<string, boolean>;
  lastSentAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

const SeverityEnum = z.enum(['info', 'warning', 'critical']);
const Name = z.string().trim().min(1).max(100);
const SecretChanges = z.record(z.string(), z.string().max(2000).nullable());

export const ChannelCreate = z.object({
  name: Name,
  type: z.enum(CHANNEL_TYPES),
  config: z.record(z.string(), z.unknown()).default({}),
  secrets: SecretChanges.default({}),
  minSeverity: SeverityEnum.default('info'),
  enabled: z.boolean().default(true),
  alerts: z.boolean().default(true),
  userId: z.uuid().nullable().default(null),
});
export const ChannelPatch = z.object({
  name: Name.optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  /** string = set, null = clear, absent = keep. */
  secrets: SecretChanges.optional(),
  minSeverity: SeverityEnum.optional(),
  enabled: z.boolean().optional(),
  alerts: z.boolean().optional(),
  userId: z.uuid().nullable().optional(),
});

export const WindowInput = z
  .object({
    name: Name,
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    /** Devices it covers (and the devices behind them); empty = everything. */
    deviceIds: z.array(z.number().int().positive()).max(200).default([]),
  })
  .refine((w) => Date.parse(w.endsAt) > Date.parse(w.startsAt), {
    message: 'The window must end after it starts.',
    path: ['endsAt'],
  });

export interface WindowView {
  id: number;
  name: string;
  startsAt: string;
  endsAt: string;
  deviceIds: number[];
  active: boolean;
}

export interface Senders {
  discord(url: string, m: Message): Promise<void>;
  teams(url: string, m: Message): Promise<void>;
  slack(url: string, m: Message): Promise<void>;
  ntfy(config: NtfyConfig, token: string | undefined, m: Message): Promise<void>;
  email(config: EmailConfig, password: string | undefined, m: Message): Promise<void>;
}

const realSenders: Senders = {
  discord: (url, m) => sendDiscord(url, m),
  teams: (url, m) => sendTeams(url, m),
  slack: (url, m) => sendSlack(url, m),
  ntfy: (c, t, m) => sendNtfy(c, t, m),
  email: (c, p, m) => sendEmail(c, p, m),
};

interface Delivery {
  channelId: number;
  message: Message;
  attempt: number;
  source: string;
  /** Someone's own reminder: its text stays out of the activity log. */
  personal: boolean;
}

const isCore = (source: string) => source === 'core' || source.startsWith('core:');

export class NotifyService {
  private readonly recent = new Map<string, number>();
  private readonly windows = new Map<string, { start: number; count: number }>();
  private readonly queue: Delivery[] = [];
  private readonly timers = new Set<NodeJS.Timeout>();
  private draining: Promise<void> | null = null;
  private stopped = false;
  private readonly now: () => number;
  private readonly senders: Senders;
  readonly subjects: SubjectGraph;

  constructor(
    private readonly db: Db,
    private readonly opts: {
      secretBox?: SecretBox;
      now?: () => number;
      senders?: Senders;
      subjects?: SubjectGraph;
      /** Colony's own address, which links in notifications start with. */
      address?: () => Promise<string | null>;
      log?: { warn(o: object, m?: string): void };
    } = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.senders = opts.senders ?? realSenders;
    this.subjects = opts.subjects ?? new SubjectGraph(db);
  }

  // ---- sending -----------------------------------------------------------------------------

  async send(source: string, n: Notification, o: SendOptions = {}): Promise<NotifyOutcome> {
    const now = this.now();
    const limit = isCore(source) ? NOTIFY_LIMITS.corePerMinute : NOTIFY_LIMITS.perSourcePerMinute;
    const w = this.windows.get(source);
    if (!w || now - w.start >= 60_000) this.windows.set(source, { start: now, count: 1 });
    else if (++w.count > limit) return { result: 'rate_limited', channels: 0 };

    const severity: Severity = n.severity ?? 'info';
    const channels = n.userId
      ? await this.personalTargets(n.userId)
      : await this.targets(severity, o.channelIds);
    const count = channels.length;
    const key = `${source}|${n.userId ?? ''}|${n.dedupKey ?? `${n.subject ?? ''}|${n.title}`}`;
    const last = this.recent.get(key);
    if (last !== undefined && now - last < NOTIFY_LIMITS.cooldownMs)
      return { result: 'deduplicated', channels: count };
    this.recent.set(key, now);
    if (this.recent.size > 5000) {
      for (const [k, t] of this.recent)
        if (now - t >= NOTIFY_LIMITS.cooldownMs) this.recent.delete(k);
    }

    const title = n.title.slice(0, NOTIFY_LIMITS.titleMax);
    const actor = {
      actorType: source.startsWith('module:') ? ('module' as const) : ('system' as const),
      actorId: source,
    };

    // Maintenance is about devices; a person's reminder still has to arrive.
    const window = n.userId ? null : await this.maintenanceFor(n.subject ?? null);
    if (window) {
      await recordActivity(this.db, {
        ...actor,
        action: 'notification.suppressed',
        subject: n.subject ?? null,
        result: 'ok',
        details: { title, severity, maintenance: window.name },
      });
      return { result: 'suppressed', channels: 0 };
    }

    const link = n.link ? await this.absolute(n.link) : null;
    const message: Message = {
      title,
      ...(n.body ? { body: n.body.slice(0, NOTIFY_LIMITS.bodyMax) } : {}),
      severity,
      ...(o.recovery ? { recovery: true } : {}),
      ...(link ? { link } : {}),
    };
    const personal = !!n.userId;
    for (const c of channels)
      this.enqueue({ channelId: c.id, message, attempt: 0, source, personal });
    await recordActivity(this.db, {
      ...actor,
      action: 'notification.sent',
      subject: n.userId ? `user:${n.userId}` : (n.subject ?? null),
      result: 'ok',
      details: {
        ...(personal ? { personal } : { title, ...(message.body ? { body: message.body } : {}) }),
        severity,
        channels: channels.map((c) => c.name),
      },
    });
    return { result: 'sent', channels: count };
  }

  /** A path in Colony as a full address; null when Colony doesn't know its own. */
  private async absolute(path: string): Promise<string | null> {
    const base = await this.opts.address?.();
    if (!base || !URL.canParse(path, base)) return null;
    const url = new URL(path, base);
    return url.origin === new URL(base).origin ? url.href : null;
  }

  /** A person's own channels, whatever their minimum severity: reminders aren't alerts. */
  private personalTargets(userId: string) {
    return this.db
      .select({ id: notificationChannels.id, name: notificationChannels.name })
      .from(notificationChannels)
      .where(and(eq(notificationChannels.enabled, true), eq(notificationChannels.userId, userId)))
      .orderBy(asc(notificationChannels.id));
  }

  private async targets(severity: Severity, ids?: number[]) {
    const rows = await this.db
      .select({
        id: notificationChannels.id,
        name: notificationChannels.name,
        minSeverity: notificationChannels.minSeverity,
      })
      .from(notificationChannels)
      .where(
        and(
          eq(notificationChannels.enabled, true),
          eq(notificationChannels.alerts, true),
          ids?.length ? inArray(notificationChannels.id, ids) : undefined,
        ),
      )
      .orderBy(asc(notificationChannels.id));
    return rows.filter((c) => SEVERITY_RANK[severity] >= SEVERITY_RANK[c.minSeverity]);
  }

  private enqueue(d: Delivery) {
    if (this.stopped) return;
    if (this.queue.length >= NOTIFY_LIMITS.maxQueued) {
      this.opts.log?.warn({ channel: d.channelId }, 'notification queue full; dropping one');
      return;
    }
    this.queue.push(d);
    this.draining ??= this.drain().finally(() => (this.draining = null));
  }

  private async drain() {
    while (this.queue.length && !this.stopped) {
      const d = this.queue.shift()!;
      await this.deliver(d).catch((err: unknown) =>
        this.opts.log?.warn({ err, channel: d.channelId }, 'notification delivery crashed'),
      );
    }
  }

  private async deliver(d: Delivery) {
    const [c] = await this.db
      .select()
      .from(notificationChannels)
      .where(eq(notificationChannels.id, d.channelId));
    if (!c || !c.enabled) return;
    try {
      await this.sendTo(c, d.message);
      await this.db
        .update(notificationChannels)
        .set({ lastSentAt: new Date(this.now()), lastError: null })
        .where(eq(notificationChannels.id, c.id));
    } catch (err) {
      const e = err instanceof ChannelError ? err : new ChannelError(String(err), true);
      await this.db
        .update(notificationChannels)
        .set({ lastError: e.message.slice(0, 500), lastErrorAt: new Date(this.now()) })
        .where(eq(notificationChannels.id, c.id));
      const delay = NOTIFY_LIMITS.retryDelaysMs[d.attempt];
      if (e.retryable && delay !== undefined && !this.stopped) {
        const t = setTimeout(
          () => {
            this.timers.delete(t);
            this.enqueue({ ...d, attempt: d.attempt + 1 });
          },
          Math.max(delay, e.retryAfterMs ?? 0),
        );
        t.unref();
        this.timers.add(t);
        return;
      }
      await recordActivity(this.db, {
        actorType: 'system',
        actorId: d.source,
        action: 'notification.failed',
        subject: `channel:${c.id}`,
        result: 'error',
        details: {
          channel: c.name,
          ...(d.personal ? { personal: true } : { title: d.message.title }),
          error: e.message.slice(0, 500),
        },
      });
    }
  }

  private async sendTo(c: typeof notificationChannels.$inferSelect, m: Message) {
    const s = await this.openSecrets(c.id);
    if (c.type === 'email') return this.senders.email(c.config as EmailConfig, s.password, m);
    if (c.type === 'ntfy') return this.senders.ntfy(c.config as NtfyConfig, s.token, m);
    if (!s.url) throw new ChannelError('The webhook URL is missing.', false);
    return this.senders[c.type](s.url, m);
  }

  /** Deliveries waiting, including retries (core metrics). */
  get queued(): number {
    return this.queue.length + this.timers.size;
  }

  /** Let queued deliveries finish (tests); doesn't wait for retries. */
  async flush(): Promise<void> {
    while (this.draining) await this.draining;
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.queue.length = 0;
  }

  // ---- channels ----------------------------------------------------------------------------

  async listChannels(): Promise<ChannelView[]> {
    const rows = await this.db
      .select()
      .from(notificationChannels)
      .orderBy(asc(notificationChannels.name), asc(notificationChannels.id));
    if (!rows.length) return [];
    const have = await this.db
      .select({ owner: secrets.owner, name: secrets.name })
      .from(secrets)
      .where(
        inArray(
          secrets.owner,
          rows.map((r) => `channel:${r.id}`),
        ),
      );
    const set = new Set(have.map((h) => `${h.owner}|${h.name}`));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      type: r.type,
      config: r.config as Record<string, unknown>,
      minSeverity: r.minSeverity,
      enabled: r.enabled,
      alerts: r.alerts,
      userId: r.userId,
      secrets: Object.fromEntries(
        CHANNEL_SECRETS[r.type].map((k) => [k, set.has(`channel:${r.id}|${k}`)]),
      ),
      lastSentAt: r.lastSentAt?.toISOString() ?? null,
      lastError: r.lastError,
      lastErrorAt: r.lastErrorAt?.toISOString() ?? null,
    }));
  }

  async getChannel(id: number): Promise<ChannelView> {
    const c = (await this.listChannels()).find((x) => x.id === id);
    if (!c) throw new NotifyError('not_found', `There's no channel ${id}.`);
    return c;
  }

  private check(type: ChannelType, config: unknown, merged: Record<string, string>) {
    for (const k of Object.keys(merged)) {
      if (!CHANNEL_SECRETS[type].includes(k)) {
        throw new NotifyError('invalid', `A ${type} channel has no secret "${k}".`);
      }
    }
    try {
      validateChannel(type, config, merged);
    } catch (err) {
      if (err instanceof z.ZodError) {
        throw new NotifyError(
          'invalid',
          err.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`).join('; '),
        );
      }
      if (err instanceof ChannelError) throw new NotifyError('invalid', err.message);
      throw err;
    }
  }

  private async checkUser(userId: string | null | undefined) {
    if (!userId) return;
    const [u] = await this.db.select({ id: users.id }).from(users).where(eq(users.id, userId));
    if (!u) throw new NotifyError('invalid', 'That person has no account in this Colony.');
  }

  async createChannel(
    input: Omit<z.infer<typeof ChannelCreate>, 'alerts' | 'userId'> &
      Partial<Pick<z.infer<typeof ChannelCreate>, 'alerts' | 'userId'>>,
    actor: Actor,
  ): Promise<ChannelView> {
    const count = await this.db.$count(notificationChannels);
    if (count >= NOTIFY_LIMITS.maxChannels)
      throw new NotifyError('limit', `Colony keeps at most ${NOTIFY_LIMITS.maxChannels} channels.`);
    const set = Object.fromEntries(
      Object.entries(input.secrets).filter((e): e is [string, string] => !!e[1]),
    );
    this.check(input.type, input.config, set);
    await this.checkUser(input.userId);
    const id = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .insert(notificationChannels)
        .values({
          name: input.name,
          type: input.type,
          config: input.config,
          minSeverity: input.minSeverity,
          enabled: input.enabled,
          alerts: input.alerts ?? true,
          userId: input.userId ?? null,
        })
        .returning({ id: notificationChannels.id });
      await this.writeSecrets(tx, row!.id, set);
      return row!.id;
    });
    await this.audit(actor, 'channel.create', id, { name: input.name, type: input.type });
    return this.getChannel(id);
  }

  async updateChannel(
    id: number,
    patch: z.infer<typeof ChannelPatch>,
    actor: Actor,
  ): Promise<ChannelView> {
    const [row] = await this.db
      .select()
      .from(notificationChannels)
      .where(eq(notificationChannels.id, id));
    if (!row) throw new NotifyError('not_found', `There's no channel ${id}.`);
    const stored = await this.openSecrets(id);
    const changes = patch.secrets ?? {};
    const merged = { ...stored };
    for (const [k, v] of Object.entries(changes)) {
      if (v) merged[k] = v;
      else delete merged[k];
    }
    const config = patch.config ?? (row.config as Record<string, unknown>);
    this.check(row.type, config, merged);
    await this.checkUser(patch.userId);
    await this.db.transaction(async (tx) => {
      await tx
        .update(notificationChannels)
        .set({
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.config !== undefined ? { config: patch.config } : {}),
          ...(patch.minSeverity !== undefined ? { minSeverity: patch.minSeverity } : {}),
          ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
          ...(patch.alerts !== undefined ? { alerts: patch.alerts } : {}),
          ...(patch.userId !== undefined ? { userId: patch.userId } : {}),
          updatedAt: new Date(),
        })
        .where(eq(notificationChannels.id, id));
      await this.writeSecrets(tx, id, changes);
    });
    await this.audit(actor, 'channel.update', id, {
      name: patch.name ?? row.name,
      ...(Object.keys(changes).length ? { secrets: Object.keys(changes) } : {}),
    });
    return this.getChannel(id);
  }

  async deleteChannel(id: number, actor: Actor): Promise<void> {
    const [row] = await this.db
      .delete(notificationChannels)
      .where(eq(notificationChannels.id, id))
      .returning();
    if (!row) throw new NotifyError('not_found', `There's no channel ${id}.`);
    await this.db.delete(secrets).where(eq(secrets.owner, `channel:${id}`));
    await this.audit(actor, 'channel.delete', id, { name: row.name, type: row.type });
  }

  /** Send a test message now (no queue, no retry); the outcome shows on the channel. */
  async testChannel(id: number, actor: Actor): Promise<{ ok: boolean; error?: string }> {
    const [c] = await this.db
      .select()
      .from(notificationChannels)
      .where(eq(notificationChannels.id, id));
    if (!c) throw new NotifyError('not_found', `There's no channel ${id}.`);
    const link = await this.absolute('/');
    let error: string | undefined;
    try {
      await this.sendTo(c, {
        title: 'Test notification from Colony',
        body: `If you can read this, the "${c.name}" channel works.`,
        severity: 'info',
        ...(link ? { link } : {}),
      });
    } catch (err) {
      error = err instanceof ChannelError ? err.message : String(err);
    }
    await this.db
      .update(notificationChannels)
      .set(
        error
          ? { lastError: error.slice(0, 500), lastErrorAt: new Date(this.now()) }
          : { lastSentAt: new Date(this.now()), lastError: null },
      )
      .where(eq(notificationChannels.id, id));
    await this.audit(actor, 'channel.test', id, { name: c.name }, error ? 'error' : 'ok');
    return error ? { ok: false, error } : { ok: true };
  }

  private async writeSecrets(
    tx: Pick<Db, 'insert' | 'delete'>,
    id: number,
    changes: Record<string, string | null>,
  ) {
    const box = this.opts.secretBox;
    const owner = `channel:${id}`;
    for (const [name, value] of Object.entries(changes)) {
      if (!value) {
        await tx.delete(secrets).where(and(eq(secrets.owner, owner), eq(secrets.name, name)));
        continue;
      }
      if (!box) throw new Error('No secret box: channels need the master key.');
      const sealed = box.seal(value, `${owner}:${name}`);
      await tx
        .insert(secrets)
        .values({ owner, name, value: sealed })
        .onConflictDoUpdate({
          target: [secrets.owner, secrets.name],
          set: { value: sealed, updatedAt: new Date() },
        });
    }
  }

  private async openSecrets(id: number): Promise<Record<string, string>> {
    const box = this.opts.secretBox;
    if (!box) return {};
    const owner = `channel:${id}`;
    const rows = await this.db.select().from(secrets).where(eq(secrets.owner, owner));
    return Object.fromEntries(rows.map((r) => [r.name, box.open(r.value, `${owner}:${r.name}`)]));
  }

  // ---- maintenance windows -----------------------------------------------------------------

  async listWindows(): Promise<WindowView[]> {
    const now = this.now();
    const rows = await this.db
      .select()
      .from(maintenanceWindows)
      .orderBy(asc(maintenanceWindows.startsAt), asc(maintenanceWindows.id));
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      startsAt: r.startsAt.toISOString(),
      endsAt: r.endsAt.toISOString(),
      deviceIds: r.deviceIds,
      active: r.startsAt.getTime() <= now && now < r.endsAt.getTime(),
    }));
  }

  private async checkWindow(w: z.infer<typeof WindowInput>) {
    if (!w.deviceIds.length) return;
    const found = await this.db
      .select({ id: devices.id })
      .from(devices)
      .where(inArray(devices.id, w.deviceIds));
    const have = new Set(found.map((f) => f.id));
    const missing = w.deviceIds.filter((id) => !have.has(id));
    if (missing.length) throw new NotifyError('invalid', `Unknown devices: ${missing.join(', ')}.`);
  }

  async createWindow(w: z.infer<typeof WindowInput>, actor: Actor): Promise<WindowView> {
    if ((await this.db.$count(maintenanceWindows)) >= NOTIFY_LIMITS.maxWindows)
      throw new NotifyError(
        'limit',
        `Colony keeps at most ${NOTIFY_LIMITS.maxWindows} maintenance windows; remove old ones.`,
      );
    await this.checkWindow(w);
    const [row] = await this.db
      .insert(maintenanceWindows)
      .values({
        name: w.name,
        startsAt: new Date(w.startsAt),
        endsAt: new Date(w.endsAt),
        deviceIds: [...new Set(w.deviceIds)],
      })
      .returning();
    await this.audit(actor, 'maintenance.create', row!.id, {
      name: w.name,
      startsAt: w.startsAt,
      endsAt: w.endsAt,
    });
    return (await this.listWindows()).find((x) => x.id === row!.id)!;
  }

  async updateWindow(
    id: number,
    w: z.infer<typeof WindowInput>,
    actor: Actor,
  ): Promise<WindowView> {
    await this.checkWindow(w);
    const [row] = await this.db
      .update(maintenanceWindows)
      .set({
        name: w.name,
        startsAt: new Date(w.startsAt),
        endsAt: new Date(w.endsAt),
        deviceIds: [...new Set(w.deviceIds)],
      })
      .where(eq(maintenanceWindows.id, id))
      .returning();
    if (!row) throw new NotifyError('not_found', `There's no maintenance window ${id}.`);
    await this.audit(actor, 'maintenance.update', id, { name: w.name });
    return (await this.listWindows()).find((x) => x.id === id)!;
  }

  async deleteWindow(id: number, actor: Actor): Promise<void> {
    const [row] = await this.db
      .delete(maintenanceWindows)
      .where(eq(maintenanceWindows.id, id))
      .returning();
    if (!row) throw new NotifyError('not_found', `There's no maintenance window ${id}.`);
    await this.audit(actor, 'maintenance.delete', id, { name: row.name });
  }

  /** The active window covering a subject (its device or a device in front of it), if any. */
  async maintenanceFor(subject: string | null): Promise<{ id: number; name: string } | null> {
    const now = new Date(this.now());
    const active = await this.db
      .select()
      .from(maintenanceWindows)
      .where(and(lte(maintenanceWindows.startsAt, now), gt(maintenanceWindows.endsAt, now)))
      .orderBy(asc(maintenanceWindows.id));
    if (!active.length) return null;
    const global = active.find((w) => !w.deviceIds.length);
    if (global) return global;
    if (!subject) return null;
    const chain = new Set(await this.subjects.chain(subject));
    return active.find((w) => w.deviceIds.some((d) => chain.has(d))) ?? null;
  }

  /** Drop windows that ended more than 30 days ago. */
  async prune(): Promise<void> {
    await this.db
      .delete(maintenanceWindows)
      .where(lt(maintenanceWindows.endsAt, new Date(this.now() - 30 * 86_400_000)));
  }

  private audit(
    actor: Actor,
    action: string,
    id: number,
    details: Record<string, unknown>,
    result: 'ok' | 'error' = 'ok',
  ) {
    const subject = action.startsWith('maintenance.') ? `maintenance:${id}` : `channel:${id}`;
    return recordActivity(this.db, {
      actorType: actor.actorType,
      actorId: actor.actorId ?? null,
      action,
      subject,
      result,
      details,
    });
  }
}
