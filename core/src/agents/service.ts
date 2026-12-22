import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, isNull, lt, ne } from 'drizzle-orm';
import semver from 'semver';
import { z } from 'zod';
import type { AgentTarget, Manifest } from '@colony/sdk';
import { recordActivity, type ActivityEntry } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import { agents, agentTokens, devices } from '../db/schema/index.js';
import type { DeviceService } from '../hub/devices.js';
import type { EventBus } from '../hub/events.js';
import type { StatusService } from '../hub/status.js';
import type { AgentBuilds } from './builds.js';
import {
  DEFAULT_SPEEDTEST,
  nextRun,
  type SpeedtestInput,
  type SpeedtestSchedule,
} from './speedtest.js';

/**
 * The agent gateway (ARCHITECTURE §8): enrollment tokens, credentials, live sessions,
 * collector configuration from installed modules, and self-update offers.
 */

export type AgentRow = typeof agents.$inferSelect;
type Actor = Pick<ActivityEntry, 'actorType' | 'actorId' | 'ip'>;
type Log = { info(o: object, m?: string): void; warn(o: object, m?: string): void };

/** Protocol versions this core speaks. Agents outside connect in a limited mode. */
export const AGENT_PROTOCOL = { min: 1, max: 1 } as const;
export const TOKEN_TTL_MS = 15 * 60_000;
const HEARTBEAT_SEC = 30;
/** Default sampling interval for collectors modules ask for. */
// The speed test isn't sampled on an interval: it has a schedule per host (speedtest.ts).
// A UPS is asked twice a minute: a power cut should show up quickly.
// Drive health changes slowly, and every reading runs smartctl once per drive.
const COLLECTOR_INTERVAL_SEC: Record<string, number> = {
  docker: 15,
  system: 15,
  speedtest: 3600,
  ups: 30,
  disks: 300,
};
const HELLO_TIMEOUT_MS = 10_000;
const PING_MS = 30_000;
/** How often to look whether a speed test is due. */
const SPEEDTEST_TICK_MS = 30_000;
/** Don't offer the same version again for this long after a failed update. */
const UPDATE_RETRY_MS = 3600_000;
export const AGENT_MAX_MESSAGE = 1024 * 1024;

export class AgentError extends Error {
  constructor(
    readonly code: 'invalid_token' | 'not_found' | 'invalid' | 'not_connected' | 'no_update',
    message: string,
  ) {
    super(message);
  }
}

/** The part of a `ws` WebSocket a session uses (fake in tests). */
export interface AgentSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping?(): void;
  terminate?(): void;
  on(event: 'message', fn: (data: unknown) => void): unknown;
  on(event: 'close' | 'pong', fn: () => void): unknown;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const token = (bytes: number) => randomBytes(bytes).toString('base64url');

export const EnrollInput = z.object({
  token: z.string().min(10).max(200),
  hostname: z.string().trim().max(253).default(''),
  os: z.string().max(32).default(''),
  arch: z.string().max(32).default(''),
  version: z.string().max(64).default(''),
  allowActions: z.boolean().default(false),
  container: z.boolean().default(false),
  // What a host that is already enrolled has saved. With a valid token and this credential
  // still good, the existing agent is kept instead of adding a second one.
  agentId: z.string().max(64).optional(),
  credential: z.string().max(200).optional(),
});

const CollectorInfo = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  version: z.number().int().min(0).max(1000),
  actions: z.array(z.string().max(64)).max(50).optional(),
});
const Hello = z.object({
  type: z.literal('hello'),
  protocol: z.number().int(),
  version: z.string().max(64),
  os: z.string().max(32),
  arch: z.string().max(32),
  hostname: z.string().max(253),
  platform: z.string().max(64).default(''),
  container: z.boolean().default(false),
  allowActions: z.boolean().default(false),
  canUpdate: z.boolean().default(false),
  // Agents from before signed updates don't send these: they update as before.
  selfUpdate: z.boolean().default(true),
  domainController: z.boolean().default(false),
  collectors: z.array(CollectorInfo).max(50),
  // Sent after the agent rolled a self-update back (it can't report that any earlier: the
  // failed build never connected).
  failedUpdate: z
    .object({ version: z.string().max(64), error: z.string().max(2000).optional() })
    .optional(),
  // Collectors the host has a say in (speedtest, ups, disks), and whether each was turned on
  // there. `version`: the host leaves it to Colony; `locked`: the host refuses it. Older
  // agents send neither, or no list at all.
  optIn: z
    .array(
      z.object({
        name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
        on: z.boolean(),
        version: z.number().int().min(1).max(1000).optional(),
        locked: z.boolean().optional(),
      }),
    )
    .max(20)
    .optional(),
});
type Hello = z.infer<typeof Hello>;
const Sample = z.object({
  type: z.literal('sample'),
  collector: z.string().max(32),
  at: z.string().max(40),
  data: z.unknown().optional(),
  error: z.string().max(2000).optional(),
});
const UpdateStatus = z.object({
  type: z.literal('update.status'),
  // rejected: the agent refused the build (unsigned, bad signature, not newer).
  state: z.enum(['downloading', 'installed', 'failed', 'skipped', 'rejected']),
  version: z.string().max(64),
  error: z.string().max(2000).optional(),
});
const ActionResult = z.object({
  type: z.literal('action.result'),
  id: z.string().max(100),
  ok: z.boolean(),
  error: z.string().max(2000).optional(),
  data: z.unknown().optional(),
});

/** Collectors the host has a say in (`colony-agent settings`). */
export const OPT_IN_COLLECTORS = ['speedtest', 'ups', 'disks'];
/** Those of them Colony turns on when the host leaves it to Colony. */
const COLONY_COLLECTORS = ['speedtest', 'ups', 'disks'];
/**
 * Collectors that read what a module chose for this agent (`sdk.agents.setTargets`), and the
 * version that can. Left to Colony, an agent nothing was chosen for doesn't run them.
 */
