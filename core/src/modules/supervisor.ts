import type { WorkerCapabilities } from '@colony/sdk/ipc';
import { ModuleWorker, type LogEntry, type WorkerSpec } from './worker.js';

/**
 * Keeps module workers running: starts them, restarts crashed ones with exponential
 * backoff, and gives up (`failed`) after too many crashes, until an admin restarts it.
 */

export type RunState = 'stopped' | 'starting' | 'running' | 'backoff' | 'failed';

export interface ModuleRunInfo {
  state: RunState;
  reason: string | null;
  pid: number | undefined;
  capabilities: WorkerCapabilities | null;
  /** Crashes within the current window. */
  recentCrashes: number;
  since: Date;
}

export interface CrashPolicy {
  backoffBaseMs: number;
  backoffMaxMs: number;
  windowMs: number;
  maxCrashes: number;
}

export const DEFAULT_CRASH_POLICY: CrashPolicy = {
  backoffBaseMs: 1_000,
  backoffMaxMs: 5 * 60_000,
  windowMs: 10 * 60_000,
  maxCrashes: 5,
};

export interface SupervisorOptions {
  safeMode: boolean;
  policy?: Partial<CrashPolicy>;
  onSdkCall(moduleId: string, method: string, params: unknown): unknown;
  onLog(moduleId: string, entry: LogEntry): void;
  onState?(moduleId: string, info: ModuleRunInfo): void;
  /** Called after every (re)start, e.g. to re-run onEnable bookkeeping. */
  onStarted?(moduleId: string, worker: ModuleWorker): void | Promise<void>;
}

interface Managed {
  spec: WorkerSpec;
  worker: ModuleWorker | null;
  state: RunState;
  reason: string | null;
  crashes: number[];
  timer: NodeJS.Timeout | null;
  since: Date;
  /** Bumped on every start/stop so stale exits and timers are ignored. */
  generation: number;
}

export class Supervisor {
  private readonly modules = new Map<string, Managed>();
  private readonly policy: CrashPolicy;

  constructor(private readonly opts: SupervisorOptions) {
    this.policy = { ...DEFAULT_CRASH_POLICY, ...opts.policy };
  }

  get safeMode(): boolean {
    return this.opts.safeMode;
  }

  info(id: string): ModuleRunInfo {
    const m = this.modules.get(id);
    if (!m) {
      return {
        state: 'stopped',
        reason: null,
        pid: undefined,
        capabilities: null,
        recentCrashes: 0,
        since: new Date(),
      };
    }
    return {
      state: m.state,
      reason: m.reason,
      pid: m.worker?.pid,
      capabilities: m.worker?.capabilities ?? null,
      recentCrashes: this.recentCrashes(m),
      since: m.since,
    };
  }

  /** The running worker, or null. */
  worker(id: string): ModuleWorker | null {
    const m = this.modules.get(id);
    return m?.state === 'running' ? m.worker : null;
  }

  running(): string[] {
    return [...this.modules.entries()].filter(([, m]) => m.state === 'running').map(([id]) => id);
  }

  /**
   * Start (or restart with a new spec). Resolves once the worker is up, or rejects with the
   * start error; in that case the module is already scheduled for a retry with backoff.
   */
  async start(spec: WorkerSpec): Promise<ModuleRunInfo> {
    const id = spec.moduleId;
    if (this.opts.safeMode) {
      this.set(this.entry(spec), 'stopped', 'Safe mode: modules are not started.');
      return this.info(id);
    }
    const prev = this.modules.get(id);
    if (prev) await this.halt(prev);
    const m = this.entry(spec);
    m.crashes = [];
    await this.launch(m);
    if (m.state !== 'running') throw new Error(m.reason ?? 'Module failed to start.');
    return this.info(id);
  }

