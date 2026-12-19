import { and, eq } from 'drizzle-orm';
import semver from 'semver';
import { recordActivity } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import { secrets, settings as settingsTable } from '../db/schema/index.js';
import type { SecretBox } from '../secrets/secretBox.js';
import type { SettingsStore } from '../settings/settings.js';
import { commitUrl, upgradeCommand, type BuildInfo } from './buildInfo.js';
import {
  GitHubClient,
  GitHubError,
  mergedPullRequests,
  type CheckError,
  type FetchFn,
  type Release,
} from './github.js';

/** How often the scheduler looks; a check only runs when the last one is older than the interval. */
export const UPDATE_TICK = '15m';
/** Commits listed under "What's new" (GitHub returns up to 250). */
const MAX_COMMITS = 100;
const TOKEN_OWNER = 'core:updates';
const TOKEN_NAME = 'githubToken';
/** The cached result lives in core.settings under a key the settings API never exposes. */
const CACHE_KEY = '_updateCheck';

export type CheckTrigger = 'schedule' | 'manual' | 'token' | 'start';

export interface CommitLine {
  sha: string;
  title: string;
  author: string | null;
  date: string | null;
  url: string;
}

/** What a successful check found. */
export interface CheckResult {
  checkedAt: string;
  /** The build it was checked for: a result for another build (before an upgrade) is dropped. */
  forBuild: string;
  updateAvailable: boolean;
  kind: 'commits' | 'release';
  /** commits: compared with this branch. */
  branch?: string;
  status?: string;
  behindBy?: number;
  aheadBy?: number;
  latest?: CommitLine;
  /** Newest first. */
  commits?: CommitLine[];
  pullRequests?: { number: number; title: string; url: string }[];
  /** release */
  latestVersion?: string;
  release?: Release;
}

/** The cached state: the last attempt (and why it failed) plus the last result that worked. */
export interface UpdateState {
  attemptAt: string | null;
  trigger: CheckTrigger | null;
  error: CheckError | null;
  result: CheckResult | null;
}

/** What Admin → Updates shows. */
export interface UpdateView extends UpdateState {
  build: BuildInfo & { commitUrl: string | null };
  command: string;
  intervalHours: number;
  /** Where the GitHub token comes from: saved in Colony, the COLONY_GITHUB_TOKEN env, or none. */
  token: 'saved' | 'env' | null;
  checking: boolean;
  updateAvailable: boolean;
}

const firstLine = (m: string) => m.split('\n', 1)[0]!.slice(0, 300);
const buildKey = (b: BuildInfo) => `${b.version}@${b.sha ?? ''}`;

/**
 * Update checks (Admin → Updates). Compares this build with GitHub: a local build's commit with
 * the tip of its branch, a release's version with the latest GitHub Release. Read-only: it
 * never changes the install; the admin runs the upgrade command, or later the updater sidecar
 * does (docs/PLAN.md, Phase 6).
 */
export class UpdateService {
  #running: Promise<UpdateState> | null = null;

  constructor(
    private readonly deps: {
      db: Db;
      settings: SettingsStore;
      secretBox: SecretBox;
      build: BuildInfo;
      apiUrl: string;
      /** COLONY_GITHUB_TOKEN, used when no token is saved in Colony. */
      envToken: string | undefined;
      log: { warn: (o: object, m: string) => void };
      fetch?: FetchFn;
      now?: () => number;
    },
  ) {}

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  get build(): BuildInfo {
    return this.deps.build;
  }

  // ---- token ---------------------------------------------------------------------------

  private aad() {
    return `${TOKEN_OWNER}:${TOKEN_NAME}`;
  }

  private async savedToken(): Promise<string | null> {
    const [row] = await this.deps.db
      .select({ value: secrets.value })
      .from(secrets)
      .where(eqOwner(TOKEN_OWNER, TOKEN_NAME));
    return row ? this.deps.secretBox.open(row.value, this.aad()) : null;
  }

  /** The GitHub token, for the updater's `git fetch` of a private repository (never logged). */
  async githubToken(): Promise<string | null> {
    return (await this.token()).value;
  }

  private async token(): Promise<{ value: string | null; source: UpdateView['token'] }> {
    const saved = await this.savedToken();
    if (saved) return { value: saved, source: 'saved' };
    if (this.deps.envToken) return { value: this.deps.envToken, source: 'env' };
    return { value: null, source: null };
  }

  /** Stores the token encrypted (never returned), then checks with it. */
  async setToken(token: string, userId: string): Promise<UpdateState> {
    const value = this.deps.secretBox.seal(token, this.aad());
    await this.deps.db
      .insert(secrets)
      .values({ owner: TOKEN_OWNER, name: TOKEN_NAME, value })
      .onConflictDoUpdate({
        target: [secrets.owner, secrets.name],
        set: { value, updatedAt: new Date(this.now()) },
      });
    await recordActivity(this.deps.db, {
      actorType: 'user',
      actorId: userId,
      action: 'update.token.set',
      subject: 'core:updates',
      result: 'ok',
    });
    return this.check('token', userId);
  }

  async clearToken(userId: string): Promise<void> {
    await this.deps.db.delete(secrets).where(eqOwner(TOKEN_OWNER, TOKEN_NAME));
    await recordActivity(this.deps.db, {
      actorType: 'user',
      actorId: userId,
      action: 'update.token.remove',
      subject: 'core:updates',
      result: 'ok',
    });
  }

