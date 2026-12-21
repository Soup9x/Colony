import { randomBytes } from 'node:crypto';
import { chown, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureAgentKey } from './agentKey.js';
import { CommandError, tail, type Docker } from './docker.js';
import { readEnvValue, writeEnvValue } from './envfile.js';
import { SHA, type Git } from './git.js';

/**
 * The one procedure the updater runs (docs/PLAN.md Phase 6): upgrade the `colony` service to
 * a release, and if it doesn't come up as that release, put the previous version back and
 * have it restore the pre-update backup the core made just before. It runs nothing else.
 *
 *   pulling  → the new images are downloaded; a failure here changes nothing
 *   switching → COLONY_VERSION in .env is set to the new version and `colony` recreated
 *   starting → wait until the container is healthy and runs the new version
 *   done | rolling-back → rolled-back | failed
 *
 * An install built from a clone (`install.sh --build`, COLONY_VERSION=local) has nothing to
 * pull. Its procedure takes the clone to the commit Colony found on `main` and builds it:
 *
 *   fetching → `git fetch origin main`; the target must be on it, a fast-forward from the
 *              running commit; a failure here changes nothing
 *   building → the clone moves to the target and the images are built from it; if the
 *              Colony image doesn't build, the clone goes back and nothing else changed
 *   switching → `colony` recreated on the new image (the previous one is kept as
 *              `:local-previous`)
 *   starting → as above, by commit; a rollback retags the previous image, puts the clone
 *              back on the previous commit and restores the backup
 */

export const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const BACKUP_ID = /^[0-9]{8}T[0-9]{6}Z-(pre-update|manual|scheduled)-[0-9a-f]{6}$/;
export const COLONY = 'colony';
export const SELF = 'colony-updater';

export type JobState =
  | 'pulling'
  | 'fetching'
  | 'building'
  | 'switching'
  | 'starting'
  | 'rolling-back'
  | 'done'
  | 'rolled-back'
  | 'failed';
const FINAL: JobState[] = ['done', 'rolled-back', 'failed'];