  /**
   * Change what the next start hands the worker (settings or preferences changed while it
   * runs). The running worker is told separately; this is for the restart after a crash,
   * which would otherwise start it with the values from its first start.
   */
  updateInit(id: string, patch: Partial<WorkerSpec['init']>): void {
    const m = this.modules.get(id);
    if (m) m.spec = { ...m.spec, init: { ...m.spec.init, ...patch } };
  }

  async stop(id: string, reason = 'Stopped.'): Promise<void> {
    const m = this.modules.get(id);
    if (!m) return;
    await this.halt(m);
    this.set(m, 'stopped', reason);
  }

  /** Remove all bookkeeping (uninstall). */
  async remove(id: string): Promise<void> {
    await this.stop(id);
    this.modules.delete(id);
  }

  async stopAll(): Promise<void> {
    await Promise.all(
      [...this.modules.keys()].map((id) => this.stop(id, 'Colony is shutting down.')),
    );
  }

  private entry(spec: WorkerSpec): Managed {
    const existing = this.modules.get(spec.moduleId);
    if (existing) {
      existing.spec = spec;
      return existing;
    }
    const m: Managed = {
      spec,
      worker: null,
      state: 'stopped',
      reason: null,
      crashes: [],
      timer: null,
      since: new Date(),
      generation: 0,
    };
    this.modules.set(spec.moduleId, m);
    return m;
  }

  private async halt(m: Managed) {
    m.generation++;
    if (m.timer) clearTimeout(m.timer);
    m.timer = null;
    const w = m.worker;
    m.worker = null;
    await w?.stop();
  }

  private async launch(m: Managed) {
    const gen = ++m.generation;
    const id = m.spec.moduleId;
    this.set(m, 'starting', null);
    const worker = new ModuleWorker(m.spec, {
      onSdkCall: (method, params) => this.opts.onSdkCall(id, method, params),
      onLog: (e) => this.opts.onLog(id, e),
      onExit: ({ reason }) => {
        if (gen !== m.generation || m.worker !== worker) return;
        m.worker = null;
        this.crashed(m, `Module ${reason}.`);
      },
    });
    m.worker = worker;
    try {
      await worker.start();
    } catch (err) {
      if (gen !== m.generation) return;
      m.worker = null;
      this.crashed(m, `Failed to start: ${(err as Error).message}`);
      return;
    }
    if (gen !== m.generation) return;
    this.set(m, 'running', null);
    try {
      await this.opts.onStarted?.(id, worker);
    } catch (err) {
      this.opts.onLog(id, {
        level: 'error',
        msg: `Start hook failed: ${(err as Error).message}`,
        source: 'core',
      });
    }
  }

  private recentCrashes(m: Managed) {
    const cutoff = Date.now() - this.policy.windowMs;
    m.crashes = m.crashes.filter((t) => t > cutoff);
    return m.crashes.length;
  }

  /** Crashes since start, all modules (core metrics). */
  totalCrashes = 0;

  private crashed(m: Managed, reason: string) {
    this.totalCrashes++;
    m.crashes.push(Date.now());
    const n = this.recentCrashes(m);
    this.opts.onLog(m.spec.moduleId, { level: 'error', msg: reason, source: 'core' });
    if (n >= this.policy.maxCrashes) {
      this.set(
        m,
        'failed',
        `${reason} Crashed ${n} times in ${Math.round(this.policy.windowMs / 60_000)} min; restart it manually after fixing the cause.`,
      );
      return;
    }
    const delay = Math.min(this.policy.backoffBaseMs * 2 ** (n - 1), this.policy.backoffMaxMs);
    this.set(m, 'backoff', `${reason} Restarting in ${Math.round(delay / 100) / 10} s.`);
    const gen = m.generation;
    m.timer = setTimeout(() => {
      if (gen === m.generation) void this.launch(m);
    }, delay);
    m.timer.unref();
  }

  private set(m: Managed, state: RunState, reason: string | null) {
    m.state = state;
    m.reason = reason;
    m.since = new Date();
    this.opts.onState?.(m.spec.moduleId, this.info(m.spec.moduleId));
  }
}
