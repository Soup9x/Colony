import { describe, expect, it } from 'vitest';
import { readBuildInfo, upgradeCommand } from './buildInfo.js';
import { GitHubClient, GitHubError, mergedPullRequests, type FetchFn } from './github.js';

const SHA = 'a'.repeat(40);
const TIP = 'c'.repeat(40);

describe('build info', () => {
  it('reads what install.sh --build recorded, and the upgrade command with the real folders', () => {
    const b = readBuildInfo(
      {
        COLONY_LOCAL_BUILD: '1',
        COLONY_BUILD_SHA: SHA,
        COLONY_BUILD_BRANCH: 'main',
        COLONY_BUILD_COMMIT_DATE: '2026-12-18T17:00:00+00:00',
        COLONY_BUILD_TIME: '2026-12-18T17:05:00Z',
        COLONY_BUILD_REPO: 'Soup9x/Colony',
        COLONY_BUILD_DIRTY: '0',
        COLONY_BUILD_SOURCE_DIR: '/home/me/colony-deploy',
        COLONY_BUILD_INSTALL_DIR: '/opt/colony',
      },
      '0.0.0-dev',
    );
    expect(b).toMatchObject({
      installType: 'local',
      sha: SHA,
      branch: 'main',
      repo: 'Soup9x/Colony',
      dirty: false,
    });
    expect(upgradeCommand(b)).toBe(
      'cd /home/me/colony-deploy && git pull && ./deploy/install.sh --build --dir /opt/colony',
    );
    // A folder with a space is quoted for the shell.
    expect(upgradeCommand({ ...b, sourceDir: "/home/me/my colony's" })).toContain(
      `cd '/home/me/my colony'\\''s' && git pull`,
    );
  });

  it('leaves out anything malformed, and tells release, local and dev runs apart', () => {
    const b = readBuildInfo(
      {
        COLONY_BUILD_SHA: 'not-a-sha',
        COLONY_BUILD_BRANCH: '--upload-pack=x',
        COLONY_BUILD_REPO: 'https://example.com/x',
        COLONY_BUILD_SOURCE_DIR: 'relative/path',
        COLONY_BUILD_TIME: 'yesterday',
      },
      '1.4.0',
    );
    expect(b).toMatchObject({
      installType: 'release',
      sha: null,
      branch: null,
      repo: 'Soup9x/Colony',
      sourceDir: null,
      buildTime: null,
    });
    expect(upgradeCommand(b, '1.3.0')).toBe(
      "cd /opt/colony && sed -i 's/^COLONY_VERSION=.*/COLONY_VERSION=1.3.0/' .env && docker compose pull && docker compose up -d",
    );
    expect(upgradeCommand(b, 'v1; rm -rf /')).toContain('COLONY_VERSION=<new version>');
    expect(readBuildInfo({}, '0.0.0-dev').installType).toBe('dev');
    expect(readBuildInfo({ COLONY_BUILD_BRANCH: 'HEAD' }, '0.0.0-dev').branch).toBeNull();
  });
});

/** A stand-in GitHub: routes by path, records what it was asked and with which token. */
function fakeGitHub(routes: Record<string, (auth: string | null) => Response>) {
  const asked: { path: string; auth: string | null }[] = [];
  const fetch: FetchFn = async (url, init) => {
    const path = new URL(url).pathname;
    const auth = (init.headers as Record<string, string>).authorization ?? null;
    asked.push({ path, auth });
    const route = Object.entries(routes).find(([p]) => path === p)?.[1];
    return route ? route(auth) : Response.json({ message: 'Not Found' }, { status: 404 });
  };
  return { fetch, asked };
}

const commit = (sha: string, message: string) => ({
  sha,
  commit: { message, author: { name: 'Dev', date: '2026-12-18T12:00:00Z' } },
});

