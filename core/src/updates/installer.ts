import { and, desc, eq, inArray, lt, sql } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { recordActivity } from '../activity/activity.js';
import { createBackup } from '../backup/backups.js';
import type { Db } from '../db/client.js';
import { activityLog, settings as settingsTable, users } from '../db/schema/index.js';
import type { BuildInfo } from './buildInfo.js';
import type { Release } from './github.js';
import type { UpdateService } from './service.js';

/**
 * "Update now" (docs/PLAN.md Phase 6). The core asks the colony-updater sidecar whether it
 * would take the update, backs up, then hands the upgrade to it, and the updater replaces
 * this container. The core never touches Docker.
 *
 * Two kinds of install: published images (`release`: a version to a newer version) and
 * builds from a clone (`local`: the running commit to the newest commit on main, which the
 * updater fetches into the clone and builds). For the second, `from`/`target` are commits.
 *
 * Because the core is replaced half-way, the job is kept in core.settings (`_updateJob`) and
 * picked up by the next start (`resume`), whichever version that is: the new one when the
 * update worked, or the previous one after a rollback, which restored the backup taken here.
 * That backup holds the job as it was while backing up, so `resume` matches the updater's
 * job by versions and time, not by the updater's job id.
 */

const JOB_KEY = '_updateJob';
const LAST_KEY = '_lastUpdate';
/** The build this core ran last time it started: how upgrades from outside are noticed. */
const RUNNING_KEY = '_runningBuild';

/** One update in Admin → Updates → History, from the activity log. */
export interface HistoryEntry {
  id: number;
  time: string;
  /** Who: an admin (Update now), or "outside" (install.sh, docker compose; seen at start). */
  by: { type: 'user'; id: string; name: string | null } | { type: 'outside' } | { type: 'system' };
  kind: 'release' | 'source';
  from: string;
  target: string;
  result: 'updated' | 'rolled-back' | 'failed';
  error: string | null;
  backup: string | null;
}
/** How long to wait for the updater to report the end of a job after a start. */
/** How long the updater gets to accept an update (it validates before answering). */
const START_TIMEOUT_MS = 60_000;
/** The same checks without starting anything (POST /v1/check). */
const CHECK_TIMEOUT_MS = 30_000;
const RESUME_LIMIT_MS = 30 * 60_000;

/** The updater's job, as GET /v1/status returns it (updater/src/updater.ts). */
export interface UpdaterJob {
  id: string;
  from: string;
  target: string;
  backup: string;
  state:
    | 'pulling'
    | 'fetching'
    | 'building'
    | 'switching'
    | 'starting'
    | 'rolling-back'
    | 'done'
    | 'rolled-back'
    | 'failed';
  error: string | null;
  logs: string | null;
  steps: { at: string; state: string; message: string }[];
  startedAt: string;
  finishedAt: string | null;
}
const FINAL = ['done', 'rolled-back', 'failed'];

/** What a build from a clone brings: its merged pull requests, or else its commits. */
export interface Change {
  title: string;
  url: string;
}

export interface InstallJob {
  id: string;
  /** `release`: versions; `source`: commits of a build from a clone. Older records: release. */
  kind?: 'release' | 'source';
  from: string;
  target: string;
  state: 'backing-up' | 'installing';
  startedAt: string;
  actorId: string | null;
  backup: string | null;
  release: Release | null;
  /** source: what the new commits bring (there are no release notes). */
  changes?: Change[];
  /** The updater's progress while this core is still up to ask. */
  steps: UpdaterJob['steps'];
}

export interface LastUpdate {
  id: string;
  kind?: 'release' | 'source';
  from: string;
  target: string;
  result: 'updated' | 'rolled-back' | 'failed';
  error: string | null;
  logs: string | null;
  backup: string | null;
  release: Release | null;
  changes?: Change[];
  steps: UpdaterJob['steps'];
  startedAt: string;
  finishedAt: string;
  /** Dismissed in Admin → Updates. */
  seen: boolean;
}

export type UnavailableReason =
  | 'not_release'
  | 'not_configured'
  | 'unreachable'
  | 'no_update'
  | 'busy'
  // builds from a clone
  | 'source_unknown'
  | 'not_main'
  | 'dirty'
  | 'diverged';

export interface InstallView {
  /** Whether "Update now" can run now, and if not, why. */
  available: boolean;
  reason: UnavailableReason | null;
  /** Error text from the updater when it's unreachable. */
  detail: string | null;
  updaterVersion: string | null;
  job: InstallJob | null;
  last: LastUpdate | null;
}

