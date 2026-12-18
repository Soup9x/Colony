import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, TestClient } from '../../test/app.js';
import { TEST_DB_URL } from '../../test/db.js';

const SHA = 'a'.repeat(40);
const GOOD = 'github_pat_good_0123456789abcdef';
const WRONG = 'github_pat_wrong_0123456789abcdef';

const commit = (sha: string, message: string) => ({
  sha,
  commit: { message, author: { name: 'Dev', date: '2026-12-18T12:00:00Z' } },
});

/**
 * A stand-in for api.github.com with a private repository: without a token everything is 404,
 * a wrong token gets 401, the good one sees main two commits ahead of this build.
 */
function fakeGitHub() {
  const seen: string[] = [];
  const server = createServer((req, res) => {
    const auth = req.headers.authorization ?? '';
    seen.push(`${req.url} ${auth ? 'token' : 'anonymous'}`);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (auth === `Bearer ${WRONG}`) return send(401, { message: 'Bad credentials' });
    if (auth !== `Bearer ${GOOD}`) return send(404, { message: 'Not Found' });
    if (req.url === `/repos/Soup9x/Colony/compare/${SHA}...main`) {
      return send(200, {
        status: 'ahead',
        ahead_by: 2,
        behind_by: 0,
        base_commit: commit(SHA, 'Where this build is'),
        merge_base_commit: commit(SHA, 'Where this build is'),
        commits: [
          commit('b'.repeat(40), 'web: update badge'),
          commit(
            'c'.repeat(40),
            'Merge pull request #12 from Soup9x/gui-update-check\n\nCheck for updates from the GUI',
          ),
        ],
      });
    }
    return send(404, { message: 'Not Found' });
  });
  return { server, seen };
}

describe.runIf(TEST_DB_URL)('update checks (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let gh: ReturnType<typeof fakeGitHub>;

  beforeAll(async () => {
    gh = fakeGitHub();
    await new Promise<void>((r) => gh.server.listen(0, '127.0.0.1', r));
    const port = (gh.server.address() as AddressInfo).port;
    t = await createTestApp({
      COLONY_GITHUB_API_URL: `http://127.0.0.1:${port}`,
      // What install.sh --build bakes into the image.
      COLONY_LOCAL_BUILD: '1',
      COLONY_BUILD_SHA: SHA,
      COLONY_BUILD_BRANCH: 'main',
      COLONY_BUILD_COMMIT_DATE: '2026-12-18T10:00:00Z',
      COLONY_BUILD_TIME: '2026-12-18T10:05:00Z',
      COLONY_BUILD_REPO: 'Soup9x/Colony',
      COLONY_BUILD_SOURCE_DIR: '/home/me/colony-deploy',
      COLONY_BUILD_INSTALL_DIR: '/opt/colony',
    });
    admin = new TestClient(t.app);
    await admin.post('/api/v1/setup/verify-code', { code: t.setupCode });
    await admin.post('/api/v1/setup/admin', {
      code: t.setupCode,
      username: 'admin',
      password: 'correct horse battery staple 9',
    });
  });
  afterAll(async () => {
    await t?.close();
    await new Promise((r) => gh?.server.close(r));
  });

  it('serves the embedded build info at /api/v1/version, without host folders', async () => {
    const r = await admin.get('/api/v1/version');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      version: '0.0.0-dev',
      installType: 'local',
      sha: SHA,
      shortSha: 'aaaaaaa',
      branch: 'main',
      commitDate: '2026-12-18T10:00:00Z',
      buildTime: '2026-12-18T10:05:00Z',
      repo: 'Soup9x/Colony',
      dirty: false,
      commitUrl: `https://github.com/Soup9x/Colony/commit/${SHA}`,
    });
    expect((await new TestClient(t.app).get('/api/v1/version')).status).toBe(401);
  });

  it('shows the upgrade command for this install before any check', async () => {
    const r = await admin.get('/api/v1/updates');
    expect(r.body).toMatchObject({
      command:
        'cd /home/me/colony-deploy && git pull && ./deploy/install.sh --build --dir /opt/colony',
      intervalHours: 6,
      token: null,
      result: null,
      error: null,
      updateAvailable: false,
    });
  });

  it('says a private repository needs a token, then that a wrong token was refused', async () => {
    const none = await admin.post('/api/v1/updates/check', {});
    expect(none.body.error).toMatchObject({ code: 'repo_not_found' });
    expect(none.body.attemptAt).toEqual(expect.any(String));

    const wrong = await admin.req('PUT', '/api/v1/updates/token', { token: WRONG });
    expect(wrong.status).toBe(200);
    expect(wrong.body).toMatchObject({ token: 'saved', error: { code: 'token_invalid' } });
    // The token is never sent back.
    expect(JSON.stringify(wrong.body)).not.toContain(WRONG);
    expect(JSON.stringify((await admin.get('/api/v1/updates')).body)).not.toContain('github_pat');

    expect((await admin.req('PUT', '/api/v1/updates/token', { token: 'not a token' })).status).toBe(
      400,
    );
  });

  it('with a token that works: N commits behind, with the merged PRs and messages', async () => {
    const r = await admin.req('PUT', '/api/v1/updates/token', { token: GOOD });
    expect(r.body).toMatchObject({
      error: null,
      updateAvailable: true,
      result: {
        kind: 'commits',
        branch: 'main',
        status: 'behind',
        behindBy: 2,
        aheadBy: 0,
        latest: {
          sha: 'c'.repeat(40),
          title: 'Merge pull request #12 from Soup9x/gui-update-check',
        },
        pullRequests: [
          {
            number: 12,
            title: 'Check for updates from the GUI',
            url: 'https://github.com/Soup9x/Colony/pull/12',
          },
        ],
      },
    });
    expect(r.body.result.commits.map((c: { title: string }) => c.title)).toEqual([
      'Merge pull request #12 from Soup9x/gui-update-check',
      'web: update badge',
    ]);
    expect(gh.seen.at(-1)).toBe(`/repos/Soup9x/Colony/compare/${SHA}...main token`);
  });

  it('keeps the last answer when a later check fails, and logs every check', async () => {
    await admin.req('DELETE', '/api/v1/updates/token', {});
    const r = await admin.post('/api/v1/updates/check', {});
    expect(r.body).toMatchObject({
      token: null,
      error: { code: 'repo_not_found' },
      result: { behindBy: 2 },
      updateAvailable: true,
    });
    const log = await admin.get('/api/v1/activity?action=update.check');
    expect(log.body.items.map((i: { result: string }) => i.result)).toEqual([
      'error',
      'ok',
      'error',
      'error',
    ]);
    expect(log.body.items[1].details).toMatchObject({
      trigger: 'token',
      updateAvailable: true,
      behindBy: 2,
    });
  });

  it('checks on its interval only', async () => {
    const before = gh.seen.length;
    await t.deps.hub.updates.tick(); // checked moments ago
    expect(gh.seen.length).toBe(before);
    const r = await admin.patch('/api/v1/updates/settings', { updateCheckHours: 0 });
    expect(r.body.intervalHours).toBe(0);
  });

  it('is for admins only, apart from the version', () => {
    const routes = t.app.colonyRoutes.filter(
      (r) => r.url.startsWith('/api/v1/updates') || r.url === '/api/v1/version',
    );
    expect(routes.length).toBeGreaterThan(4);
    for (const r of routes) {
      expect(r.access, `${r.method} ${r.url}`).toBe(r.url === '/api/v1/version' ? 'user' : 'admin');
    }
  });
});