export interface Job {
  id: string;
  /** `release`: versions from/to; `source`: commits (a build from a clone). */
  kind?: 'release' | 'source';
  from: string;
  target: string;
  /** source: the image `colony` ran before, which a rollback puts back. */
  previousImage?: string | null;
  /** COLONY_VERSION in .env before the update (what a rollback puts back). */
  previousTag: string;
  backup: string;
  /**
   * Colony's own images this job left without a use (names, or ids of images no name points
   * at any more), still to be removed. Emptied as they go; see `#prune`.
   */
  superseded?: string[];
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
  /** The clone a build-from-clone install is built from (COLONY_SOURCE_DIR), if any. */
  git?: Git | null;
  sourceDir?: string | null;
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
      git: null,
      sourceDir: null,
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
      return;
    }
    // What the last job couldn't remove yet: the image this updater ran on until it moved.
    await this.#prune();
  }

  /** Validate an update request and start it. Returns the new job. */
  async start(req: {
    kind?: unknown;
    target: unknown;
    from: unknown;
    backup: unknown;
    token?: unknown;
  }): Promise<Job> {
    if (this.busy) throw new RequestError('busy', 'An update is already running.', 409);
    this.#claimed = true;
    try {
      return req.kind === 'source' ? await this.#startSource(req) : await this.#start(req);
    } finally {
      this.#claimed = false;
    }
  }

  /**
   * Whether `start` would take this update, without starting it: the same checks (all but
   * the backup, which the core only makes once this passes), and nothing is changed. Throws
   * the refusal `start` would.
   */
  async check(req: { kind?: unknown; target: unknown; from: unknown }): Promise<void> {
    if (this.busy) throw new RequestError('busy', 'An update is already running.', 409);
    if (req.kind === 'source') await this.#checkSource(req, null);
    else await this.#checkRelease(req, null);
  }

  /** The backup the core made for this update: a well-formed id of one that exists. */
  async #checkBackup(backup: unknown): Promise<string> {
    if (typeof backup !== 'string' || !BACKUP_ID.test(backup)) {
      throw new RequestError('bad_request', 'backup must be a backup id');
    }
    const manifest = join(this.#d.dataDir, 'backups', backup, 'manifest.json');
    if (!(await stat(manifest).catch(() => null))) {
      throw new RequestError('no_backup', `Backup ${backup} doesn't exist.`);
    }
    return backup;
  }

  async #checkRelease(
    req: { target: unknown; from: unknown },
    backup: { id: unknown } | null,
  ): Promise<{ target: string; from: string; previousTag: string }> {
    const { target, from } = req;
    if (typeof target !== 'string' || !VERSION.test(target)) {
      throw new RequestError('bad_request', 'target must be a version like 1.2.3');
    }
    if (typeof from !== 'string' || !VERSION.test(from)) {
      throw new RequestError('bad_request', 'from must be a version like 1.2.3');
    }
    if (backup && (typeof backup.id !== 'string' || !BACKUP_ID.test(backup.id))) {
      throw new RequestError('bad_request', 'backup must be a backup id');
    }
    if (compareVersions(target, from) <= 0) {
      throw new RequestError('not_newer', `${target} isn't newer than ${from}.`);
    }
    if (backup) await this.#checkBackup(backup.id);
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
    return { target, from, previousTag };
  }

  async #start(req: { target: unknown; from: unknown; backup: unknown }): Promise<Job> {
    const { target, from, previousTag } = await this.#checkRelease(req, { id: req.backup });
    const backup = req.backup as string;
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
      const problem = await this.#waitFor({ version: job.target }, job.target);
      if (!problem) {
        await this.#finish('done', null);
        // The version before: nothing runs it now (the updater's own goes once it has moved).
        await this.#prune(await this.#previousImages(job));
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
      const problem = await this.#waitFor({ version: job.from }, job.from);
      if (!problem) {
        await this.#finish('rolled-back', reason);
        // The version that didn't start isn't kept around.
        await this.#prune(await this.#releaseImages([job.target], job.previousTag, job.from));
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

  // ---- builds from a clone ----------------------------------------------------------------

  async #checkSource(
    req: { target: unknown; from: unknown; token?: unknown },
    backup: { id: unknown } | null,
  ): Promise<{ target: string; from: string; git: Git; image: string }> {
    const { target, from, token } = req;
    const d = this.#d;
    if (typeof target !== 'string' || !SHA.test(target)) {
      throw new RequestError('bad_request', 'target must be a full commit id');
    }
    if (typeof from !== 'string' || !SHA.test(from)) {
      throw new RequestError('bad_request', 'from must be a full commit id');
    }
    if (backup && (typeof backup.id !== 'string' || !BACKUP_ID.test(backup.id))) {
      throw new RequestError('bad_request', 'backup must be a backup id');
    }
    if (token != null && (typeof token !== 'string' || !/^[A-Za-z0-9_]{20,255}$/.test(token))) {
      throw new RequestError('bad_request', 'token must be a GitHub token');
    }
    if (target === from) throw new RequestError('not_newer', 'Colony already runs that commit.');
    const git = d.git;
    if (!git || !d.sourceDir) {
      throw new RequestError(
        'no_source',
        "The updater can't see the clone this Colony was built from. Run install.sh --build " +
          'once more from the clone to set it up.',
      );
    }
    if (backup) await this.#checkBackup(backup.id);
    const previousTag = await readEnvValue(this.#envFile, 'COLONY_VERSION').catch(() => null);
    if (previousTag !== 'local') {
      throw new RequestError(
        'not_local',
        "This install uses published images, it isn't built from a clone.",
      );
    }
    const running = await d.docker.inspect(COLONY);
    if (running?.sha !== from) {
      throw new RequestError(
        'version_mismatch',
        `Colony runs ${short(running?.sha) || 'nothing'}, not ${short(from)}.`,
        409,
      );
    }
    // The clone has to be where that build came from, with nothing of the admin's own in it.
    let head: string;
    let ssh: boolean;
    try {
      const branch = await git.branch();
      if (branch !== 'main') {
        throw new RequestError(
          'not_main',
          `The clone (${d.sourceDir}) is on ${branch ?? 'a detached commit'}, not main.`,
          409,
        );
      }
      if (await git.dirty()) {
        throw new RequestError(
          'dirty',
          `The clone (${d.sourceDir}) has uncommitted changes. Commit or undo them first.`,
          409,
        );
      }
      head = await git.head();
      ssh = await git.sshOrigin();
    } catch (err) {
      if (err instanceof RequestError) throw err;
      throw new RequestError(
        'no_source',
        `Can't read the clone at ${d.sourceDir}: ${detail(err)}`,
        500,
      );
    }
    if (head !== from) {
      throw new RequestError(
        'clone_moved',
        `The clone is at ${short(head)}, but Colony runs ${short(from)}. Run install.sh --build ` +
          'to build what the clone has, or move the clone back.',
        409,
      );
    }
    // The fetch would fail anyway (there are no SSH keys in here): say so, and how to fix it.
    if (ssh) {
      const repo = await git.githubRepo().catch(() => '');
      const url = repo ? `https://github.com/${repo}.git` : '<the HTTPS address>';
      throw new RequestError(
        'ssh_origin',
        `The clone (${d.sourceDir}) fetches from its origin over SSH, and the updater has no ` +
          `SSH keys. Let it fetch over HTTPS: git -C ${d.sourceDir} remote set-url origin ${url} ` +
          '(pushing can stay on SSH: git remote set-url --push origin <the SSH address>). ' +
          'Or keep upgrading with git pull and install.sh --build.',
        409,
      );
    }
    return { target, from, git, image: running.imageId };
  }

  async #startSource(req: {
    target: unknown;
    from: unknown;
    backup: unknown;
    token?: unknown;
  }): Promise<Job> {
    const d = this.#d;
    const { target, from, git, image } = await this.#checkSource(req, { id: req.backup });
    const backup = req.backup as string;
    const { token } = req;
    const now = d.now().toISOString();
    this.#job = {
      id: randomBytes(8).toString('hex'),
      kind: 'source',
      from,
      target,
      previousTag: 'local',
      previousImage: image,
      backup,
      state: 'fetching',
      error: null,
      logs: null,
      steps: [],
      startedAt: now,
      finishedAt: null,
    };
    await this.#step('fetching', `Getting ${short(target)} from main.`);
    const snapshot = structuredClone(this.#job);
    // The token is used for this fetch and never stored, not even in the job file.
    const fetchToken = typeof token === 'string' ? token : null;
    this.#running = this.#runSource(this.#job, git, fetchToken).finally(() => {
      this.#running = null;
    });
    return snapshot;
  }

  async #images() {
    const env = async (k: string, fallback: string) =>
      (await readEnvValue(this.#envFile, k).catch(() => null)) || fallback;
    return {
      colony: await env('COLONY_IMAGE', 'ghcr.io/soup9x/colony'),
      updater: await env('COLONY_UPDATER_IMAGE', 'ghcr.io/soup9x/colony-updater'),
      // Fixed: the core's install commands for Docker agents name this one (local builds).
      agent: 'ghcr.io/soup9x/colony-agent',
    };
  }

  /**
   * What makes the agents of this build update themselves (docs/AGENT.md "Updates"): the
   * install's own signing key and a build number that grows with the agent's code. Without
   * them Colony still builds; its agents just aren't signed.
   */
  async #agentSigning(
    git: Git,
    sha: string,
  ): Promise<{ key: string; args: Record<string, string> } | null> {
    try {
      const key = await ensureAgentKey(this.#d.installDir);
      const n = await git.agentBuildNumber(sha);
      return {
        key: key.path,
        args: { COLONY_AGENT_VERSION: `0.0.0-dev.${n}`, COLONY_AGENT_KEY_ID: key.id },
      };
    } catch (err) {
      this.#d.log('agent builds will not be signed', { err: detail(err) });
      return null;
    }
  }

  async #runSource(job: Job, git: Git, token: string | null): Promise<void> {
    const d = this.#d;
    const src = d.sourceDir!;
    try {
      await git.fetchMain(token);
      const tip = await git.originMain();
      if (!(await git.isAncestor(job.target, tip))) {
        throw new Error(`${short(job.target)} isn't on main.`);
      }
      if (!(await git.isAncestor(job.from, job.target))) {
        throw new Error(
          `${short(job.target)} doesn't follow ${short(job.from)} (no fast-forward).`,
        );
      }
    } catch (err) {
      await this.#finish(
        'failed',
        `Couldn't get the new code; nothing was changed. ${detail(err)}`,
      );
      return;
    }

    const images = await this.#images();
    const replaced: string[] = [];
    try {
      await this.#step(
        'building',
        `Building Colony ${short(job.target)}. This takes a few minutes.`,
      );
      await git.fastForward(job.target);
      // The images these names point at now; once this update is over, no name does.
      for (const name of [
        `${images.colony}:local-previous`,
        `${images.updater}:local`,
        `${images.agent}:local`,
      ]) {
        const id = await d.docker.imageId(name).catch(() => null);
        if (id && id !== job.previousImage) replaced.push(id);
      }
      // What runs now stays at hand under another name: the rollback puts it back.
      await d.docker.tag(job.previousImage!, `${images.colony}:local-previous`);
      const signing = await this.#agentSigning(git, job.target);
      await d.docker.build({
        context: src,
        dockerfile: 'deploy/Dockerfile',
        tag: `${images.colony}:local`,
        ...(signing ? { agentKey: signing.key } : {}),
        args: {
          ...signing?.args,
          COLONY_LOCAL_BUILD: '1',
          COLONY_BUILD_SHA: job.target,
          COLONY_BUILD_BRANCH: 'main',
          COLONY_BUILD_COMMIT_DATE: await git.commitDate(job.target),
          COLONY_BUILD_REPO: await git.githubRepo(),
          COLONY_BUILD_DIRTY: '0',
          COLONY_BUILD_TIME: d
            .now()
            .toISOString()
            .replace(/\.\d+Z$/, 'Z'),
          COLONY_BUILD_SOURCE_DIR: src,
          COLONY_BUILD_INSTALL_DIR: d.installDir,
        },
      });
    } catch (err) {
      await git.resetTo(job.from).catch(() => {});
      await this.#finish(
        'failed',
        `Colony ${short(job.target)} didn't build; nothing was changed. ${detail(err)}`,
      );
      return;
    }
    // The updater and the Docker agent's image follow; Colony runs without them.
    let updaterBuilt = true;
    for (const [what, opts] of [
      [
        'updater',
        {
          context: src,
          dockerfile: 'deploy/Dockerfile',
          target: 'updater',
          tag: `${images.updater}:local`,
          args: {},
        },
      ],
      [
        'agent',
        { context: src, dockerfile: 'agent/Dockerfile', tag: `${images.agent}:local`, args: {} },
      ],
    ] as const) {
      try {
        await d.docker.build({ ...opts });
      } catch (err) {
        if (what === 'updater') updaterBuilt = false;
        d.log(`could not build the ${what} image`, { err: detail(err) });
      }
    }

    try {
      await this.#step('switching', `Switching to ${short(job.target)}.`);
      await d.docker.compose(['up', '-d', '--no-deps', '--force-recreate', COLONY]);
      await this.#step('starting', `Waiting for Colony ${short(job.target)} to start.`);
      const problem = await this.#waitFor({ sha: job.target }, short(job.target));
      if (!problem) {
        await this.#finish('done', null);
        await this.#prune(replaced);
        if (updaterBuilt) await this.#refreshSelf(job.target, `${images.updater}:local`);
        return;
      }
      job.logs = await d.docker.logsTail(COLONY, 40);
      await this.#rollBackSource(job, git, images.colony, problem, replaced);
    } catch (err) {
      job.logs ??= await d.docker.logsTail(COLONY, 40).catch(() => null);
      await this.#rollBackSource(
        job,
        git,
        images.colony,
        `The update stopped with an error: ${detail(err)}`,
        replaced,
      );
    }
  }

  async #rollBackSource(
    job: Job,
    git: Git,
    image: string,
    reason: string,
    replaced: string[],
  ): Promise<void> {
    const d = this.#d;
    try {
      await this.#step('rolling-back', `${reason} Going back to ${short(job.from)}.`);
      await this.#requestRestore(job.backup, `Update to ${short(job.target)} failed: ${reason}`);
      // The image that didn't start loses its name here; it isn't kept around.
      const built = await d.docker.imageId(`${image}:local`).catch(() => null);
      await d.docker.tag(job.previousImage!, `${image}:local`);
      await git
        .resetTo(job.from)
        .catch((err: unknown) => d.log('could not move the clone back', { err: detail(err) }));
      await d.docker.compose(['up', '-d', '--no-deps', '--force-recreate', COLONY]);
      const problem = await this.#waitFor({ sha: job.from }, short(job.from));
      if (!problem) {
        await this.#finish('rolled-back', reason);
        await this.#prune([...(built && built !== job.previousImage ? [built] : []), ...replaced]);
        return;
      }
      await this.#finish(
        'failed',
        `${reason} Going back to ${short(job.from)} didn't work either: ${problem} ` +
          `The backup made before the update is ${job.backup}; see docs/INSTALL.md.`,
      );
    } catch (err) {
      await this.#finish(
        'failed',
        `${reason} Going back to ${short(job.from)} failed: ${detail(err)} ` +
          `The backup made before the update is ${job.backup}; see docs/INSTALL.md.`,
      );
    }
  }

  /**
   * Null once `colony` is healthy on that version (or commit, for builds from a clone), else
   * why not (timeout, crash loop). `version` in the messages is how people know it.
   */
  async #waitFor(
    want: { version?: string; sha?: string },
    version: string,
  ): Promise<string | null> {
    const d = this.#d;
    const deadline = d.now().getTime() + d.healthTimeoutMs;
    for (;;) {
      const c = await d.docker.inspect(COLONY);
      const is = want.sha ? c?.sha === want.sha : c?.version === want.version;
      if (c?.running && is && c.health === 'healthy') return null;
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
   * The names the version before this update has here: its tag in `.env`, its version, and
   * the aliases the installer pulled it by (`1`, `1.4`) while they still point at it.
   */
  async #previousImages(job: Job): Promise<string[]> {
    const d = this.#d;
    const images = await this.#images();
    const [major, minor] = job.from.split('.');
    const names: string[] = [];
    for (const repo of [images.colony, images.updater]) {
      const id = (name: string) => d.docker.imageId(name).catch(() => null);
      const old = await id(`${repo}:${job.from}`);
      for (const alias of [major!, `${major}.${minor}`]) {
        if (old && alias !== job.target && (await id(`${repo}:${alias}`)) === old) {
          names.push(`${repo}:${alias}`);
        }
      }
    }
    return [...names, ...(await this.#releaseImages([job.previousTag, job.from], job.target))];
  }

  /** Colony's and the updater's images at these tags, except the ones still in use. */
  async #releaseImages(tags: string[], ...keep: string[]): Promise<string[]> {
    const images = await this.#images();
    const old = [...new Set(tags)].filter((t) => !keep.includes(t));
    return [images.colony, images.updater].flatMap((repo) => old.map((t) => `${repo}:${t}`));
  }

  /**
   * Removes the images an update left behind, so they don't pile up: only Colony's own, by
   * the names this install uses or by the id they had (and then only when no name points at
   * them any more), never forced. What Docker won't remove yet (the updater's previous image
   * while it still runs on it) stays on the job and is tried again when the updater starts.
   */
  async #prune(add: string[] = []): Promise<void> {
    const job = this.#job;
    if (!job || (job.state !== 'done' && job.state !== 'rolled-back')) return;
    const todo = [...new Set([...(job.superseded ?? []), ...add])];
    if (todo.length === 0) return;
    const left: string[] = [];
    for (const image of todo) {
      const gone = await this.#d.docker.removeImage(image).catch((err: unknown) => {
        this.#d.log('could not remove an old image', { image, err: detail(err) });
        return true; // not something to try again
      });
      if (gone) this.#d.log('removed an old image', { image });
      else left.push(image);
    }
    job.superseded = left;
    await this.#save().catch(() => {});
  }

  /**
   * The updater's own image moves to the new version too. It can't recreate its own
   * container (that stops it half-way), so a one-off container from the new image does.
   */
  async #refreshSelf(target: string, image?: string) {
    const d = this.#d;
    try {
      const self = await d.docker.inspect(SELF);
      const mount = self?.mounts.find((m) => m.destination === d.installDir);
      if (!self || !mount) throw new Error('the updater container or its install mount is missing');
      const repo = self.image.replace(/:[^/:]+$/, '');
      await d.docker.startRefresh({
        image: image ?? `${repo}:${target}`,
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
        ? `Updated to ${short(job.target)}.`
        : state === 'rolled-back'
          ? `Rolled back to ${short(job.from)}.`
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

/** A commit as people see it (abc1234); versions stay as they are. */
export const short = (v: string | null | undefined) =>
  v && SHA.test(v) ? v.slice(0, 7) : (v ?? '');
