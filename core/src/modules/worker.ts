import { fork, type ChildProcess } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  RpcError,
  RpcPeer,
  type CoreToWorker,
  type CoreToWorkerNotify,
  type WorkerCapabilities,
  type WorkerInit,
} from '@colony/sdk/ipc';

/**
 * One sandboxed module process. The supervisor decides when to start and restart it; this
 * class handles the process itself: spawn flags, the init handshake, heartbeats, log capture.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export interface LogEntry {
  level: LogLevel;
  msg: string;
  data?: Record<string, unknown>;
  source: 'sdk' | 'stdout' | 'stderr' | 'core';
}

export interface WorkerSpec {
  moduleId: string;
  version: string;
  /** Unpacked package folder: <data>/modules/<id>/<version>. */
  packageDir: string;
  memoryMb: number;
  init: Omit<WorkerInit, 'moduleId' | 'version' | 'backendPath'>;
}

export interface WorkerHooks {
  /** Handles `sdk.*` calls from the worker (permission checks live there). */
  onSdkCall(method: string, params: unknown): unknown;
  onLog(entry: LogEntry): void;
  /** Unexpected exit, or a kill after missed heartbeats (`reason` says which). */
  onExit(info: { code: number | null; signal: NodeJS.Signals | null; reason: string }): void;
}

export const WORKER_TIMING = {
  initTimeoutMs: 15_000,
  heartbeatMs: 5_000,
  heartbeatTimeoutMs: 2_000,
  missedHeartbeats: 3,
  stopGraceMs: 3_000,
  /** Log lines per second per module before lines are dropped. */
  logRate: 100,
};

/** The worker entry: TypeScript sources in dev/tests (Node strips types), compiled JS in the image. */
export function workerRuntime(): { entry: string; readDir: string } {
  const require = createRequire(import.meta.url);
  const sdkDir = realpathSync(dirname(require.resolve('@colony/sdk/package.json')));
  const src = join(sdkDir, 'src', 'runtime', 'worker.ts');
  if (existsSync(src)) return { entry: src, readDir: join(sdkDir, 'src') };
  return { entry: join(sdkDir, 'dist', 'runtime', 'worker.js'), readDir: join(sdkDir, 'dist') };
}

export class ModuleWorker {
  private child: ChildProcess | null = null;
  private rpc: RpcPeer | null = null;
  private heartbeat: NodeJS.Timeout | null = null;
  private missed = 0;
  private stopping = false;
  private exitReason: string | null = null;
  private logTokens = WORKER_TIMING.logRate;
  private logRefill: NodeJS.Timeout | null = null;
  private dropped = 0;
  capabilities: WorkerCapabilities | null = null;
  readonly startedAt = Date.now();

  constructor(
    readonly spec: WorkerSpec,
    private readonly hooks: WorkerHooks,
  ) {}

  get pid(): number | undefined {
    return this.child?.pid;
  }