const TARGET_COLLECTORS: Record<string, number> = { ups: 2 };

type Collectors = AgentRow['collectors'];

/** What the agent can run: what it announced, and what its host leaves to Colony (`auto`). */
function collectorsOf(h: Hello): Collectors {
  const auto = (h.optIn ?? []).flatMap((c) =>
    c.version &&
    !c.locked &&
    COLONY_COLLECTORS.includes(c.name) &&
    !h.collectors.some((x) => x.name === c.name)
      ? [{ name: c.name, version: c.version, auto: true }]
      : [],
  );
  return [...h.collectors, ...auto];
}

/** The saved schedule, or the default: on only where the host itself turned the test on. */
function speedtestOf(
  row: Pick<AgentRow, 'speedtest'>,
  collectors: Collectors | null,
): SpeedtestSchedule {
  if (row.speedtest) return row.speedtest;
  const auto = collectors?.some((c) => c.name === 'speedtest' && c.auto);
  return { ...DEFAULT_SPEEDTEST, enabled: !auto };
}

/**
 * One thing an agent reads, or could read, and where it stands:
 * - `on`: Colony asked for it, because an enabled module uses it.
 * - `idle`: the agent can read it, but no enabled module uses it.
 * - `off`: it has to be turned on on the host first (`locked`: the host refuses it;
 *   `tooOld`: a newer agent would leave it to Colony; `unsure`: an older agent that doesn't
 *   say which of these it has, so the command may not exist there yet).
 * - `outdated`: the agent has it, in a version older than a module needs.
 * - `missing`: this agent doesn't have it (too old, the Docker agent, or the wrong system).
 */
export interface AgentReading {
  name: string;
  state: 'on' | 'idle' | 'off' | 'outdated' | 'missing';
  optIn: boolean;
  unsure?: boolean;
  locked?: boolean;
  /** `idle` because nothing was chosen for this agent to read (`ups`). */
  unassigned?: boolean;
  tooOld?: boolean;
  /** Names of the enabled modules that use it. */
  modules: string[];
  /** The last sample since the agent connected, and its error if it failed. */
  lastAt: string | null;
  error: string | null;
}

/** What the API returns for an agent (never the credential hash). */
export interface AgentView {
  id: string;
  name: string;
  hostname: string | null;
  os: string | null;
  osName: string | null;
  arch: string | null;
  version: string | null;
  platform: string | null;
  container: boolean;
  allowActions: boolean;
  canUpdate: boolean;
  /** The host's self-update setting. */
  selfUpdate: boolean;
  domainController: boolean;
  compatible: boolean;
  online: boolean;
  collectors: { name: string; version: number; actions?: string[]; auto?: boolean }[];
  /** Everything it reads or could read (see AgentReading); heartbeat left out. */
  reads: AgentReading[];
  uptimeSec: number | null;
  deviceId: number | null;
  createdAt: string;
  connectedAt: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
  update: AgentRow['update'];
  /** The version Colony would update it to, when newer than its own. */
  updateAvailable: string | null;
  /** Why a newer bundled build isn't offered: the host turned self-update off, or unsigned. */
  /**
   * `reinstall`: this agent can't check the build's signature (an unnumbered build from a
   * clone has no key in it, or it refused this very build), so only a new install command
   * updates it.
   */
  updateBlocked: 'self_update_off' | 'unsigned' | 'reinstall' | null;
  /** Whether it can read what a module chooses, per collector that works that way. */
  targets: Record<string, 'ready' | 'refused' | 'outdated'>;
  /**
   * When the internet speed test runs; null where the host doesn't allow it. `nextAt` is
   * null while it is paused, not used by a module, or the agent is offline; `running` means
   * the agent has been asked for a run now.
   */
  speedtest:
    | (Omit<SpeedtestSchedule, 'since'> & {
        nextAt: string | null;
        running: boolean;
        timezone: string;
      })
    | null;
}

interface Session {
  socket: AgentSocket;
  agentId: string;
  hello: Hello | null;
  compatible: boolean;
  alive: boolean;
  /** The last sample of each collector on this connection. */
  samples: Map<string, { at: string; error: string | null }>;
  timers: NodeJS.Timeout[];
  /** The host's speed test schedule, its last run, and whether one is asked for now. */
  speedtest: { schedule: SpeedtestSchedule; lastAt: number | null; asked: boolean };
  pending: Map<
    string,
    { resolve: (r: z.infer<typeof ActionResult>) => void; timer: NodeJS.Timeout }
  >;
}

export class AgentService {
  private readonly sessions = new Map<string, Session>();
  private stopped = false;
  /** What modules chose for agents to read: module → collector → agent → targets. */
  private readonly targets = new Map<string, Map<string, Record<string, AgentTarget[]>>>();

