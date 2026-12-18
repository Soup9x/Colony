import { randomBytes } from 'node:crypto';
import { chown, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CommandError, tail, type Docker } from './docker.js';
import { readEnvValue, writeEnvValue } from './envfile.js';

/**
 * The one procedure the updater runs (docs/PLAN.md Phase 6): upgrade the `colony` service to
 * a release, and if it doesn't come up as that release, put the previous version back and
 * have it restore the pre-update backup the core made just before. It runs nothing else.
 *
 *   pulling  → the new images are downloaded; a failure here changes nothing
 *   switching → COLONY_VERSION in .env is set to the new version and `colony` recreated
 *   starting → wait until the container is healthy and runs the new version
 *   done | rolling-back → rolled-back | failed
 */

export const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const BACKUP_ID = /^[0-9]{8}T[0-9]{6}Z-(pre-update|manual|scheduled)-[0-9a-f]{6}$/;
export const COLONY = 'colony';
export const SELF = 'colony-updater';

export type JobState =
  'pulling' | 'switching' | 'starting' | 'rolling-back' | 'done' | 'rolled-back' | 'failed';
const FINAL: JobState[] = ['done', 'rolled-back', 'failed'];

export interface Job {
  id: string;
  from: string;
  target: string;
  /** COLONY_VERSION in .env before the update (what a rollback puts back). */
  previousTag: string;
  backup: string;
  state: JobState;
  /** Why it was rolled back or failed: a sentence for people, not a code. */
  error: string | null;
  /** The last lines of `docker logs colony` when the new version failed. */
  logs: string | null;
  steps: { at: string; state: JobState; message: string }[];
  startedAt: string;
  finishedAt: string | null;
}

export class RequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export interface UpdaterDeps {
  docker: Docker;
  /** The install folder (docker-compose.yml, .env), mounted at the same path as on the host. */
  installDir: string;
  /** Colony's data volume (backups, restore requests); the updater keeps its job file there. */
  dataDir: string;
  /** How long a version gets to become healthy (migrations run before it's ready). */
  healthTimeoutMs: number;
  pollMs: number;
  log: (msg: string, o?: object) => void;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

export class Updater {
  #job: Job | null = null;
  #running: Promise<void> | null = null;
  /** Set synchronously when a request starts, so two requests can't both pass the checks. */
  #claimed = false;
  readonly #d: Required<UpdaterDeps>;

  constructor(deps: UpdaterDeps) {
    this.#d = {
      now: () => new Date(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      ...deps,
    };
  }

  get job(): Job | null {
    return this.#job;
  }
  get busy(): boolean {
    return this.#claimed || this.#running !== null;
  }
  /** Resolves when the current job (if any) has finished. Tests and shutdown. */
  idle(): Promise<void> {
    return this.#running ?? Promise.resolve();
  }

  get #jobFile() {
    return join(this.#d.dataDir, 'updater', 'job.json');
  }
  get #envFile() {
    return join(this.#d.installDir, '.env');
  }

