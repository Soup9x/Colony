import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { CommandError, tail } from './docker.js';

const exec = promisify(execFile);

/**
 * The clone a "built from a clone" install was built from (`install.sh --build`), as the
 * updater uses it: always `origin` and `main`, always fast-forward only. Like docker.ts,
 * nothing here takes a command line from outside; commit ids are checked before use.
 */
export interface Git {
  /** The checked-out commit. */
  head(): Promise<string>;
  /** The checked-out branch, or null when detached. */
  branch(): Promise<string | null>;
  /** Uncommitted changes to tracked files (untracked files don't count). */
  dirty(): Promise<boolean>;
  /** `git fetch origin main`; the token (GitHub's) only goes to github.com. */
  fetchMain(token: string | null): Promise<void>;
  /** The commit `origin/main` points at after the fetch. */
  originMain(): Promise<string>;
  /** Whether `a` is `b` or an ancestor of it. */
  isAncestor(a: string, b: string): Promise<boolean>;
  /** Move the branch to `sha`, fast-forward only. */
  fastForward(sha: string): Promise<void>;
  /** Put the branch back on `sha` (a rollback), keeping anything untracked. */
  resetTo(sha: string): Promise<void>;
  /** The commit's date (ISO), for the build info. */
  commitDate(sha: string): Promise<string>;
  /**
   * How many commits up to `sha` changed the agent: the number of its agent build. It only
   * grows along main, and only when the agent changed.
   */
  agentBuildNumber(sha: string): Promise<number>;
  /** `owner/name` when origin is a GitHub repository, else ''. */
  githubRepo(): Promise<string>;
  /** Whether a fetch from origin would go over SSH (which the updater has no keys for). */
  sshOrigin(): Promise<boolean>;
}

/** What an agent build is made from (the same paths install.sh counts). */
export const AGENT_PATHS = ['agent', 'deploy/build-agents.sh'];

export const SHA = /^[0-9a-f]{40}$/;

const checkSha = (sha: string) => {
  if (!SHA.test(sha)) throw new Error(`not a commit id: ${sha}`);
  return sha;
};

/** `owner/name` of a GitHub remote URL; nothing else (a URL may carry credentials). */
export function githubRepoOf(url: string): string {
  const m =
    /^(?:https:\/\/(?:[^/@]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
      url.trim(),
    );
  return m?.[1] ?? '';
}

/** Whether git would reach this remote over SSH: `ssh://…`, or scp-like `[user@]host:path`. */
export function isSshUrl(url: string): boolean {
  const u = url.trim();
  if (/^(?:git\+)?ssh:\/\//i.test(u)) return true;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) return false; // https://, file://, git://
  // As git reads it: a colon before any slash means host:path.
  return /^[^/:]+:/.test(u);
}

/**
 * Git on the clone at `dir` (mounted at the same path as on the host). Commands run as the
 * clone's owner, so the files git writes stay theirs (the updater itself is root), with a
 * bare environment: no prompts, no helpers or configuration from the updater's own home.
 */
export function realGit(dir: string): Git {
  const run = async (args: string[], extra: Record<string, string> = {}) => {
    const owner = await stat(dir);
    const config: [string, string][] = [
      ['safe.directory', dir],
      // Whatever helper the host uses (gh, a keychain) isn't here: never ask anything.
      ['credential.helper', ''],
      ...Object.entries(extra),
    ];
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: '/tmp',
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_COUNT: String(config.length),
      ...Object.fromEntries(
        config.flatMap(([k, v], i) => [
          [`GIT_CONFIG_KEY_${i}`, k],
          [`GIT_CONFIG_VALUE_${i}`, v],
        ]),
      ),
    };
    const asOwner =
      process.getuid?.() === 0 && owner.uid !== 0 ? { uid: owner.uid, gid: owner.gid } : {};
    try {
      const r = await exec('git', ['-C', dir, ...args], {
        env,
        ...asOwner,
        maxBuffer: 4 * 1024 * 1024,
        timeout: 5 * 60_000,
      });
      return r.stdout.trim();
    } catch (err) {
      const e = err as { stderr?: string; stdout?: string; code?: number };
      const output = `${e.stdout ?? ''}${e.stderr ?? ''}`.trim();
      throw new CommandError(`git ${args[0]} failed`, tail(output, 10));
    }
  };

  return {
    head: () => run(['rev-parse', 'HEAD']),
    branch: async () => {
      const b = await run(['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '');
      return b || null;
    },
    dirty: async () => (await run(['status', '--porcelain', '--untracked-files=no'])) !== '',
    fetchMain: async (token) => {
      const auth: Record<string, string> = token
        ? {
            'http.https://github.com/.extraheader': `Authorization: Basic ${Buffer.from(
              `x-access-token:${token}`,
            ).toString('base64')}`,
          }
        : {};
      await run(
        ['fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main'],
        auth,
      );
    },
    originMain: () => run(['rev-parse', 'refs/remotes/origin/main']),
    isAncestor: async (a, b) =>
      run(['merge-base', '--is-ancestor', checkSha(a), checkSha(b)]).then(
        () => true,
        () => false,
      ),
    fastForward: async (sha) => {
      await run(['merge', '--ff-only', '--quiet', checkSha(sha)]);
    },
    resetTo: async (sha) => {
      await run(['reset', '--keep', '--quiet', checkSha(sha)]);
    },
    commitDate: (sha) => run(['log', '-1', '--format=%cI', checkSha(sha)]),
    // Like install.sh counts it. --full-history: a commit counts or not by itself, so the
    // number never goes down as main moves on.
    agentBuildNumber: async (sha) => {
      const n = Number(
        await run(['rev-list', '--count', '--full-history', checkSha(sha), '--', ...AGENT_PATHS]),
      );
      if (!Number.isSafeInteger(n) || n < 0) throw new Error('git rev-list gave no count');
      return n;
    },
    // The URL as configured (not after url.*.insteadOf), like install.sh reads it.
    githubRepo: async () =>
      githubRepoOf(await run(['config', '--get', 'remote.origin.url']).catch(() => '')),
    // The address a fetch really uses: after the clone's own url.*.insteadOf rules.
    sshOrigin: async () => isSshUrl(await run(['remote', 'get-url', 'origin']).catch(() => '')),
  };
}
