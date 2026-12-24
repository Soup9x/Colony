import { and, count, eq, gt, isNull, like, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Manifest, ManifestPermissions } from '@colony/sdk';
import { tlsProblem } from '@colony/sdk';
import { RpcError } from '@colony/sdk/ipc';
import type { Db } from '../db/client.js';
import { moduleKv, secrets } from '../db/schema/index.js';
import type { Scheduler } from '../scheduler/scheduler.js';
import type { SecretBox } from '../secrets/secretBox.js';
import { moduleFetch, type ModuleHttpRequest, type Resolver, type StreamSink } from './http.js';
import { openTls, TLS_LIMITS, type OpenTls } from './tls.js';
import type { ModuleWorker } from './worker.js';

/**
 * The core side of every `sdk.*` call a module worker makes. Each call is validated and
 * checked against the permissions the admin *approved* (not what the manifest asks for).
 * Later services (status, events, devices, metrics, jobs, ...) register their handlers here.
 */

export interface ModuleContext {
  id: string;
  version: string;
  manifest: Manifest;
  /** Approved permissions; empty until the admin approves. */
  permissions: ManifestPermissions;
  /** Hosts of integrations bound to this module ("integration" in permissions.network). */
  integrationHosts: string[];
  /** Hosts of http(s) URLs in this module's widget options on boards (`"widgets"`). */
  widgetHosts: string[];
}

export type SdkHandler = (ctx: ModuleContext, params: unknown) => unknown;

export interface SdkHostDeps {
  db: Db;
  secretBox: SecretBox;
  scheduler: Scheduler;
  getModule(id: string): ModuleContext | undefined;
  getWorker(id: string): ModuleWorker | null;
  onScheduleError?(moduleId: string, err: unknown): void;
  /** DNS resolver for sdk.http (tests inject one). */
  resolver?: Resolver;
}

export const SDK_LIMITS = {
  kvKeyLength: 200,
  kvValueBytes: 256 * 1024,
  kvKeysPerModule: 10_000,
  kvListMax: 1000,
  secretBytes: 16 * 1024,
  secretsPerModule: 100,
  schedulesPerModule: 50,
  /** Outbound requests per module: sustained per second, and burst. */
  httpRate: 5,
  httpBurst: 20,
  /** The same for pictures and other files (`encoding: 'base64'`), counted apart. */
  fileRate: 10,
  fileBurst: 40,
  httpConcurrency: 10,
  /** sdk.http.stream calls at a time (they count as requests too). */
  httpStreams: 4,
};

export const permissionError = (perm: string, why = '') =>
  new RpcError(
    `This module doesn't have the "${perm}" permission${why ? ` (${why})` : ''}. Add it to manifest.json; the admin approves it on install or upgrade.`,
    'ERR_PERMISSION',
  );

const invalid = (method: string, err: z.ZodError) =>
  new RpcError(
    `Invalid arguments to sdk.${method}: ${err.issues.map((i) => `${i.path.join('.') || 'args'} ${i.message}`).join('; ')}`,
    'ERR_INVALID',
  );

const jsonBytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v ?? null));