describe('GitHub client', () => {
  it('counts the commits this build is behind, newest first', async () => {
    const gh = fakeGitHub({
      [`/repos/Soup9x/Colony/compare/${SHA}...main`]: () =>
        Response.json({
          status: 'ahead',
          ahead_by: 3,
          behind_by: 0,
          base_commit: commit(SHA, 'old'),
          merge_base_commit: commit(SHA, 'old'),
          commits: [
            commit('b'.repeat(40), 'web: a fix'),
            commit('d'.repeat(40), 'Merge pull request #10 from Soup9x/fix\n\nDashboard fixes'),
            commit(TIP, 'Add a thing (#11)'),
          ],
        }),
    });
    const c = await new GitHubClient({
      apiUrl: 'https://api.test',
      token: null,
      fetch: gh.fetch,
    }).compare('Soup9x/Colony', SHA, 'main');
    expect(c).toMatchObject({ status: 'behind', behindBy: 3, aheadBy: 0 });
    expect(c.latest.sha).toBe(TIP);
    expect(c.commits.map((x) => x.sha[0])).toEqual(['c', 'd', 'b']);
    expect(mergedPullRequests(c.commits)).toEqual([
      { number: 11, title: 'Add a thing' },
      { number: 10, title: 'Dashboard fixes' },
    ]);
    expect(gh.asked[0]!.auth).toBeNull();
  });

  const fails = async (routes: Parameters<typeof fakeGitHub>[0], token: string | null) => {
    const gh = fakeGitHub(routes);
    const err = await new GitHubClient({ apiUrl: 'https://api.test', token, fetch: gh.fetch })
      .compare('Soup9x/Colony', SHA, 'main')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GitHubError);
    return (err as GitHubError).error;
  };

  it('says why a check failed: private repo, bad token, no access, rate limit, offline', async () => {
    // Private repository and no token: GitHub answers 404 for everything.
    expect((await fails({}, null)).code).toBe('repo_not_found');
    // A token GitHub doesn't accept.
    expect(
      (
        await fails(
          {
            [`/repos/Soup9x/Colony/compare/${SHA}...main`]: () =>
              Response.json({ message: 'Bad credentials' }, { status: 401 }),
          },
          'github_pat_wrong',
        )
      ).code,
    ).toBe('token_invalid');
    // A valid token without access to this repository.
    expect((await fails({}, 'github_pat_other_repo')).code).toBe('token_no_access');
    // Rate limited: when it can try again.
    const limited = await fails(
      {
        [`/repos/Soup9x/Colony/compare/${SHA}...main`]: () =>
          Response.json(
            { message: 'API rate limit exceeded' },
            {
              status: 403,
              headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1797620000' },
            },
          ),
      },
      null,
    );
    expect(limited).toMatchObject({
      code: 'rate_limited',
      retryAt: new Date(1797620000 * 1000).toISOString(),
    });
    // No network.
    const offline = await new GitHubClient({
      apiUrl: 'https://api.test',
      token: null,
      fetch: () => Promise.reject(new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } })),
    })
      .compare('Soup9x/Colony', SHA, 'main')
      .catch((e: unknown) => (e as GitHubError).error);
    expect(offline).toEqual({ code: 'offline', detail: 'ENOTFOUND' });
  });

  it("tells a commit GitHub doesn't have from a missing branch", async () => {
    const repo = { '/repos/Soup9x/Colony': () => Response.json({ full_name: 'Soup9x/Colony' }) };
    expect(
      await fails(
        { ...repo, '/repos/Soup9x/Colony/branches/main': () => Response.json({ name: 'main' }) },
        null,
      ),
    ).toEqual({ code: 'commit_unknown', detail: SHA.slice(0, 12) });
    expect(await fails(repo, null)).toEqual({ code: 'branch_unknown', detail: 'main' });
  });

  it('reads the latest release, or says there is none yet', async () => {
    const gh = fakeGitHub({
      '/repos/Soup9x/Colony/releases/latest': () =>
        Response.json({
          tag_name: 'v1.5.0',
          name: 'Colony 1.5.0',
          body: '## New\n- Updates in the GUI',
          html_url: 'https://github.com/Soup9x/Colony/releases/tag/v1.5.0',
          published_at: '2026-12-20T10:00:00Z',
        }),
    });
    const client = new GitHubClient({ apiUrl: 'https://api.test', token: null, fetch: gh.fetch });
    expect(await client.latestRelease('Soup9x/Colony')).toMatchObject({
      tag: 'v1.5.0',
      notes: '## New\n- Updates in the GUI',
    });
    const none = fakeGitHub({ '/repos/Soup9x/Colony': () => Response.json({}) });
    const err = await new GitHubClient({
      apiUrl: 'https://api.test',
      token: null,
      fetch: none.fetch,
    })
      .latestRelease('Soup9x/Colony')
      .catch((e: unknown) => (e as GitHubError).error);
    expect(err).toEqual({ code: 'no_releases' });
  });
});
