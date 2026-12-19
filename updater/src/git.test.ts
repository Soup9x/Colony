import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { githubRepoOf, realGit } from './git.js';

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

  it('reads owner/name from GitHub remotes only', () => {
    expect(githubRepoOf('https://github.com/Soup9x/Colony.git')).toBe('Soup9x/Colony');
    expect(githubRepoOf('https://user:tok@github.com/Soup9x/Colony')).toBe('Soup9x/Colony');
    expect(githubRepoOf('git@github.com:Soup9x/Colony.git')).toBe('Soup9x/Colony');
    expect(githubRepoOf('https://gitlab.com/Soup9x/Colony.git')).toBe('');
    expect(githubRepoOf('/srv/git/colony.git')).toBe('');
  });
});