  constructor(
    private readonly deps: {
      db: Db;
      bus: EventBus;
      status: StatusService;
      devices: DeviceService;
      /** Manifests of enabled modules (their requires.collectors). */
      enabledManifests: () => Manifest[];
      builds: () => AgentBuilds | null;
      autoUpdate: () => Promise<boolean>;
      /** Colony's time zone (for speed tests at set times). */
      timezone: () => string;
      log: Log;
      now?: () => number;
    },
  ) {
    deps.bus.subscribe('module.*', () => this.reconfigureAll());
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  // ---- enrollment ------------------------------------------------------------------------

  async createToken(opts: { deviceId?: number | null; userId: string | null }) {
    if (opts.deviceId != null && !(await this.deps.devices.get(opts.deviceId))) {
      throw new AgentError('not_found', `Device ${opts.deviceId} doesn't exist.`);
    }
    const value = `cet_${token(24)}`;
    const expiresAt = new Date(this.now() + TOKEN_TTL_MS);
    await this.deps.db.insert(agentTokens).values({
      tokenHash: sha256(value),
      deviceId: opts.deviceId ?? null,
      createdBy: opts.userId,
      expiresAt,
    });
    // Old tokens are only clutter.
    await this.deps.db
      .delete(agentTokens)
      .where(lt(agentTokens.expiresAt, new Date(this.now() - 86_400_000)));
    return { token: value, expiresAt: expiresAt.toISOString() };
  }

  /**
   * Trade a one-time token for an agent and its credential. A host that is already enrolled
   * sends its credential along: if it is still good, that agent is kept (same id, same
   * credential, same device), so running an install command again doesn't add a duplicate.
   * The token is needed either way. Everything is one transaction: a failure leaves the token
   * unused and no half-made agent.
   */
  async enroll(input: z.infer<typeof EnrollInput>, ip: string | null) {
    const hostname = input.hostname || 'agent';
    const result = await this.deps.db.transaction(async (tx) => {
      const [t] = await tx
        .update(agentTokens)
        .set({ usedAt: new Date(this.now()) })
        .where(
          and(
            eq(agentTokens.tokenHash, sha256(input.token)),
            isNull(agentTokens.usedAt),
            gt(agentTokens.expiresAt, new Date(this.now())),
          ),
        )
        .returning();
      if (!t) return null;

      let kept: AgentRow | null = null;
      if (input.agentId && input.credential) {
        const [row] = await tx.select().from(agents).where(eq(agents.id, input.agentId));
        if (row && !row.revokedAt && sameHash(sha256(input.credential), row.credentialHash)) {
          kept = row;
        }
      }
      const id = kept?.id ?? `ag_${randomBytes(8).toString('hex')}`;
      const credential = kept ? input.credential! : token(32);
      const facts = {
        hostname: input.hostname || null,
        os: input.os || null,
        arch: input.arch || null,
        version: input.version || null,
        container: input.container,
        allowActions: input.allowActions,
      };
      if (kept) await tx.update(agents).set(facts).where(eq(agents.id, id));
      else {
        await tx
          .insert(agents)
          .values({ id, name: hostname, credentialHash: sha256(credential), ...facts });
      }
      await tx.update(agentTokens).set({ agentId: id }).where(eq(agentTokens.id, t.id));

      // The device: the one the token names, else the one a kept agent already has, else a
      // new one named after the host.
      let deviceId = t.deviceId;
      let created: { id: number; name: string } | null = null;
      let relinked = false;
      if (deviceId != null) {
        const [cur] = await tx
          .select({ agentId: devices.agentId })
          .from(devices)
          .where(eq(devices.id, deviceId));
        relinked = cur?.agentId !== id;
        await tx
          .update(devices)
          .set({ agentId: null })
          .where(and(eq(devices.agentId, id), ne(devices.id, deviceId)));
        await tx
          .update(devices)
          .set({ agentId: id, updatedAt: new Date() })
          .where(eq(devices.id, deviceId));
      } else {
        const [linked] = kept
          ? await tx.select({ id: devices.id }).from(devices).where(eq(devices.agentId, id))
          : [];
        if (linked) deviceId = linked.id;
        else {
          const [row] = await tx
            .insert(devices)
            .values({
              name: hostname.slice(0, 100),
              address: ip && !isLoopback(ip) ? ip : null,
              typeId: input.os === 'windows' ? 'core.desktop' : 'core.server',
              agentId: id,
            })
            .returning({ id: devices.id, name: devices.name });
          created = row!;
          deviceId = row!.id;
        }
      }
      return { id, credential, deviceId, created, relinked, kept: Boolean(kept) };
    });
    if (!result) {
      throw new AgentError(
        'invalid_token',
        'That enrollment token is invalid, used or expired. Create a new one in Colony.',
      );
    }
    const { id, deviceId } = result;
    // Committed: now the log and the events.
    if (result.created) {
      await recordActivity(this.deps.db, {
        actorType: 'agent',
        actorId: id,
        ip,
        action: 'device.create',
        subject: `device:${deviceId}`,
        result: 'ok',
        details: { name: result.created.name },
      });
      this.deps.bus.publish({
        type: 'device.created',
        source: 'core',
        subject: `device:${deviceId}`,
        payload: { id: deviceId, name: result.created.name },
      });
    } else if (result.relinked) {
      this.deps.bus.publish({
        type: 'device.updated',
        source: 'core',
        subject: `device:${deviceId}`,
        payload: { id: deviceId, changed: ['agentId'] },
      });
    }
    await recordActivity(this.deps.db, {
      actorType: 'agent',
      actorId: id,
      action: 'agent.enroll',
      subject: `agent:${id}`,
      result: 'ok',
      details: {
        hostname,
        os: input.os,
        deviceId,
        allowActions: input.allowActions,
        ...(result.kept ? { again: true } : {}),
      },
      ip,
    });
    if (result.kept) this.publish('agent.updated', id);
    else this.publish('agent.enrolled', id, { deviceId });
    return { agentId: id, credential: result.credential };
  }

  /** The agent for an `Authorization: Bearer <id>.<secret>` header, if valid and not revoked. */
  async authenticate(header: string | undefined): Promise<AgentRow | null> {
    const m = /^Bearer (ag_[0-9a-f]{16})\.([A-Za-z0-9_-]{20,100})$/.exec(header ?? '');
    if (!m) return null;
    const [row] = await this.deps.db.select().from(agents).where(eq(agents.id, m[1]!));
    if (!row || row.revokedAt) return null;
    return sameHash(sha256(m[2]!), row.credentialHash) ? row : null;
  }

  /** Collectors of the compatible agents connected now (for module requirement warnings). */
  connectedCollectors(): { name: string; version: number }[] {
    const out: { name: string; version: number }[] = [];
    for (const s of this.sessions.values()) {
      if (s.hello && s.compatible) out.push(...s.hello.collectors);
    }
    return out;
  }

  // ---- sessions --------------------------------------------------------------------------

  attach(agent: AgentRow, socket: AgentSocket, ip: string | null) {
    if (this.stopped) return socket.close(1012, 'restarting');
    // One connection per agent: a reconnect replaces a half-dead old one.
    this.sessions.get(agent.id)?.socket.close(4000, 'replaced by a new connection');
    const s: Session = {
      socket,
      agentId: agent.id,
      hello: null,
      compatible: false,
      alive: true,
      samples: new Map(),
      timers: [],
      speedtest: {
        schedule: speedtestOf(agent, agent.collectors),
        lastAt: agent.speedtestAt?.getTime() ?? null,
        asked: false,
      },
      pending: new Map(),
    };
    this.sessions.set(agent.id, s);
    s.timers.push(
      setTimeout(() => s.hello || socket.close(1008, 'no hello'), HELLO_TIMEOUT_MS),
      setInterval(() => {
        if (!s.alive) return socket.terminate?.();
        s.alive = false;
        socket.ping?.();
      }, PING_MS),
      setInterval(() => this.checkSpeedtest(s), SPEEDTEST_TICK_MS),
    );
    socket.on('pong', () => (s.alive = true));
    socket.on('message', (raw) => {
      s.alive = true;
      void this.onMessage(s, raw, ip).catch((err: unknown) =>
        this.deps.log.warn({ err, agent: s.agentId }, 'agent message failed'),
      );
    });
    socket.on('close', () => void this.onClose(s));
  }

  private async onMessage(s: Session, raw: unknown, ip: string | null) {
    const text = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : '';
    let msg: unknown;
    try {
      msg = JSON.parse(text);
    } catch {
      return s.socket.close(1003, 'bad message');
    }
    const type = (msg as { type?: unknown })?.type;
    if (!s.hello && type !== 'hello') return s.socket.close(1008, 'hello first');
    switch (type) {
      case 'hello':
        return this.onHello(s, Hello.parse(msg), ip);
      case 'sample':
        return this.onSample(s, Sample.parse(msg));
      case 'update.status':
        return this.onUpdateStatus(s, UpdateStatus.parse(msg));
      case 'action.result': {
        const r = ActionResult.parse(msg);
        const p = s.pending.get(r.id);
        if (p) {
          clearTimeout(p.timer);
          s.pending.delete(r.id);
          p.resolve(r);
        }
        return;
      }
      default:
        return; // newer agents may send things this core doesn't know yet
    }
  }

  private async onHello(s: Session, h: Hello, ip: string | null) {
    if (s.hello) return;
    h.collectors = collectorsOf(h);
    s.hello = h;
    s.compatible = h.protocol >= AGENT_PROTOCOL.min && h.protocol <= AGENT_PROTOCOL.max;
    const now = new Date(this.now());
    // The agent put the old build back after a self-update: recorded as a failed update, so
    // the same version isn't offered again below (which would loop: update, roll back, ...).
    const failed = h.failedUpdate
      ? {
          version: h.failedUpdate.version,
          state: 'failed',
          at: now.toISOString(),
          error: h.failedUpdate.error ?? 'The agent rolled the update back.',
        }
      : null;
    const [row] = await this.deps.db
      .update(agents)
      .set({
        ...(failed ? { update: failed } : {}),
        hostname: h.hostname,
        os: h.os,
        arch: h.arch,
        version: h.version,
        platform: h.platform,
        protocol: h.protocol,
        container: h.container,
        allowActions: h.allowActions,
        canUpdate: h.canUpdate,
        selfUpdate: h.selfUpdate,
        domainController: h.domainController,
        collectors: h.collectors,
        connectedAt: now,
        lastSeenAt: now,
      })
      .where(eq(agents.id, s.agentId))
      .returning();
    s.speedtest.schedule = speedtestOf(row!, h.collectors);
    this.send(s, this.configFor(s));
    await this.reportStatus(
      row!,
      'up',
      s.compatible ? null : 'Needs an update to work with this Colony.',
    );
    if (!s.compatible) {
      this.deps.log.warn(
        { agent: s.agentId, protocol: h.protocol },
        'agent protocol outside the supported range',
      );
    }
    this.deps.log.info({ agent: s.agentId, version: h.version, ip }, 'agent connected');
    this.publish('agent.connected', s.agentId);
    if (failed) {
      this.deps.log.warn(
        { agent: s.agentId, version: failed.version, error: failed.error },
        'agent rolled an update back',
      );
      await recordActivity(this.deps.db, {
        actorType: 'agent',
        actorId: s.agentId,
        action: 'agent.update',
        subject: `agent:${s.agentId}`,
        result: 'error',
        details: { version: failed.version, error: failed.error },
      });
    }
    if (await this.deps.autoUpdate()) await this.maybeOffer(s, row!, false);
  }

  private async onSample(s: Session, m: z.infer<typeof Sample>) {
    const now = new Date(this.now());
    if (s.samples.has(m.collector) || s.samples.size < 50) {
      s.samples.set(m.collector, { at: now.toISOString(), error: m.error?.slice(0, 500) ?? null });
    }
    if (m.collector === 'heartbeat' && m.data && typeof m.data === 'object') {
      const d = m.data as Record<string, unknown>;
      await this.deps.db
        .update(agents)
        .set({
          info: d,
          lastSeenAt: now,
          ...(typeof d.osName === 'string' ? { osName: d.osName.slice(0, 200) } : {}),
          ...(typeof d.hostname === 'string' ? { hostname: d.hostname.slice(0, 253) } : {}),
        })
        .where(eq(agents.id, s.agentId));
      this.publish('agent.updated', s.agentId);
      return;
    }
    const isSpeedtest = m.collector === 'speedtest';
    if (isSpeedtest) {
      // The run is in (or failed): stop asking until the next one is due.
      s.speedtest.lastAt = now.getTime();
      this.checkSpeedtest(s);
    }
    await this.deps.db
      .update(agents)
      .set({ lastSeenAt: now, ...(isSpeedtest ? { speedtestAt: now } : {}) })
      .where(eq(agents.id, s.agentId));
    if (isSpeedtest) this.publish('agent.updated', s.agentId);
    // Other collectors (docker, Phase 6) go to the modules that asked for them.
    this.deps.bus.publish({
      type: 'agent.sample',
      source: 'core',
      subject: `agent:${s.agentId}`,
      payload: {
        agentId: s.agentId,
        collector: m.collector,
        at: m.at,
        ...(m.error ? { error: m.error } : { data: (m.data ?? null) as never }),
      },
    });
  }

  private async onUpdateStatus(s: Session, m: z.infer<typeof UpdateStatus>) {
    const update = {
      version: m.version,
      state: m.state,
      at: new Date(this.now()).toISOString(),
      ...(m.error ? { error: m.error } : {}),
    };
    await this.deps.db.update(agents).set({ update }).where(eq(agents.id, s.agentId));
    if (m.state === 'rejected') {
      this.deps.log.warn(
        { agent: s.agentId, version: m.version, error: m.error },
        'agent rejected an update',
      );
    }
    if (m.state === 'failed' || m.state === 'installed' || m.state === 'rejected') {
      await recordActivity(this.deps.db, {
        actorType: 'agent',
        actorId: s.agentId,
        action: m.state === 'rejected' ? 'agent.update.rejected' : 'agent.update',
        subject: `agent:${s.agentId}`,
        result: m.state === 'installed' ? 'ok' : 'error',
        details: { version: m.version, ...(m.error ? { error: m.error } : {}) },
      });
    }
    this.publish('agent.updated', s.agentId);
  }

  private async onClose(s: Session) {
    for (const t of s.timers) clearTimeout(t);
    for (const p of s.pending.values()) {
      clearTimeout(p.timer);
      p.resolve({ type: 'action.result', id: '', ok: false, error: 'The agent disconnected.' });
    }
    if (this.sessions.get(s.agentId) !== s) return; // replaced
    this.sessions.delete(s.agentId);
    if (this.stopped || !s.hello) return;
    const [row] = await this.deps.db
      .update(agents)
      .set({ lastSeenAt: new Date(this.now()) })
      .where(eq(agents.id, s.agentId))
      .returning();
    if (row && !row.revokedAt) await this.reportStatus(row, 'down', 'The agent is offline.');
    this.deps.log.info({ agent: s.agentId }, 'agent disconnected');
    this.publish('agent.disconnected', s.agentId);
  }

  private async reportStatus(row: AgentRow, state: 'up' | 'down', reason: string | null) {
    const [dev] = await this.deps.db
      .select({ id: devices.id })
      .from(devices)
      .where(eq(devices.agentId, row.id));
    await this.deps.status.set({
      subject: `agent:${row.id}`,
      source: 'core',
      state: state === 'up' && reason ? 'degraded' : state,
      reason,
      parent: dev ? `device:${dev.id}` : null,
    });
  }

  private send(s: Session, msg: object) {
    if (s.socket.readyState === 1) s.socket.send(JSON.stringify(msg));
  }

  /** Collectors enabled modules ask agents for (besides heartbeat), e.g. `docker`. */
  requiredCollectors(): string[] {
    const names = new Set<string>();
    for (const m of this.deps.enabledManifests())
      for (const name of Object.keys(m.requires?.collectors ?? {})) names.add(name);
    names.delete('heartbeat');
    return [...names].sort();
  }

  /** Whether an enabled module uses a collector this agent has, in a version that fits. */
  private wants(s: Session, name: string): boolean {
    const have = s.hello?.collectors.find((c) => c.name === name);
    if (!have || !s.compatible) return false;
    return this.deps.enabledManifests().some((m) => {
      const range = m.requires?.collectors?.[name];
      return range !== undefined && semver.satisfies(`${have.version}.0.0`, range);
    });
  }

  /** When this agent's next speed test is due (ms), or null when none is coming. */
  private nextSpeedtest(s: Session): number | null {
    if (!this.wants(s, 'speedtest')) return null;
    const { schedule, lastAt } = s.speedtest;
    return nextRun(schedule, lastAt, this.now(), this.deps.timezone());
  }

  private speedtestDue(s: Session): boolean {
    const next = this.nextSpeedtest(s);
    return next !== null && next <= this.now();
  }

  /** Ask for a speed test when one is due, and stop asking when it isn't any more. */
  private checkSpeedtest(s: Session) {
    if (!s.hello || this.speedtestDue(s) === s.speedtest.asked) return;
    this.send(s, this.configFor(s));
    this.publish('agent.updated', s.agentId);
  }

  /** Turn a host's speed test on or off, or reschedule it, unless the host refuses it. */
  async setSpeedtest(id: string, input: z.infer<typeof SpeedtestInput>, actor: Actor) {
    const row = await this.row(id);
    if (row.revokedAt || !row.collectors.some((c) => c.name === 'speedtest')) {
      throw new AgentError(
        'invalid',
        'This host refuses the speed test, or its agent is too old. Allow it there first: colony-agent settings --speedtest on',
      );
    }
    const schedule = { ...input, since: new Date(this.now()).toISOString() };
    await this.deps.db.update(agents).set({ speedtest: schedule }).where(eq(agents.id, id));
    const s = this.sessions.get(id);
    if (s) {
      s.speedtest.schedule = schedule;
      this.checkSpeedtest(s);
    }
    await recordActivity(this.deps.db, {
      ...actor,
      action: 'agent.speedtest',
      subject: `agent:${id}`,
      result: 'ok',
      details: { ...input },
    });
    this.publish('agent.updated', id);
    return this.get(id);
  }

  /** Heartbeat always; other collectors when an enabled module requires them. */
  private configFor(s: Session) {
    const have = new Set(s.hello?.collectors.map((c) => c.name));
    const collectors: Record<string, { intervalSec: number; targets?: AgentTarget[] }> = {};
    if (have.has('heartbeat')) collectors.heartbeat = { intervalSec: HEARTBEAT_SEC };
    if (s.compatible) {
      for (const m of this.deps.enabledManifests()) {
        for (const [name, range] of Object.entries(m.requires?.collectors ?? {})) {
          const c = (s.hello?.collectors as Collectors | undefined)?.find((x) => x.name === name);
          if (c && semver.satisfies(`${c.version}.0.0`, range)) {
            const targets =
              c.version >= (TARGET_COLLECTORS[name] ?? Infinity)
                ? this.targetsFor(s.agentId, name)
                : [];
            if (name in TARGET_COLLECTORS && c.auto && !targets.length) continue;
            collectors[name] = {
              intervalSec: COLLECTOR_INTERVAL_SEC[name] ?? 30,
              ...(targets.length ? { targets } : {}),
            };
          }
        }
      }
    }
    // Listed only while a run is due (speedtest.ts).
    s.speedtest.asked = this.speedtestDue(s);
    if (!s.speedtest.asked) delete collectors.speedtest;
    return { type: 'config', agentId: s.agentId, compatible: s.compatible, collectors };
  }

  /** What enabled modules chose for this agent's collector to read. */
  private targetsFor(agentId: string, collector: string): AgentTarget[] {
    return this.deps
      .enabledManifests()
      .flatMap((m) => this.targets.get(m.id)?.get(collector)?.[agentId] ?? []);
  }

  /**
   * sdk.agents.setTargets: replaces what this module chose for the collector, and tells the
   * connected agents whose list changed. Kept in memory: the module sets it when it starts.
   */
  setTargets(moduleId: string, collector: string, next: Record<string, AgentTarget[]>) {
    const mine = this.targets.get(moduleId) ?? new Map<string, Record<string, AgentTarget[]>>();
    const before = mine.get(collector) ?? {};
    mine.set(collector, next);
    this.targets.set(moduleId, mine);
    for (const s of this.sessions.values()) {
      const same =
        JSON.stringify(before[s.agentId] ?? []) === JSON.stringify(next[s.agentId] ?? []);
      if (same || !s.hello) continue;
      this.send(s, this.configFor(s));
      this.publish('agent.updated', s.agentId);
    }
  }

  private targetStates(row: AgentRow, s: Session | undefined): AgentView['targets'] {
    const out: AgentView['targets'] = {};
    for (const [name, version] of Object.entries(TARGET_COLLECTORS)) {
      const have = row.collectors.find((c) => c.name === name);
      if (have && have.version >= version) out[name] = 'ready';
      else if (s?.hello?.optIn?.find((c) => c.name === name)?.locked) out[name] = 'refused';
      // An offline agent without it may be either: say nothing.
      else if (have || s?.hello) out[name] = 'outdated';
    }
    return out;
  }

  private reconfigureAll() {
    for (const s of this.sessions.values()) if (s.hello) this.send(s, this.configFor(s));
  }

  // ---- updates ---------------------------------------------------------------------------

  /** The newer bundled build for this agent's platform, signed or not. */
  private newerBuild(row: Pick<AgentRow, 'version' | 'os' | 'arch' | 'canUpdate'>) {
    const builds = this.deps.builds();
    if (!builds || !row.canUpdate || !row.version || !row.os || !row.arch) return null;
    const file = builds.files.find((f) => f.os === row.os && f.arch === row.arch);
    const have = semver.valid(row.version);
    const next = semver.valid(builds.version);
    if (!file || !have || !next || !semver.gt(next, have)) return null;
    return { version: next, file };
  }

  /** Why the newer build can't be offered, if there is one. */
  updateBlocked(
    row: Pick<AgentRow, 'version' | 'os' | 'arch' | 'canUpdate' | 'selfUpdate'> & {
      update?: AgentRow['update'];
    },
  ): AgentView['updateBlocked'] {
    const b = this.newerBuild(row);
    if (!b) return null;
    if (!row.selfUpdate) return 'self_update_off';
    if (!b.file.signature) return 'unsigned';
    // A build from a clone without a number was built without a signing key in it, and an
    // agent that refused this build will refuse it again: both need a new install command.
    if (row.version === '0.0.0-dev') return 'reinstall';
    if (row.update?.state === 'rejected' && row.update.version === b.version) return 'reinstall';
    return null;
  }

  /** The newer bundled version Colony would offer this agent, if any. */
  updateFor(
    row: Pick<AgentRow, 'version' | 'os' | 'arch' | 'canUpdate' | 'selfUpdate'> & {
      update?: AgentRow['update'];
    },
  ): string | null {
    const b = this.newerBuild(row);
    return b && !this.updateBlocked(row) ? b.version : null;
  }

  private async maybeOffer(s: Session, row: AgentRow, manual: boolean): Promise<boolean> {
    const version = this.updateFor(row);
    if (!version) return false;
    const last = row.update;
    if (
      !manual &&
      last?.version === version &&
      last.state === 'failed' &&
      this.now() - Date.parse(last.at) < UPDATE_RETRY_MS
    ) {
      return false;
    }
    const file = this.deps.builds()!.files.find((f) => f.os === row.os && f.arch === row.arch)!;
    this.send(s, {
      type: 'update.offer',
      version,
      url: `/agent/download/${file.os}/${file.arch}`,
      sha256: file.sha256,
      signature: file.signature,
    });
    this.deps.log.info(
      { agent: s.agentId, from: row.version, to: version },
      'offered agent update',
    );
    return true;
  }

  async requestUpdate(id: string, actor: Actor) {
    const s = this.sessions.get(id);
    const row = await this.row(id);
    if (!s?.hello) throw new AgentError('not_connected', 'The agent is offline.');
    const blocked = this.updateBlocked(row);
    if (blocked === 'self_update_off') {
      throw new AgentError('no_update', 'Self-update is turned off on this host.');
    }
    if (blocked === 'unsigned') {
      throw new AgentError(
        'no_update',
        "This Colony's agent builds aren't signed, so agents won't install them.",
      );
    }
    if (blocked === 'reinstall') {
      throw new AgentError(
        'no_update',
        "This agent can't check the build's signature. Reinstall it once with a new install command.",
      );
    }
    if (!(await this.maybeOffer(s, row, true))) {
      throw new AgentError('no_update', 'There is no newer agent build for this host.');
    }
    await recordActivity(this.deps.db, {
      ...actor,
      action: 'agent.update.request',
      subject: `agent:${id}`,
      result: 'ok',
      details: { from: row.version },
    });
  }

  // ---- admin -----------------------------------------------------------------------------

  private async row(id: string): Promise<AgentRow> {
    const [row] = await this.deps.db.select().from(agents).where(eq(agents.id, id));
    if (!row) throw new AgentError('not_found', `Agent ${id} doesn't exist.`);
    return row;
  }

  isOnline(id: string) {
    return Boolean(this.sessions.get(id)?.hello);
  }

  /** What this agent reads, could read, or is asked for and can't (AgentReading). */
  private reads(row: AgentRow, s: Session | undefined): AgentReading[] {
    const wanted = new Map<string, { modules: string[]; ranges: string[] }>();
    for (const m of this.deps.enabledManifests()) {
      for (const [name, range] of Object.entries(m.requires?.collectors ?? {})) {
        const w = wanted.get(name) ?? { modules: [], ranges: [] };
        w.modules.push(m.name);
        w.ranges.push(range);
        wanted.set(name, w);
      }
    }
    const optIn = s?.hello?.optIn;
    const locked = (name: string) => Boolean(optIn?.find((c) => c.name === name)?.locked);
    const names = new Set([
      ...row.collectors.map((c) => c.name),
      ...(optIn ?? []).map((c) => c.name),
      ...wanted.keys(),
    ]);
    names.delete('heartbeat');
    return [...names].sort().map((name) => {
      const have = row.collectors.find((c) => c.name === name);
      const want = wanted.get(name);
      const isOptIn =
        OPT_IN_COLLECTORS.includes(name) || Boolean(optIn?.some((c) => c.name === name));
      const last = s?.samples.get(name);
      let state: AgentReading['state'];
      let unsure = false;
      // Nobody chose this host to read one (a UPS): nothing is missing, whatever its agent has.
      const unassigned = Boolean(
        want &&
        name in TARGET_COLLECTORS &&
        (!have || have.auto) &&
        !locked(name) &&
        !this.targetsFor(row.id, name).length,
      );
      if (have) {
        const fits = (want?.ranges ?? []).every((r) => semver.satisfies(`${have.version}.0.0`, r));
        state = !want ? 'idle' : fits ? 'on' : 'outdated';
      } else if (optIn) {
        state = optIn.some((c) => c.name === name) ? 'off' : 'missing';
      } else if (isOptIn) {
        state = 'off';
        unsure = true;
      } else {
        state = 'missing';
      }
      if (unassigned) [state, unsure] = ['idle', false];
      return {
        name,
        state,
        optIn: isOptIn,
        ...(unsure ? { unsure } : {}),
        ...(unassigned ? { unassigned } : {}),
        ...(state === 'off' && locked(name) ? { locked: true } : {}),
        ...(state === 'off' && s?.hello && !locked(name) && COLONY_COLLECTORS.includes(name)
          ? { tooOld: true }
          : {}),
        modules: want?.modules ?? [],
        lastAt: last?.at ?? null,
        error: last?.error ?? null,
      };
    });
  }

  private view(row: AgentRow, deviceId: number | null, deviceName?: string | null): AgentView {
    const s = this.sessions.get(row.id);
    const uptime = (row.info as { uptimeSec?: unknown }).uptimeSec;
    return {
      id: row.id,
      // A host has one name: its device's. An agent without a device keeps its own.
      name: deviceName ?? row.name,
      hostname: row.hostname,
      os: row.os,
      osName: row.osName,
      arch: row.arch,
      version: row.version,
      platform: row.platform,
      container: row.container,
      allowActions: row.allowActions,
      canUpdate: row.canUpdate,
      selfUpdate: row.selfUpdate,
      domainController: row.domainController,
      compatible:
        row.protocol == null ||
        (row.protocol >= AGENT_PROTOCOL.min && row.protocol <= AGENT_PROTOCOL.max),
      online: Boolean(s?.hello),
      // Modules see it here: a speed test nobody turned on, or a UPS nobody chose this host
      // for, isn't something the host reads.
      collectors: row.collectors.filter(
        (c) =>
          !c.auto ||
          !(
            (c.name === 'speedtest' && !row.speedtest) ||
            (c.name in TARGET_COLLECTORS && !this.targetsFor(row.id, c.name).length)
          ),
      ),
      targets: row.revokedAt ? {} : this.targetStates(row, s),
      reads: row.revokedAt ? [] : this.reads(row, s),
      uptimeSec: typeof uptime === 'number' ? uptime : null,
      deviceId,
      createdAt: row.createdAt.toISOString(),
      connectedAt: row.connectedAt?.toISOString() ?? null,
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
      revokedAt: row.revokedAt?.toISOString() ?? null,
      update: row.update,
      updateAvailable: row.revokedAt ? null : this.updateFor(row),
      updateBlocked: row.revokedAt ? null : this.updateBlocked(row),
      speedtest: this.speedtestView(row, s),
    };
  }

  private speedtestView(row: AgentRow, s: Session | undefined): AgentView['speedtest'] {
    if (row.revokedAt || !row.collectors.some((c) => c.name === 'speedtest')) return null;
    const { enabled, mode, everyHours, times } = speedtestOf(row, row.collectors);
    const next = s?.hello ? this.nextSpeedtest(s) : null;
    return {
      enabled,
      mode,
      everyHours,
      times,
      nextAt: next === null ? null : new Date(Math.max(next, this.now())).toISOString(),
      running: Boolean(s?.speedtest.asked),
      timezone: this.deps.timezone(),
    };
  }

  async list(): Promise<AgentView[]> {
    const rows = await this.deps.db
      .select({ a: agents, deviceId: devices.id, deviceName: devices.name })
      .from(agents)
      .leftJoin(devices, eq(devices.agentId, agents.id));
    return rows
      .map((r) => this.view(r.a, r.deviceId, r.deviceName))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }

  async get(id: string): Promise<AgentView> {
    const [r] = await this.deps.db
      .select({ a: agents, deviceId: devices.id, deviceName: devices.name })
      .from(agents)
      .leftJoin(devices, eq(devices.agentId, agents.id))
      .where(eq(agents.id, id));
    if (!r) throw new AgentError('not_found', `Agent ${id} doesn't exist.`);
    return this.view(r.a, r.deviceId, r.deviceName);
  }

  async rename(id: string, name: string, actor: Actor) {
    await this.row(id);
    await this.deps.db.update(agents).set({ name }).where(eq(agents.id, id));
    // The host's one name is its device's: renaming the agent renames that.
    const [dev] = await this.deps.db
      .select({ id: devices.id, name: devices.name })
      .from(devices)
      .where(eq(devices.agentId, id));
    if (dev && dev.name !== name) await this.deps.devices.update(dev.id, { name }, actor);
    await recordActivity(this.deps.db, {
      ...actor,
      action: 'agent.rename',
      subject: `agent:${id}`,
      result: 'ok',
      details: { name },
    });
    this.publish('agent.updated', id);
    return this.get(id);
  }

  /** Refuse the credential from now on and drop the connection. */
  async revoke(id: string, actor: Actor) {
    const row = await this.row(id);
    if (!row.revokedAt) {
      await this.deps.db
        .update(agents)
        .set({ revokedAt: new Date(this.now()) })
        .where(eq(agents.id, id));
      await recordActivity(this.deps.db, {
        ...actor,
        action: 'agent.revoke',
        subject: `agent:${id}`,
        result: 'ok',
        details: { name: row.name },
      });
    }
    const s = this.sessions.get(id);
    this.sessions.delete(id);
    s?.socket.close(4001, 'revoked');
    await this.deps.status.clear({ subject: `agent:${id}` });
    this.publish('agent.revoked', id);
  }

  /** Revoke and forget. The device stays (unlinked). */
  async delete(id: string, actor: Actor) {
    const row = await this.row(id);
    await this.revoke(id, actor);
    await this.deps.db.delete(agents).where(eq(agents.id, id));
    await recordActivity(this.deps.db, {
      ...actor,
      action: 'agent.delete',
      subject: `agent:${id}`,
      result: 'ok',
      details: { name: row.name },
    });
    this.publish('agent.deleted', id);
  }

  /**
   * Send an action to an agent and wait for its answer. Callers check the module's
   * `actions` permission and the user's confirmation first (ActionService).
   */
  async act(id: string, collector: string, action: string, params: unknown, timeoutMs = 120_000) {
    const s = this.sessions.get(id);
    if (!s?.hello) throw new AgentError('not_connected', 'The agent is offline.');
    const reqId = token(9);
    return new Promise<{ ok: boolean; error?: string; data?: unknown }>((resolve) => {
      const timer = setTimeout(() => {
        s.pending.delete(reqId);
        resolve({ ok: false, error: 'The agent didn’t answer in time.' });
      }, timeoutMs);
      s.pending.set(reqId, { resolve, timer });
      this.send(s, { type: 'action.request', id: reqId, collector, action, params });
    });
  }

  /** At startup: nothing is connected yet, so every active agent is offline. */
  async init() {
    const rows = await this.deps.db.select().from(agents).where(isNull(agents.revokedAt));
    for (const r of rows) {
      if (!this.sessions.has(r.id) && r.connectedAt) {
        await this.reportStatus(r, 'down', 'The agent is offline.');
      }
    }
  }

  stop() {
    this.stopped = true;
    for (const s of this.sessions.values()) s.socket.close(1012, 'Colony is restarting');
    this.sessions.clear();
  }

  private publish(type: string, id: string, extra: Record<string, unknown> = {}) {
    this.deps.bus.publish({
      type,
      source: 'core',
      subject: `agent:${id}`,
      payload: { id, ...extra } as never,
    });
  }
}

function sameHash(x: string, y: string) {
  const a = Buffer.from(x);
  const b = Buffer.from(y);
  return a.length === b.length && timingSafeEqual(a, b);
}

function isLoopback(ip: string) {
  return ip === '::1' || ip.startsWith('127.') || ip.startsWith('::ffff:127.');
}