class TokenBucket {
  private tokens: number;
  private last = Date.now();
  constructor(
    private readonly rate: number,
    private readonly burst: number,
  ) {
    this.tokens = burst;
  }
  take(): boolean {
    const now = Date.now();
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

export class SdkHost {
  private readonly handlers = new Map<string, SdkHandler>();
  private readonly buckets = new Map<string, TokenBucket>();
  private readonly inFlight = new Map<string, number>();
  /** moduleId → worker stream id → how to stop it */
  private readonly streams = new Map<string, Map<string, AbortController>>();
  /** moduleId → worker connection id → the connection, or null while it is being made */
  private readonly tls = new Map<string, Map<string, OpenTls | null>>();
  /** moduleId → worker schedule id → scheduler id */
  private readonly schedules = new Map<string, Map<string, string>>();

  constructor(private readonly deps: SdkHostDeps) {
    this.registerCore();
  }

  /** Register (or replace) the handler for `sdk.<method>`. */
  register<S extends z.ZodType>(
    method: string,
    schema: S,
    fn: (ctx: ModuleContext, p: z.infer<S>) => unknown,
  ): void {
    this.handlers.set(method, (ctx, raw) => {
      const r = schema.safeParse(raw ?? {});
      if (!r.success) throw invalid(method, r.error);
      return fn(ctx, r.data);
    });
  }

  async handle(moduleId: string, method: string, params: unknown): Promise<unknown> {
    const ctx = this.deps.getModule(moduleId);
    if (!ctx) throw new RpcError('Module is not installed.', 'ERR_NOT_INSTALLED');
    const h = this.handlers.get(method);
    if (!h)
      throw new RpcError(
        `sdk.${method} is not available in this version of Colony.`,
        'ERR_NOT_IMPLEMENTED',
      );
    return h(ctx, params);
  }

  /** Drop per-worker state when a worker stops or restarts (schedules die with the worker). */
  cleanup(moduleId: string): void {
    this.deps.scheduler.cancelAll(`module:${moduleId}`);
    this.schedules.delete(moduleId);
    this.inFlight.delete(moduleId);
    for (const s of this.streams.get(moduleId)?.values() ?? []) s.abort();
    this.streams.delete(moduleId);
    for (const c of this.tls.get(moduleId)?.values() ?? []) c?.close();
    this.tls.delete(moduleId);
  }

  private registerCore() {
    const { db } = this.deps;
    const notExpired = or(isNull(moduleKv.expiresAt), gt(moduleKv.expiresAt, sql`now()`));
    const key = z.string().min(1).max(SDK_LIMITS.kvKeyLength);

    // ---- kv: no permission needed, scoped to the module ----
    this.register('kv.get', z.object({ key }), async (ctx, p) => {
      const [row] = await db
        .select({ value: moduleKv.value })
        .from(moduleKv)
        .where(and(eq(moduleKv.moduleId, ctx.id), eq(moduleKv.key, p.key), notExpired));
      return row?.value ?? null;
    });

    this.register(
      'kv.set',
      z.object({
        key,
        value: z.unknown(),
        ttlSec: z
          .number()
          .int()
          .positive()
          .max(366 * 86400)
          .optional(),
      }),
      async (ctx, p) => {
        if (p.value === undefined)
          throw new RpcError('kv.set needs a value (use kv.delete to remove).', 'ERR_INVALID');
        if (jsonBytes(p.value) > SDK_LIMITS.kvValueBytes) {
          throw new RpcError(
            `kv values are limited to ${SDK_LIMITS.kvValueBytes / 1024} KB.`,
            'ERR_TOO_LARGE',
          );
        }
        const expiresAt = p.ttlSec ? new Date(Date.now() + p.ttlSec * 1000) : null;
        await db.transaction(async (tx) => {
          const [existing] = await tx
            .select({ k: moduleKv.key })
            .from(moduleKv)
            .where(and(eq(moduleKv.moduleId, ctx.id), eq(moduleKv.key, p.key)));
          if (!existing) {
            const [c] = await tx
              .select({ n: count() })
              .from(moduleKv)
              .where(eq(moduleKv.moduleId, ctx.id));
            if ((c?.n ?? 0) >= SDK_LIMITS.kvKeysPerModule) {
              throw new RpcError(
                `kv is limited to ${SDK_LIMITS.kvKeysPerModule} keys per module.`,
                'ERR_TOO_LARGE',
              );
            }
          }
          await tx
            .insert(moduleKv)
            .values({ moduleId: ctx.id, key: p.key, value: p.value, expiresAt })
            .onConflictDoUpdate({
              target: [moduleKv.moduleId, moduleKv.key],
              set: { value: p.value, expiresAt, updatedAt: sql`now()` },
            });
        });
        return null;
      },
    );

    this.register('kv.delete', z.object({ key }), async (ctx, p) => {
      await db.delete(moduleKv).where(and(eq(moduleKv.moduleId, ctx.id), eq(moduleKv.key, p.key)));
      return null;
    });

    this.register(
      'kv.list',
      z.object({ prefix: z.string().max(SDK_LIMITS.kvKeyLength).optional() }),
      async (ctx, p) => {
        const escaped = (p.prefix ?? '').replace(/[\\%_]/g, (c) => `\\${c}`);
        return db
          .select({ key: moduleKv.key, value: moduleKv.value })
          .from(moduleKv)
          .where(and(eq(moduleKv.moduleId, ctx.id), like(moduleKv.key, `${escaped}%`), notExpired))
          .orderBy(moduleKv.key)
          .limit(SDK_LIMITS.kvListMax);
      },
    );

    // ---- secrets: needs permissions.secrets ----
    const secretName = z.string().regex(/^[a-zA-Z0-9_.-]{1,100}$/, 'use letters, digits, _ . -');
    const owner = (ctx: ModuleContext) => `module:${ctx.id}`;
    const needSecrets = (ctx: ModuleContext) => {
      if (!ctx.permissions.secrets) throw permissionError('secrets');
    };
    this.register('secrets.get', z.object({ name: secretName }), async (ctx, p) => {
      needSecrets(ctx);
      const [row] = await db
        .select({ value: secrets.value })
        .from(secrets)
        .where(and(eq(secrets.owner, owner(ctx)), eq(secrets.name, p.name)));
      return row ? this.deps.secretBox.open(row.value, `${owner(ctx)}:${p.name}`) : null;
    });
    this.register(
      'secrets.set',
      z.object({ name: secretName, value: z.string() }),
      async (ctx, p) => {
        needSecrets(ctx);
        if (Buffer.byteLength(p.value) > SDK_LIMITS.secretBytes) {
          throw new RpcError('Secrets are limited to 16 KB.', 'ERR_TOO_LARGE');
        }
        const [existing] = await db
          .select({ n: secrets.name })
          .from(secrets)
          .where(and(eq(secrets.owner, owner(ctx)), eq(secrets.name, p.name)));
        if (!existing) {
          const [c] = await db
            .select({ n: count() })
            .from(secrets)
            .where(eq(secrets.owner, owner(ctx)));
          if ((c?.n ?? 0) >= SDK_LIMITS.secretsPerModule) {
            throw new RpcError(
              `Modules can store at most ${SDK_LIMITS.secretsPerModule} secrets.`,
              'ERR_TOO_LARGE',
            );
          }
        }
        const sealed = this.deps.secretBox.seal(p.value, `${owner(ctx)}:${p.name}`);
        await db
          .insert(secrets)
          .values({ owner: owner(ctx), name: p.name, value: sealed })
          .onConflictDoUpdate({
            target: [secrets.owner, secrets.name],
            set: { value: sealed, updatedAt: sql`now()` },
          });
        return null;
      },
    );
    this.register('secrets.delete', z.object({ name: secretName }), async (ctx, p) => {
      needSecrets(ctx);
      await db.delete(secrets).where(and(eq(secrets.owner, owner(ctx)), eq(secrets.name, p.name)));
      return null;
    });

    // ---- http: needs permissions.network (the host allowlist) ----
    const request = z.object({
      url: z.string().max(8192),
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']).optional(),
      headers: z.record(z.string(), z.string()).optional(),
      body: z.string().optional(),
      caCert: z.string().max(65_536).optional(),
    });
    this.register(
      'http.fetch',
      request.extend({
        timeoutMs: z.number().int().positive().optional(),
        encoding: z.literal('base64').optional(),
        /** Skipped the certificate check until API revision 2. Only read to explain that. */
        insecureTls: z.boolean().optional(),
      }),
      async (ctx, { insecureTls, ...p }) => {
        try {
          return await this.request(ctx, p);
        } catch (err) {
          if (
            insecureTls === true &&
            err instanceof RpcError &&
            /CERT|SIGNATURE/.test(err.message)
          ) {
            throw new RpcError(
              `${err.message} (insecureTls was removed: have the admin paste the certificate and pass it as caCert)`,
              err.code,
            );
          }
          throw err;
        }
      },
    );
    // The answer's text goes to the worker as notifications, all of them before the reply.
    const streamId = z.string().min(1).max(50);
    this.register(
      'http.stream',
      request.extend({ streamId, idleTimeoutMs: z.number().int().positive().optional() }),
      async (ctx, { streamId, idleTimeoutMs, ...p }) => {
        let running = this.streams.get(ctx.id);
        if (!running) this.streams.set(ctx.id, (running = new Map()));
        if (running.has(streamId)) throw new RpcError('That stream is running.', 'ERR_INVALID');
        if (running.size >= SDK_LIMITS.httpStreams) {
          throw new RpcError(
            `Too many streams at a time (max ${SDK_LIMITS.httpStreams}).`,
            'ERR_RATE_LIMIT',
          );
        }
        const worker = this.deps.getWorker(ctx.id);
        const abort = new AbortController();
        running.set(streamId, abort);
        try {
          return await this.request(ctx, p, {
            signal: abort.signal,
            onText: (text) => worker?.notify('httpText', { streamId, text }),
            ...(idleTimeoutMs ? { idleTimeoutMs } : {}),
          });
        } finally {
          running.delete(streamId);
        }
      },
    );
    this.register('http.abort', z.object({ streamId }), (ctx, p) => {
      this.streams.get(ctx.id)?.get(p.streamId)?.abort();
      return null;
    });

    // ---- tls: the same hosts, for devices that don't speak HTTP ----
    const tlsId = z.string().min(1).max(50);
    this.register(
      'tls.connect',
      z.object({
        id: tlsId,
        host: z.string().min(1).max(253),
        port: z.number().int().min(1).max(65535),
        serverName: z.string().min(1).max(253).optional(),
        caCert: z.string().max(65_536).optional(),
        maxVersion: z.literal('TLSv1.2').optional(),
        timeoutMs: z.number().int().positive().optional(),
      }),
      async (ctx, { id, ...to }) => {
        const allow = this.allowed(ctx);
        const problem = tlsProblem(to.host, to.port, allow);
        if (problem) throw new RpcError(problem, 'ERR_PERMISSION');
        this.spend(ctx, 'http', SDK_LIMITS.httpRate, SDK_LIMITS.httpBurst);
        let mine = this.tls.get(ctx.id);
        if (!mine) this.tls.set(ctx.id, (mine = new Map()));
        if (mine.has(id)) throw new RpcError('That connection is open.', 'ERR_INVALID');
        if (mine.size >= TLS_LIMITS.perModule) {
          throw new RpcError(
            `Too many connections at a time (max ${TLS_LIMITS.perModule}).`,
            'ERR_LIMIT',
          );
        }
        mine.set(id, null);
        const worker = this.deps.getWorker(ctx.id);
        const all = mine;
        try {
          const made = await openTls(to, allow, this.deps.resolver, {
            data: (d) => worker?.notify('tlsData', { id, data: d.toString('base64') }),
            close: (err) => {
              all.delete(id);
              worker?.notify('tlsClosed', {
                id,
                error: err?.message ?? null,
                ...(err ? { code: err.code } : {}),
              });
            },
          });
          // The worker stopped meanwhile.
          if (this.tls.get(ctx.id) !== all) {
            made.close();
            throw new RpcError('The module stopped.', 'ERR_ABORTED');
          }
          all.set(id, made);
          // After the reply, so that the module has its connection when something arrives.
          setImmediate(() => made.start());
        } catch (err) {
          all.delete(id);
          throw err;
        }
        return null;
      },
    );
    this.register(
      'tls.write',
      z.object({ id: tlsId, data: z.string().max(TLS_LIMITS.writeBytes * 1.4) }),
      (ctx, p) => {
        const c = this.tls.get(ctx.id)?.get(p.id);
        // Over already: the worker hears of that by itself.
        c?.write(Buffer.from(p.data, 'base64'));
        return null;
      },
    );
    this.register('tls.close', z.object({ id: tlsId }), (ctx, p) => {
      this.tls.get(ctx.id)?.get(p.id)?.close();
      this.tls.get(ctx.id)?.delete(p.id);
      return null;
    });

    // ---- schedule: callbacks fire inside the worker ----
    this.register(
      'schedule.add',
      z.object({
        id: z.string().min(1).max(50),
        kind: z.enum(['every', 'cron']),
        spec: z.union([z.string().max(100), z.number()]),
        name: z.string().max(100).optional(),
      }),
      (ctx, p) => {
        const owner = `module:${ctx.id}`;
        if (this.deps.scheduler.count(owner) >= SDK_LIMITS.schedulesPerModule) {
          throw new RpcError(
            `Modules can have at most ${SDK_LIMITS.schedulesPerModule} schedules.`,
            'ERR_TOO_LARGE',
          );
        }
        const fire = async () => {
          const w = this.deps.getWorker(ctx.id);
          if (w) await w.call('scheduleRun', { id: p.id }, 5 * 60_000);
        };
        const opts = {
          owner,
          name: p.name ?? p.id,
          onError: (e: unknown) => this.deps.onScheduleError?.(ctx.id, e),
        };
        let sid: string;
        try {
          sid =
            p.kind === 'every'
              ? this.deps.scheduler.every(p.spec, fire, opts)
              : this.deps.scheduler.cron(String(p.spec), fire, opts);
        } catch (e) {
          throw new RpcError((e as Error).message, 'ERR_INVALID');
        }
        let map = this.schedules.get(ctx.id);
        if (!map) this.schedules.set(ctx.id, (map = new Map()));
        map.set(p.id, sid);
        return null;
      },
    );
    this.register('schedule.cancel', z.object({ id: z.string() }), (ctx, p) => {
      const sid = this.schedules.get(ctx.id)?.get(p.id);
      if (sid) this.deps.scheduler.cancel(sid);
      this.schedules.get(ctx.id)?.delete(p.id);
      return null;
    });
  }

  /** The hosts the admin approved for a module, as they are right now. */
  private allowed(ctx: ModuleContext): string[] {
    const allow = (ctx.permissions.network ?? []).flatMap((h) =>
      h === 'integration' ? ctx.integrationHosts : h === 'widgets' ? ctx.widgetHosts : [h],
    );
    if (!allow.length) throw permissionError('network', 'no hosts approved');
    return allow;
  }

  private spend(ctx: ModuleContext, kind: string, rate: number, burst: number) {
    const key = `${ctx.id}:${kind}`;
    let bucket = this.buckets.get(key);
    if (!bucket) this.buckets.set(key, (bucket = new TokenBucket(rate, burst)));
    if (!bucket.take()) {
      throw new RpcError(
        `Too many requests: modules may make ${rate} per second.`,
        'ERR_RATE_LIMIT',
      );
    }
  }

  /** One outbound request for a module: approved hosts and rate limits, then the fetch. */
  private async request(ctx: ModuleContext, p: ModuleHttpRequest, stream?: StreamSink) {
    const allow = this.allowed(ctx);
    if (p.encoding) this.spend(ctx, 'file', SDK_LIMITS.fileRate, SDK_LIMITS.fileBurst);
    else this.spend(ctx, 'http', SDK_LIMITS.httpRate, SDK_LIMITS.httpBurst);
    const n = this.inFlight.get(ctx.id) ?? 0;
    if (n >= SDK_LIMITS.httpConcurrency) {
      throw new RpcError(
        `Too many concurrent requests (max ${SDK_LIMITS.httpConcurrency}).`,
        'ERR_RATE_LIMIT',
      );
    }
    this.inFlight.set(ctx.id, n + 1);
    try {
      return await moduleFetch(p, allow, this.deps.resolver, {
        openRedirectsFrom: ctx.permissions.network?.includes('widgets') ? ctx.widgetHosts : [],
        ...(stream ? { stream } : {}),
      });
    } finally {
      this.inFlight.set(ctx.id, (this.inFlight.get(ctx.id) ?? 1) - 1);
    }
  }
}