  async start(): Promise<WorkerCapabilities> {
    const { entry, readDir } = workerRuntime();
    const pkgDir = realpathSync(this.spec.packageDir);
    const child = fork(entry, [], {
      execArgv: [
        '--permission',
        `--allow-fs-read=${pkgDir}`,
        `--allow-fs-read=${readDir}`,
        `--max-old-space-size=${this.spec.memoryMb}`,
        '--disallow-code-generation-from-strings',
        '--disable-proto=throw',
        '--no-addons',
      ],
      // Nothing from the core's environment (DB URL, master key, ...) reaches modules.
      env: { NODE_ENV: process.env.NODE_ENV ?? 'production', TZ: 'UTC' },
      cwd: pkgDir,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      serialization: 'json',
    });
    this.child = child;

    const rpc = new RpcPeer(
      (msg) => {
        if (!child.connected) throw new Error('worker disconnected');
        child.send(msg);
      },
      (method, params) => this.dispatch(method, params),
    );
    this.rpc = rpc;
    child.on('message', (m) => rpc.handle(m));

    for (const [stream, level] of [
      [child.stdout, 'info'],
      [child.stderr, 'error'],
    ] as const) {
      if (!stream) continue;
      const source = level === 'info' ? 'stdout' : 'stderr';
      createInterface({ input: stream }).on('line', (line) =>
        this.log({ level, msg: line, source }),
      );
    }
    this.logRefill = setInterval(() => {
      if (this.dropped > 0) {
        this.hooks.onLog({
          level: 'warn',
          msg: `Dropped ${this.dropped} log lines (over ${WORKER_TIMING.logRate}/s).`,
          source: 'core',
        });
        this.dropped = 0;
      }
      this.logTokens = WORKER_TIMING.logRate;
    }, 1000);

    const exited = new Promise<never>((_, reject) => {
      child.once('exit', (code, signal) => {
        this.cleanup();
        rpc.close('Module worker exited.');
        const reason =
          this.exitReason ??
          (signal
            ? `killed by ${signal}`
            : code === 0
              ? 'exited'
              : `exited with code ${String(code)}`);
        if (!this.stopping) this.hooks.onExit({ code, signal, reason });
        reject(new Error(`Module worker ${reason} during start.`));
      });
      child.once('error', (err) =>
        this.log({ level: 'error', msg: `spawn error: ${err.message}`, source: 'core' }),
      );
    });
    exited.catch(() => {}); // only awaited during start

    const caps = await Promise.race([
      rpc.call<WorkerCapabilities>(
        'init',
        {
          ...this.spec.init,
          moduleId: this.spec.moduleId,
          version: this.spec.version,
          backendPath: join(pkgDir, 'backend.js'),
        } satisfies WorkerInit,
        WORKER_TIMING.initTimeoutMs,
      ),
      exited,
    ]).catch((err: unknown) => {
      this.kill('init failed');
      throw err;
    });
    this.capabilities = caps;
    this.startHeartbeat();
    return caps;
  }

  private dispatch(method: string, params: unknown): unknown {
    if (method === 'log') {
      const p = params as { level?: string; msg?: unknown; data?: Record<string, unknown> };
      const level =
        (['debug', 'info', 'warn', 'error'] as const).find((l) => l === p.level) ?? 'info';
      this.log({
        level,
        msg: String(p.msg).slice(0, 8000),
        source: 'sdk',
        ...(p.data ? { data: p.data } : {}),
      });
      return null;
    }
    if (method.startsWith('sdk.')) return this.hooks.onSdkCall(method.slice(4), params);
    throw new RpcError(`Unknown method ${method}`, 'ERR_UNKNOWN_METHOD');
  }

  private log(entry: LogEntry) {
    if (entry.source !== 'core' && this.logTokens <= 0) {
      this.dropped++;
      return;
    }
    if (entry.source !== 'core') this.logTokens--;
    this.hooks.onLog(entry);
  }

  private startHeartbeat() {
    this.heartbeat = setInterval(() => {
      if (!this.rpc) return;
      this.rpc
        .call('ping', undefined, WORKER_TIMING.heartbeatTimeoutMs)
        .then(() => {
          this.missed = 0;
        })
        .catch(() => {
          this.missed++;
          if (this.missed >= WORKER_TIMING.missedHeartbeats) {
            this.kill(`stopped responding (${this.missed} missed heartbeats)`);
          }
        });
    }, WORKER_TIMING.heartbeatMs);
    this.heartbeat.unref();
  }

  call<K extends keyof CoreToWorker>(
    method: K,
    params: CoreToWorker[K]['params'],
    timeoutMs?: number,
  ): Promise<CoreToWorker[K]['result']> {
    if (!this.rpc) return Promise.reject(new RpcError('Module is not running.', 'ERR_NOT_RUNNING'));
    return this.rpc.call(method, params, timeoutMs);
  }

  notify<K extends keyof CoreToWorkerNotify>(method: K, params: CoreToWorkerNotify[K]): void {
    this.rpc?.notify(method, params);
  }

  /** Graceful stop: ask, then SIGKILL after the grace period. Never fires onExit. */
  async stop(): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    this.stopping = true;
    const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    this.rpc?.call('shutdown', undefined, 1000).catch(() => {});
    const timer = setTimeout(() => child.kill('SIGKILL'), WORKER_TIMING.stopGraceMs);
    await gone;
    clearTimeout(timer);
  }

  /** Kill now (hung or misbehaving). onExit reports `reason`. */
  kill(reason: string): void {
    this.exitReason ??= reason;
    this.child?.kill('SIGKILL');
  }

  private cleanup() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    if (this.logRefill) clearInterval(this.logRefill);
    this.heartbeat = null;
    this.logRefill = null;
  }
}