export class InstallError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;

export class UpdateInstaller {
  #status: {
    at: number;
    value: { version: string; busy: boolean; job: UpdaterJob | null } | Error;
  } | null = null;
  #follow: Promise<void> | null = null;
  #stopped = false;

  constructor(
    private readonly d: {
      db: Db;
      build: BuildInfo;
      databaseUrl: string;
      dataDir: string;
      updates: UpdateService;
      /** COLONY_UPDATER_URL / COLONY_UPDATER_TOKEN; no token = no updater. */
      updaterUrl: string;
      updaterToken: string | undefined;
      log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void };
      fetch?: Fetch;
      now?: () => number;
      sleep?: (ms: number) => Promise<void>;
      pollMs?: number;
    },
  ) {}

  private now() {
    return this.d.now?.() ?? Date.now();
  }
  private sleep(ms: number) {
    return this.d.sleep?.(ms) ?? new Promise<void>((r) => setTimeout(r, ms).unref());
  }

  stop() {
    this.#stopped = true;
  }

  // ---- the updater's API ------------------------------------------------------------------

  private async call<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    timeoutMs = 5000,
  ): Promise<T> {
    const f = this.d.fetch ?? fetch;
    const res = await f(`${this.d.updaterUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.d.updaterToken}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
    if (!res.ok) {
      throw new InstallError(
        json.error === 'unauthorized' ? 'updater_token' : (json.error ?? 'updater_error'),
        res.status === 401 ? 502 : 409,
        json.message ?? `The updater answered ${res.status}.`,
      );
    }
    return json;
  }

  /** The updater's status, cached for a few seconds (Admin → Updates polls during a job). */
  private async updaterStatus(maxAgeMs = 3000) {
    if (!this.d.updaterToken) return null;
    if (this.#status && this.now() - this.#status.at < maxAgeMs) return this.#status.value;
    let value: { version: string; busy: boolean; job: UpdaterJob | null } | Error;
    try {
      value = await this.call('GET', '/v1/status');
    } catch (err) {
      value = err instanceof Error ? err : new Error(String(err));
    }
    this.#status = { at: this.now(), value };
    return value;
  }

  // ---- records ------------------------------------------------------------------------------

  private async read<T>(key: string): Promise<T | null> {
    const [row] = await this.d.db
      .select({ value: settingsTable.value })
      .from(settingsTable)
      .where(eq(settingsTable.key, key));
    return (row?.value ?? null) as T | null;
  }
  private async write(key: string, value: unknown) {
    if (value === null) {
      await this.d.db.delete(settingsTable).where(eq(settingsTable.key, key));
      return;
    }
    await this.d.db
      .insert(settingsTable)
      .values({ key, value })
      .onConflictDoUpdate({ target: settingsTable.key, set: { value, updatedAt: new Date() } });
  }

  // ---- view ---------------------------------------------------------------------------------

  async view(): Promise<InstallView> {
    const [job, last, state] = await Promise.all([
      this.read<InstallJob>(JOB_KEY),
      this.read<LastUpdate>(LAST_KEY),
      this.d.updates.state(),
    ]);
    const status = await this.updaterStatus();
    let reason: UnavailableReason | null = null;
    let detail: string | null = null;
    const b = this.d.build;
    const source = b.installType === 'local';
    const r = state.result;
    if (b.installType !== 'release' && !source) reason = 'not_release';
    else if (!this.d.updaterToken) reason = 'not_configured';
    else if (status instanceof Error) {
      reason = 'unreachable';
      detail = status.message.slice(0, 300);
    } else if (job || status?.busy) reason = 'busy';
    else if (source) {
      // The updater fast-forwards the clone on main: only a clean build of main can follow it.
      if (!b.sha) reason = 'source_unknown';
      else if (b.branch !== 'main') reason = 'not_main';
      else if (b.dirty) reason = 'dirty';
      else if (!(r?.kind === 'commits' && r.updateAvailable && r.latest)) reason = 'no_update';
      else if ((r.aheadBy ?? 0) > 0) reason = 'diverged';
    } else if (!(r?.kind === 'release' && r.updateAvailable)) reason = 'no_update';
    // An upgrade from outside (compose) has no notes of its own: the release check has them.
    const known = state.result?.kind === 'release' ? state.result : null;
    const withNotes =
      last && !last.release && last.result === 'updated' && known?.latestVersion === last.target
        ? { ...last, release: known.release ?? null }
        : last;
    return {
      available: reason === null,
      reason,
      detail,
      updaterVersion: status && !(status instanceof Error) ? status.version : null,
      job,
      last: withNotes,
    };
  }

  /**
   * Colony started on a newer version than last time. When that wasn't "Update now" (which
   * records its own result), e.g. `docker compose pull && up -d`, record it the same way so
   * admins see what changed: the top bar and Admin → Updates show it until dismissed.
   */
  /**
   * At start: compare this build with the one that ran last time and record a change. Builds
   * from a clone all say 0.0.0-dev, so for those the commit decides. `migratedFrom` (the
   * schema's previous version) covers the first start with this record.
   */
  async noteStart(migratedFrom: string | null): Promise<void> {
    const b = this.d.build;
    const prev = await this.read<{ version: string; sha: string | null }>(RUNNING_KEY);
    await this.write(RUNNING_KEY, { version: b.version, sha: b.sha });
    if (!prev) {
      if (migratedFrom && migratedFrom !== b.version) await this.noteUpgrade(migratedFrom);
      return;
    }
    if (b.installType === 'local' && b.sha && prev.sha && prev.sha !== b.sha) {
      await this.noteUpgrade(prev.sha, b.sha, 'source');
    } else if (prev.version !== b.version) {
      await this.noteUpgrade(prev.version);
    }
  }

  async noteUpgrade(
    from: string,
    to: string = this.d.build.version,
    kind: 'release' | 'source' = 'release',
  ): Promise<void> {
    const [job, last] = await Promise.all([
      this.read<InstallJob>(JOB_KEY),
      this.read<LastUpdate>(LAST_KEY),
    ]);
    if (job || last?.target === to) return; // "Update now" did it and reports it itself
    const at = new Date(this.now()).toISOString();
    await this.write(LAST_KEY, {
      id: `start-${to}`,
      ...(kind === 'source' ? { kind } : {}),
      from,
      target: to,
      result: 'updated',
      error: null,
      logs: null,
      backup: null,
      release: null, // filled in from the next update check (see view())
      steps: [],
      startedAt: at,
      finishedAt: at,
      seen: false,
    } satisfies LastUpdate);
    await recordActivity(this.d.db, {
      actorType: 'system',
      action: 'update.detected',
      subject: `colony@${short(to)}`,
      result: 'ok',
      details: { from, target: to, kind },
    });
  }

  /** Every update, newest first: Update now (who, and how it ended) and upgrades from outside. */
  async history(
    before?: number,
    limit = 50,
  ): Promise<{ items: HistoryEntry[]; next: number | null }> {
    const rows = await this.d.db
      .select({
        id: activityLog.id,
        time: activityLog.time,
        action: activityLog.action,
        actorType: activityLog.actorType,
        actorId: activityLog.actorId,
        details: activityLog.details,
        username: users.username,
      })
      .from(activityLog)
      .leftJoin(users, sql`${users.id}::text = ${activityLog.actorId}`)
      .where(
        and(
          inArray(activityLog.action, ['update.install', 'update.detected']),
          before ? lt(activityLog.id, before) : undefined,
        ),
      )
      .orderBy(desc(activityLog.id))
      .limit(limit + 1);
    const items = rows.slice(0, limit).map((r): HistoryEntry => {
      const d = r.details as Record<string, unknown>;
      const str = (v: unknown) => (typeof v === 'string' ? v : null);
      const from = str(d.from) ?? '';
      const target = str(d.target) ?? '';
      const sha = /^[0-9a-f]{40}$/;
      return {
        id: r.id,
        time: r.time.toISOString(),
        by:
          r.action === 'update.detected'
            ? { type: 'outside' }
            : r.actorType === 'user' && r.actorId
              ? { type: 'user', id: r.actorId, name: r.username }
              : { type: 'system' },
        kind: d.kind === 'source' || (sha.test(from) && sha.test(target)) ? 'source' : 'release',
        from,
        target,
        result: d.result === 'rolled-back' || d.result === 'failed' ? d.result : 'updated',
        error: str(d.error),
        backup: str(d.backup),
      };
    });
    return { items, next: rows.length > limit ? items.at(-1)!.id : null };
  }

  async dismissLast(): Promise<void> {
    const last = await this.read<LastUpdate>(LAST_KEY);
    if (last) await this.write(LAST_KEY, { ...last, seen: true });
  }

  // ---- install ------------------------------------------------------------------------------

  /**
   * Starts the update to `target`, which must be the newer release the last check found.
   * Returns once the job is recorded; the backup and the hand-over run in the background.
   */
  async install(target: string, actorId: string): Promise<InstallJob> {
    const source = this.d.build.installType === 'local';
    // A build from a clone gets the newest commit on main: ask GitHub again first.
    if (source && (await this.view()).available) await this.d.updates.check('manual', actorId);
    const view = await this.view();
    if (!view.available) {
      throw new InstallError(
        view.reason ?? 'unavailable',
        409,
        view.detail ?? `Can't update: ${view.reason}.`,
      );
    }
    const state = await this.d.updates.state();
    const r = state.result!;
    if (!source && r.latestVersion !== target) {
      throw new InstallError(
        'stale_target',
        409,
        `${target} isn't the version the last check found (${r.latestVersion ?? 'none'}). Check again.`,
      );
    }
    const from = source ? this.d.build.sha! : this.d.build.version;
    // Whatever main is now (it may have moved on since the page was loaded).
    const to = source ? r.latest!.sha : target;
    // Before the backup: a refusal (the clone moved or has changes, another version runs)
    // is an answer to this request, not a failed update with a backup made for nothing.
    await this.preflight(source ? 'source' : 'release', from, to);
    const job: InstallJob = {
      id: randomBytes(6).toString('hex'),
      kind: source ? 'source' : 'release',
      from,
      target: to,
      state: 'backing-up',
      startedAt: new Date(this.now()).toISOString(),
      actorId,
      backup: null,
      release: source ? null : (r.release ?? null),
      ...(source
        ? {
            changes: (r.pullRequests?.length
              ? r.pullRequests.map((p) => ({ title: `#${p.number} ${p.title}`, url: p.url }))
              : (r.commits ?? []).map((c) => ({ title: c.title, url: c.url }))
            ).slice(0, 50),
          }
        : {}),
      steps: [],
    };
    await this.write(JOB_KEY, job);
    this.#follow = this.run(job).catch((err: unknown) =>
      this.d.log.warn({ err }, 'update failed before the hand-over'),
    );
    return job;
  }

  /**
   * Asks the updater whether it would take this update (it checks the running container,
   * `.env`, and for a build from a clone the clone and its remote). Throws its refusal.
   */
  private async preflight(kind: 'release' | 'source', from: string, target: string) {
    try {
      await this.call(
        'POST',
        '/v1/check',
        { ...(kind === 'source' ? { kind } : {}), target, from },
        CHECK_TIMEOUT_MS,
      );
    } catch (err) {
      if (err instanceof InstallError) {
        // An updater from before this check (it moves to the new version after the core
        // does): it still checks when it gets the update, as it always did.
        if (err.code === 'not_found') return;
        throw err;
      }
      this.#status = null;
      throw new InstallError(
        'unreachable',
        409,
        `The updater didn't answer: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async run(job: InstallJob): Promise<void> {
    try {
      const backup = await createBackup({
        databaseUrl: this.d.databaseUrl,
        dataDir: this.d.dataDir,
        kind: 'pre-update',
        label: `${short(job.from)} → ${short(job.target)}`,
        coreVersion: this.d.build.version,
      });
      job.backup = backup.id;
      await recordActivity(this.d.db, {
        actorType: 'system',
        action: 'backup.create',
        subject: backup.id,
        result: 'ok',
        details: { kind: 'pre-update', label: backup.label },
      });
      job.state = 'installing';
      await this.write(JOB_KEY, job);
      // The updater checks the request before it answers (the running container, the clone and
      // its remote), which takes longer than a status call.
      const r = await this.call<{ job: UpdaterJob }>(
        'POST',
        '/v1/update',
        {
          ...(job.kind === 'source'
            ? { kind: 'source', token: (await this.d.updates.githubToken()) ?? undefined }
            : {}),
          target: job.target,
          from: job.from,
          backup: backup.id,
        },
        START_TIMEOUT_MS,
      );
      this.d.log.info(
        { target: job.target, backup: backup.id, updaterJob: r.job.id },
        'update handed to the updater',
      );
    } catch (err) {
      // No answer isn't a refusal: the updater may have started. Calling that a failure would
      // leave an update running that the page says never began.
      if (job.backup && !(err instanceof InstallError) && (await this.taken(job))) {
        this.d.log.warn({ target: job.target }, 'the updater started without answering in time');
        await this.follow(job);
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      await this.finish(job, {
        result: 'failed',
        error: job.backup
          ? `The updater didn't take the update: ${message}`
          : `The backup before the update failed, so nothing was changed: ${message}`,
        logs: null,
        steps: [],
      });
      return;
    }
    // Follow the updater until this container is replaced (or the job ends without that).
    await this.follow(job);
  }

  /** Whether the updater is working on (or has finished) this job. */
  private async taken(job: InstallJob): Promise<boolean> {
    const status = await this.updaterStatus(0);
    if (!status || status instanceof Error) return false;
    const uj = status.job;
    return Boolean(
      uj &&
      uj.target === job.target &&
      uj.from === job.from &&
      Date.parse(uj.startedAt) >= Date.parse(job.startedAt) - 60_000,
    );
  }

  /** On start: finish the job the previous container (or this version's predecessor) left. */
  async resume(): Promise<void> {
    const job = await this.read<InstallJob>(JOB_KEY);
    if (!job) return;
    this.#follow = this.follow(job);
    await this.#follow;
  }

  /** Waits for the follow-up started by `install` or `resume` (tests). */
  idle(): Promise<void> {
    return this.#follow ?? Promise.resolve();
  }

  private async follow(job: InstallJob): Promise<void> {
    const deadline = this.now() + RESUME_LIMIT_MS;
    const pollMs = this.d.pollMs ?? 3000;
    while (!this.#stopped) {
      const status = await this.updaterStatus(0);
      const uj = status && !(status instanceof Error) ? status.job : null;
      const ours =
        uj &&
        uj.target === job.target &&
        uj.from === job.from &&
        Date.parse(uj.startedAt) >= Date.parse(job.startedAt) - 60_000;
      if (ours) {
        if (FINAL.includes(uj.state)) {
          await this.finish(job, {
            result:
              uj.state === 'done'
                ? 'updated'
                : uj.state === 'rolled-back'
                  ? 'rolled-back'
                  : 'failed',
            error: uj.error,
            logs: uj.logs,
            steps: uj.steps,
            backup: uj.backup,
          });
          return;
        }
        if (job.steps.length !== uj.steps.length) {
          job.steps = uj.steps;
          job.state = 'installing';
          await this.write(JOB_KEY, job);
        }
      } else if (job.state === 'backing-up' && !(status instanceof Error) && !status?.busy) {
        // Left while backing up (the core stopped): the updater never got it.
        await this.finish(job, {
          result: 'failed',
          error: 'Colony stopped while backing up before the update; nothing was changed.',
          logs: null,
          steps: [],
        });
        return;
      }
      if (this.now() > deadline) {
        await this.finish(job, {
          result: 'failed',
          error:
            "Lost track of the update: the updater didn't report how it ended. Check Admin → About for the version that runs.",
          logs: null,
          steps: job.steps,
        });
        return;
      }
      await this.sleep(pollMs);
    }
  }

  private async finish(
    job: InstallJob,
    end: Pick<LastUpdate, 'result' | 'error' | 'logs' | 'steps'> & { backup?: string | null },
  ) {
    const last: LastUpdate = {
      id: job.id,
      ...(job.kind ? { kind: job.kind } : {}),
      ...(job.changes ? { changes: job.changes } : {}),
      from: job.from,
      target: job.target,
      result: end.result,
      error: end.error,
      logs: end.logs,
      backup: end.backup ?? job.backup,
      release: job.release,
      steps: end.steps,
      startedAt: job.startedAt,
      finishedAt: new Date(this.now()).toISOString(),
      seen: false,
    };
    await this.write(LAST_KEY, last);
    await this.write(JOB_KEY, null);
    this.#status = null;
    await recordActivity(this.d.db, {
      actorType: job.actorId ? 'user' : 'system',
      actorId: job.actorId,
      action: 'update.install',
      subject: `colony@${short(job.target)}`,
      result: end.result === 'updated' ? 'ok' : 'error',
      details: {
        from: job.from,
        target: job.target,
        result: end.result,
        backup: last.backup,
        ...(end.error ? { error: end.error.slice(0, 500) } : {}),
      },
    });
    this.d.log.info({ from: job.from, target: job.target, result: end.result }, 'update finished');
    // The version changed (or didn't): ask GitHub again rather than wait for the schedule.
    if (end.result !== 'failed' || job.backup) void this.d.updates.check('start').catch(() => {});
  }
}

/** A commit as people read it (abc1234); versions stay as they are. */
const short = (v: string) => (/^[0-9a-f]{40}$/.test(v) ? v.slice(0, 7) : v);