  /** Load the last job. One left unfinished (the updater was stopped mid-way) is failed. */
  async load(): Promise<void> {
    const raw = await readFile(this.#jobFile, 'utf8').catch(() => null);
    if (!raw) return;
    this.#job = JSON.parse(raw) as Job;
    if (!FINAL.includes(this.#job.state)) {
      await this.#finish(
        'failed',
        `The updater was stopped during the update (while ${this.#job.state}). Check that Colony ` +
          `runs; the backup made before the update is ${this.#job.backup}.`,
      );
    }
  }

  /** Validate an update request and start it. Returns the new job. */
  async start(req: { target: unknown; from: unknown; backup: unknown }): Promise<Job> {
    if (this.busy) throw new RequestError('busy', 'An update is already running.', 409);
    this.#claimed = true;
    try {
      return await this.#start(req);
    } finally {
      this.#claimed = false;
    }
  }

  async #start(req: { target: unknown; from: unknown; backup: unknown }): Promise<Job> {
    const { target, from, backup } = req;
    if (typeof target !== 'string' || !VERSION.test(target)) {
      throw new RequestError('bad_request', 'target must be a version like 1.2.3');
    }
    if (typeof from !== 'string' || !VERSION.test(from)) {
      throw new RequestError('bad_request', 'from must be a version like 1.2.3');
    }
    if (typeof backup !== 'string' || !BACKUP_ID.test(backup)) {
      throw new RequestError('bad_request', 'backup must be a backup id');
    }
    if (compareVersions(target, from) <= 0) {
      throw new RequestError('not_newer', `${target} isn't newer than ${from}.`);
    }
    const manifest = join(this.#d.dataDir, 'backups', backup, 'manifest.json');
    if (!(await stat(manifest).catch(() => null))) {
      throw new RequestError('no_backup', `Backup ${backup} doesn't exist.`);
    }
    const previousTag = await readEnvValue(this.#envFile, 'COLONY_VERSION').catch(() => null);
    if (!previousTag) {
      throw new RequestError('no_env', `Can't read COLONY_VERSION from ${this.#envFile}.`, 500);
    }
    if (previousTag === 'local') {
      throw new RequestError(
        'local_build',
        'This install builds its image from a clone; upgrade it with install.sh --build.',
      );
    }
    const running = await this.#d.docker.inspect(COLONY);
    if (running?.version !== from) {
      throw new RequestError(
        'version_mismatch',
        `Colony runs ${running?.version ?? 'nothing'}, not ${from}.`,
        409,
      );
    }
    const now = this.#d.now().toISOString();
    this.#job = {
      id: randomBytes(8).toString('hex'),
      from,
      target,
      previousTag,
      backup,
      state: 'pulling',
      error: null,
      logs: null,
      steps: [],
      startedAt: now,
      finishedAt: null,
    };
    await this.#step('pulling', `Downloading Colony ${target}.`);
    const snapshot = structuredClone(this.#job);
    this.#running = this.#run(this.#job).finally(() => {
      this.#running = null;
    });
    return snapshot;
  }

  async #run(job: Job): Promise<void> {
    const d = this.#d;
    try {
      // Both images, at the new version. Nothing has changed yet if this fails.
      await d.docker.compose(['pull', '--quiet', COLONY, 'updater'], {
        COLONY_VERSION: job.target,
      });
    } catch (err) {
      await this.#finish(
        'failed',
        `Couldn't download Colony ${job.target}; nothing was changed. ${detail(err)}`,
      );
      return;
    }

    try {
      await this.#step('switching', `Switching to ${job.target}.`);
      await writeEnvValue(this.#envFile, 'COLONY_VERSION', job.target);
      await d.docker.compose(['up', '-d', '--no-deps', COLONY]);
      await this.#step('starting', `Waiting for Colony ${job.target} to start.`);
      const problem = await this.#waitFor(job.target);
      if (!problem) {
        await this.#finish('done', null);
        await this.#refreshSelf(job.target);
        return;
      }
      job.logs = await d.docker.logsTail(COLONY, 40);
      await this.#rollBack(job, problem);
    } catch (err) {
      job.logs ??= await d.docker.logsTail(COLONY, 40).catch(() => null);
      await this.#rollBack(job, `The update stopped with an error: ${detail(err)}`);
    }
  }