  // ---- cache ---------------------------------------------------------------------------

  async state(): Promise<UpdateState> {
    const [row] = await this.deps.db
      .select({ value: settingsTable.value })
      .from(settingsTable)
      .where(eq(settingsTable.key, CACHE_KEY));
    const s = (row?.value ?? null) as UpdateState | null;
    const empty: UpdateState = { attemptAt: null, trigger: null, error: null, result: null };
    if (!s) return empty;
    // After an upgrade the old answer is about another build.
    return s.result && s.result.forBuild !== buildKey(this.deps.build) ? { ...s, result: null } : s;
  }

  private async save(s: UpdateState) {
    await this.deps.db
      .insert(settingsTable)
      .values({ key: CACHE_KEY, value: s })
      .onConflictDoUpdate({
        target: settingsTable.key,
        set: { value: s, updatedAt: new Date(this.now()) },
      });
  }

  async view(): Promise<UpdateView> {
    const [state, settings, token] = await Promise.all([
      this.state(),
      this.deps.settings.get(),
      this.token(),
    ]);
    return {
      ...state,
      build: { ...this.deps.build, commitUrl: commitUrl(this.deps.build) },
      command: upgradeCommand(this.deps.build, state.result?.latestVersion),
      intervalHours: settings.updateCheckHours,
      token: token.source,
      checking: this.#running !== null,
      updateAvailable: state.result?.updateAvailable ?? false,
    };
  }

  // ---- checking ------------------------------------------------------------------------

  /** Runs a check now (one at a time: a second caller gets the running one). */
  check(trigger: CheckTrigger, userId?: string): Promise<UpdateState> {
    this.#running ??= this.run(trigger, userId).finally(() => (this.#running = null));
    return this.#running;
  }

  /** Scheduler tick: checks when the last attempt is older than the interval. */
  async tick(trigger: CheckTrigger = 'schedule'): Promise<void> {
    const hours = (await this.deps.settings.get()).updateCheckHours;
    if (hours <= 0) return;
    const s = await this.state();
    const now = this.now();
    if (s.error?.retryAt && Date.parse(s.error.retryAt) > now) return;
    if (s.attemptAt && now - Date.parse(s.attemptAt) < hours * 3_600_000) return;
    await this.check(trigger);
  }

  private async run(trigger: CheckTrigger, userId?: string): Promise<UpdateState> {
    const before = await this.state();
    const at = new Date(this.now()).toISOString();
    let result: CheckResult | null = null;
    let error: CheckError | null = null;
    try {
      result = await this.compare(at);
    } catch (err) {
      if (!(err instanceof GitHubError)) {
        this.deps.log.warn({ err }, 'update check failed');
        error = { code: 'github_error', detail: (err as Error).message.slice(0, 300) };
      } else {
        error = err.error;
      }
    }
    const state: UpdateState = {
      attemptAt: at,
      trigger,
      error,
      // A failed check keeps the last answer that worked (shown with its own time).
      result: result ?? before.result,
    };
    await this.save(state);
    await recordActivity(this.deps.db, {
      actorType: userId ? 'user' : 'system',
      actorId: userId ?? null,
      action: 'update.check',
      subject: 'core:updates',
      result: error ? 'error' : 'ok',
      details: error
        ? { trigger, error: error.code, ...(error.detail ? { detail: error.detail } : {}) }
        : {
            trigger,
            updateAvailable: result!.updateAvailable,
            ...(result!.kind === 'commits'
              ? { behindBy: result!.behindBy, latest: result!.latest?.sha.slice(0, 12) }
              : { latest: result!.latestVersion }),
          },
    });
    return state;
  }

  private async compare(at: string): Promise<CheckResult> {
    const b = this.deps.build;
    const { value: token } = await this.token();
    const gh = new GitHubClient({
      apiUrl: this.deps.apiUrl,
      token,
      ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}),
    });
    const site = `https://github.com/${b.repo}`;
    const base = { checkedAt: at, forBuild: buildKey(b) };

    if (b.installType === 'release') {
      const release = await gh.latestRelease(b.repo);
      const latestVersion = semver.clean(release.tag) ?? release.tag;
      const newer = semver.valid(latestVersion) ? semver.gt(latestVersion, b.version) : false;
      return { ...base, kind: 'release', updateAvailable: newer, latestVersion, release };
    }

    if (!b.sha) {
      throw new GitHubError({ code: 'no_build_info' });
    }
    const branch = b.branch ?? 'main';
    const c = await gh.compare(b.repo, b.sha, branch);
    const line = (x: {
      sha: string;
      message: string;
      author: string | null;
      date: string | null;
    }) => ({
      sha: x.sha,
      title: firstLine(x.message),
      author: x.author,
      date: x.date,
      url: `${site}/commit/${x.sha}`,
    });
    const behind = c.commits.slice(0, c.behindBy);
    return {
      ...base,
      kind: 'commits',
      branch,
      status: c.status,
      behindBy: c.behindBy,
      aheadBy: c.aheadBy,
      updateAvailable: c.behindBy > 0,
      latest: line(c.latest),
      commits: behind.slice(0, MAX_COMMITS).map(line),
      pullRequests: mergedPullRequests(behind).map((p) => ({
        ...p,
        url: `${site}/pull/${p.number}`,
      })),
    };
  }
}

function eqOwner(owner: string, name: string) {
  return and(eq(secrets.owner, owner), eq(secrets.name, name));
}
