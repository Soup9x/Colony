import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { githubRepoOf, isSshUrl, realGit } from './git.js';

/** A real origin and a clone of it, to run the updater's git commands against. */
let dir: string;
let origin: string;
let clone: string;
let work: string;
const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.org',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.org',
    },
  })
    .toString()
    .trim();

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'colony-git-'));
  origin = join(dir, 'origin.git');
  clone = join(dir, 'clone');
  work = join(dir, 'work');
  sh(dir, 'init', '--quiet', '--bare', '-b', 'main', origin);
  sh(dir, 'clone', '--quiet', origin, work);
  await writeFile(join(work, 'a.txt'), '1\n');
  sh(work, 'add', '.');
  sh(work, 'commit', '--quiet', '-m', 'one');
  sh(work, 'push', '--quiet', 'origin', 'HEAD:main');
  sh(dir, 'clone', '--quiet', origin, clone);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('the updater’s git', () => {
  it('fetches main, fast-forwards to a commit on it, and goes back', async () => {
    const git = realGit(clone);
    const first = await git.head();
    expect(await git.branch()).toBe('main');
    expect(await git.dirty()).toBe(false);

    await writeFile(join(work, 'a.txt'), '2\n');
    sh(work, 'commit', '--quiet', '-am', 'two');
    sh(work, 'push', '--quiet', 'origin', 'HEAD:main');
    const second = sh(work, 'rev-parse', 'HEAD');

    await git.fetchMain(null);
    expect(await git.originMain()).toBe(second);
    expect(await git.isAncestor(first, second)).toBe(true);
    expect(await git.isAncestor(second, first)).toBe(false);
    await git.fastForward(second);
    expect(await git.head()).toBe(second);
    expect(await git.commitDate(second)).toMatch(/^\d{4}-\d\d-\d\dT/);

    // Untracked files survive going back; tracked changes make it dirty.
    await writeFile(join(clone, 'untracked.txt'), 'mine\n');
    await git.resetTo(first);
    expect(await git.head()).toBe(first);
    expect(await git.dirty()).toBe(false);
    await writeFile(join(clone, 'a.txt'), 'edited\n');
    expect(await git.dirty()).toBe(true);
  });

  it('numbers agent builds by the commits that changed the agent', async () => {
    const repo = join(dir, 'numbered');
    sh(dir, 'init', '--quiet', '-b', 'main', repo);
    const commit = async (file: string, body: string) => {
      await mkdir(join(repo, file, '..'), { recursive: true });
      await writeFile(join(repo, file), body);
      sh(repo, 'add', '.');
      sh(repo, 'commit', '--quiet', '-m', file);
      return sh(repo, 'rev-parse', 'HEAD');
    };
    const git = realGit(repo);
    const a = await commit('agent/main.go', '1');
    const b = await commit('web/app.ts', '1');
    const c = await commit('deploy/build-agents.sh', '1');
    const d = await commit('agent/main.go', '2');
    expect(await git.agentBuildNumber(a)).toBe(1);
    expect(await git.agentBuildNumber(b)).toBe(1);
    expect(await git.agentBuildNumber(c)).toBe(2);
    expect(await git.agentBuildNumber(d)).toBe(3);
    await expect(git.agentBuildNumber('HEAD')).rejects.toThrow(/not a commit id/);
  });

  it('never takes anything but a commit id', async () => {
    const git = realGit(clone);
    await expect(git.fastForward('--upload-pack=touch /tmp/x')).rejects.toThrow(/not a commit id/);
    await expect(git.resetTo('main')).rejects.toThrow(/not a commit id/);
  });

  it('reads the GitHub repository from the remote as configured (not after insteadOf)', async () => {
    sh(clone, 'remote', 'set-url', 'origin', 'https://github.com/Soup9x/Colony.git');
    sh(clone, 'config', 'url.' + origin + '.insteadOf', 'https://github.com/Soup9x/Colony.git');
    const git = realGit(clone);
    expect(await git.githubRepo()).toBe('Soup9x/Colony');
    // ...while fetching goes where insteadOf says (how the CI test stands in for GitHub).
    await git.fetchMain(null);
    expect(await git.originMain()).toBe(sh(work, 'rev-parse', 'HEAD'));
  });

  it('knows when a fetch from origin would go over SSH', async () => {
    const git = realGit(clone);
    // From the test above: https, sent to a local folder by the clone's insteadOf.
    expect(await git.sshOrigin()).toBe(false);
    sh(clone, 'remote', 'set-url', 'origin', 'git@github.com:Soup9x/Colony.git');
    expect(await git.sshOrigin()).toBe(true);
    expect(await git.githubRepo()).toBe('Soup9x/Colony');
    // An https origin that the clone's own configuration sends over SSH counts too.
    sh(clone, 'remote', 'set-url', 'origin', 'https://example.org/colony.git');
    sh(clone, 'config', 'url.ssh://git@example.org/.insteadOf', 'https://example.org/');
    expect(await git.sshOrigin()).toBe(true);
    sh(clone, 'config', '--unset', 'url.ssh://git@example.org/.insteadOf');
    expect(await git.sshOrigin()).toBe(false);
    // A separate address for pushing doesn't matter.
    sh(clone, 'remote', 'set-url', '--push', 'origin', 'git@example.org:colony.git');
    expect(await git.sshOrigin()).toBe(false);
  });

  it('tells SSH addresses from the others', () => {
    expect(isSshUrl('git@github.com:Soup9x/Colony.git')).toBe(true);
    expect(isSshUrl('ssh://git@github.com/Soup9x/Colony.git')).toBe(true);
    expect(isSshUrl('myhost:colony.git')).toBe(true);
    expect(isSshUrl('https://github.com/Soup9x/Colony.git')).toBe(false);
    expect(isSshUrl('https://user:tok@github.com/Soup9x/Colony')).toBe(false);
    expect(isSshUrl('file:///srv/git/colony.git')).toBe(false);
    expect(isSshUrl('/srv/git/colony.git')).toBe(false);
    expect(isSshUrl('./with:colon/colony.git')).toBe(false);
    expect(isSshUrl('')).toBe(false);
  });

  it('reads owner/name from GitHub remotes only', () => {
    expect(githubRepoOf('https://github.com/Soup9x/Colony.git')).toBe('Soup9x/Colony');
    expect(githubRepoOf('https://user:tok@github.com/Soup9x/Colony')).toBe('Soup9x/Colony');
    expect(githubRepoOf('git@github.com:Soup9x/Colony.git')).toBe('Soup9x/Colony');
    expect(githubRepoOf('https://gitlab.com/Soup9x/Colony.git')).toBe('');
    expect(githubRepoOf('/srv/git/colony.git')).toBe('');
  });
});