  async #rollBack(job: Job, reason: string): Promise<void> {
    const d = this.#d;
    try {
      await this.#step('rolling-back', `${reason} Going back to ${job.from}.`);
      // The previous version restores the backup the core made before the update, at start.
      await this.#requestRestore(job.backup, `Update to ${job.target} failed: ${reason}`);
      await writeEnvValue(this.#envFile, 'COLONY_VERSION', job.previousTag);
      await d.docker.compose(['up', '-d', '--no-deps', '--force-recreate', COLONY]);
      const problem = await this.#waitFor(job.from);
      if (!problem) {
        await this.#finish('rolled-back', reason);
        return;
      }
      await this.#finish(
        'failed',
        `${reason} Going back to ${job.from} didn't work either: ${problem} ` +
          `The backup made before the update is ${job.backup}; see docs/INSTALL.md.`,
      );
    } catch (err) {
      await this.#finish(
        'failed',
        `${reason} Going back to ${job.from} failed: ${detail(err)} ` +
          `The backup made before the update is ${job.backup}; see docs/INSTALL.md.`,
      );
    }
  }

  /** Null once `colony` is healthy on `version`, else why not (timeout, crash loop). */
  async #waitFor(version: string): Promise<string | null> {
    const d = this.#d;
    const deadline = d.now().getTime() + d.healthTimeoutMs;
    for (;;) {
      const c = await d.docker.inspect(COLONY);
      if (c?.running && c.version === version && c.health === 'healthy') return null;
      if (c && c.restartCount >= 3) {
        return `Colony ${version} keeps stopping (restarted ${c.restartCount} times).`;
      }
      if (d.now().getTime() >= deadline) {
        const mins = Math.round(d.healthTimeoutMs / 60_000);
        return `Colony ${version} wasn't ready within ${mins} minutes.`;
      }
      await d.sleep(d.pollMs);
    }
  }

  /** Same file as core/src/backup/backups.ts requestRestore, owned like the data folder. */
  async #requestRestore(backup: string, reason: string) {
    const dir = join(this.#d.dataDir, 'restore');
    const owner = await stat(this.#d.dataDir);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chown(dir, owner.uid, owner.gid).catch(() => {});
    const tmp = join(dir, '.pending.json.tmp');
    const body = { backup, reason: reason.slice(0, 500), requestedAt: this.#d.now().toISOString() };
    await writeFile(tmp, JSON.stringify(body), { mode: 0o600 });
    await chown(tmp, owner.uid, owner.gid).catch(() => {});
    await rename(tmp, join(dir, 'pending.json'));
  }

  /**
   * The updater's own image moves to the new version too. It can't recreate its own
   * container (that stops it half-way), so a one-off container from the new image does.
   */
  async #refreshSelf(target: string) {
    const d = this.#d;
    try {
      const self = await d.docker.inspect(SELF);
      const mount = self?.mounts.find((m) => m.destination === d.installDir);
      if (!self || !mount) throw new Error('the updater container or its install mount is missing');
      const repo = self.image.replace(/:[^/:]+$/, '');
      await d.docker.startRefresh({
        image: `${repo}:${target}`,
        installSource: mount.source,
        installDir: d.installDir,
      });
      d.log('updater refresh started', { image: `${repo}:${target}` });
    } catch (err) {
      // Not fatal: Colony is updated; the updater moves on at the next `docker compose up -d`.
      d.log('could not refresh the updater', { err: detail(err) });
    }
  }

  async #step(state: JobState, message: string) {
    const job = this.#job!;
    job.state = state;
    job.steps.push({ at: this.#d.now().toISOString(), state, message });
    this.#d.log(message, { job: job.id, state });
    await this.#save();
  }

  async #finish(state: 'done' | 'rolled-back' | 'failed', error: string | null) {
    const job = this.#job!;
    job.error = error;
    job.finishedAt = this.#d.now().toISOString();
    const message =
      state === 'done'
        ? `Updated to ${job.target}.`
        : state === 'rolled-back'
          ? `Rolled back to ${job.from}.`
          : `Update failed: ${error}`;
    await this.#step(state, message);
  }

  async #save() {
    const dir = join(this.#d.dataDir, 'updater');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = `${this.#jobFile}.tmp`;
    await writeFile(tmp, JSON.stringify(this.#job, null, 2), { mode: 0o600 });
    await rename(tmp, this.#jobFile);
  }
}

function detail(err: unknown): string {
  if (err instanceof CommandError) return `${err.message}: ${tail(err.output, 5)}`;
  return err instanceof Error ? err.message : String(err);
}
