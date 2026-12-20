import { readdir } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { settings as settingsTable } from '../db/schema/index.js';
import { createTestApp, TestClient } from '../test/app.js';
import { TEST_DB_URL } from '../test/db.js';
import type { UpdaterJob } from './installer.js';

const TOKEN = 'u'.repeat(48);

/** Stand-ins: GitHub with release v1.1.0, and the updater, which this test steers. */
function fakes() {
  const updater = {
    version: '1.0.0',
    job: null as UpdaterJob | null,
    requests: [] as unknown[],
    /** What the job looks like when the core asks next (the updater ran meanwhile). */
    outcome: 'done' as UpdaterJob['state'],
    down: false,
    /** POST /v1/check: what it was asked, and its answer (`old`: an updater without it). */
    checks: [] as unknown[],
    check: 'ok' as 'ok' | 'old' | { error: string; message: string },
  };
  /** GitHub's compare (builds from a clone): main is ahead of the build by these commits. */
  const github = { compare: null as unknown };
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const read = async (req: IncomingMessage) => {
    let s = '';
    for await (const c of req) s += c;
    return JSON.parse(s) as { target: string; from: string; backup: string; kind?: string };
  };
  const server = createServer((req, res) => {
    void (async () => {
      if (req.url?.startsWith('/repos/Soup9x/Colony/releases/latest')) {
        return send(res, 200, {
          tag_name: 'v1.1.0',
          name: 'Colony 1.1.0',
          body: '## What’s new\n- Update now',
          html_url: 'https://github.com/Soup9x/Colony/releases/tag/v1.1.0',
          published_at: '2026-12-20T10:00:00Z',
        });
      }
      if (req.url?.startsWith('/repos/Soup9x/Colony/compare/') && github.compare) {
        return send(res, 200, github.compare);
      }
      if (!req.url?.startsWith('/updater/')) return send(res, 404, { message: 'Not Found' });
      if (updater.down) {
        req.socket.destroy();
        return;
      }
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        return send(res, 401, { error: 'unauthorized', message: 'Bad or missing token.' });
      }
      if (req.method === 'GET' && req.url === '/updater/v1/status') {
        // Between two looks the updater finished the job the way the test wants.
        if (updater.job && ['pulling', 'fetching'].includes(updater.job.state)) {
          updater.job.state = updater.outcome;
          updater.job.finishedAt = new Date().toISOString();
          updater.job.error =
            updater.outcome === 'done' ? null : 'Colony 1.1.0 keeps stopping (restarted 3 times).';
          updater.job.logs = updater.outcome === 'done' ? null : 'Error: migration failed';
          updater.job.steps.push({
            at: updater.job.finishedAt,
            state: updater.outcome,
            message: 'end',
          });
        }
        return send(res, 200, { version: updater.version, busy: false, job: updater.job });
      }
      if (req.method === 'POST' && req.url === '/updater/v1/check' && updater.check !== 'old') {
        updater.checks.push(await read(req));
        if (updater.check === 'ok') return send(res, 200, { ok: true });
        return send(res, 409, updater.check);
      }
      if (req.method === 'POST' && req.url === '/updater/v1/update') {
        const body = await read(req);
        updater.requests.push(body);
        const { kind: _kind, token: _token, ...fields } = body as typeof body & { token?: string };
        updater.job = {
          id: 'job1',
          ...fields,
          state: body.kind === 'source' ? 'fetching' : 'pulling',
          error: null,
          logs: null,
          steps: [{ at: new Date().toISOString(), state: 'pulling', message: 'Downloading' }],
          startedAt: new Date().toISOString(),
          finishedAt: null,
        };
        return send(res, 202, { job: updater.job });
      }
      return send(res, 404, { error: 'not_found' });
    })();
  });
  return { server, updater, github };
}

describe.runIf(TEST_DB_URL)('Update now (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let f: ReturnType<typeof fakes>;

  beforeAll(async () => {
    f = fakes();
    await new Promise<void>((r) => f.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(f.server.address() as AddressInfo).port}`;
    t = await createTestApp({
      COLONY_GITHUB_API_URL: base,
      // A published image (what the release workflow builds).
      COLONY_BUILD_VERSION: '1.0.0',
      COLONY_BUILD_REPO: 'Soup9x/Colony',
      COLONY_INSTALL_DIR: '/opt/colony',
      COLONY_UPDATER_URL: `${base}/updater`,
      COLONY_UPDATER_TOKEN: TOKEN,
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
    await new Promise((r) => f?.server.close(r));
  });

  const installer = () => t.deps.hub.installer;

  it('is offered only once a check found a newer release', async () => {
    let r = await admin.get('/api/v1/updates');
    expect(r.body.install).toMatchObject({
      available: false,
      reason: 'no_update',
      updaterVersion: '1.0.0',
    });
    r = await admin.post('/api/v1/updates/check', {});
    expect(r.body).toMatchObject({ updateAvailable: true, result: { latestVersion: '1.1.0' } });
    // Pinned versions: the manual command sets the new one in .env first.
    expect(r.body.command).toContain("COLONY_VERSION=1.1.0/' .env && docker compose pull");
    expect(r.body.install).toMatchObject({ available: true, reason: null });
  });

  it('refuses a version the check didn’t find, and odd input', async () => {
    let r = await admin.post('/api/v1/updates/install', { version: '1.2.0' });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('stale_target');
    r = await admin.post('/api/v1/updates/install', { version: '1.1.0 && reboot' });
    expect(r.status).toBe(400);
    expect(f.updater.requests).toEqual([]);
  });

  it('backs up, hands the update to the updater, and records how it ended', async () => {
    const r = await admin.post('/api/v1/updates/install', { version: '1.1.0' });
    expect(r.status).toBe(202);
    expect(r.body.install.job).toMatchObject({ from: '1.0.0', target: '1.1.0' });
    await installer().idle();

    // The updater got the backup the core made just before.
    const backups = await readdir(join(t.deps.config.dataDir, 'backups'));
    const id = backups.find((b) => b.includes('-pre-update-'))!;
    expect(f.updater.requests).toEqual([{ target: '1.1.0', from: '1.0.0', backup: id }]);
    // It was asked first, before there was a backup.
    expect(f.updater.checks).toEqual([{ target: '1.1.0', from: '1.0.0' }]);

    const v = (await admin.get('/api/v1/updates')).body;
    expect(v.install.job).toBeNull();
    expect(v.install.last).toMatchObject({
      from: '1.0.0',
      target: '1.1.0',
      result: 'updated',
      backup: id,
      seen: false,
      release: { name: 'Colony 1.1.0', notes: '## What’s new\n- Update now' },
    });
    const log = (await admin.get('/api/v1/activity?action=update.install')).body.items;
    expect(log[0]).toMatchObject({ result: 'ok', subject: 'colony@1.1.0' });
    expect((await admin.get('/api/v1/activity?action=backup.create')).body.items).toHaveLength(1);

    await admin.post('/api/v1/updates/last/dismiss', {});
    expect((await admin.get('/api/v1/updates')).body.install.last.seen).toBe(true);
  });

  it('after a rollback, the restored core (which only knew it was backing up) records it', async () => {
    // What the restored database holds: the job as it was while backing up.
    f.updater.outcome = 'rolled-back';
    f.updater.job = null;
    await t.deps.db
      .insert(settingsTable)
      .values({
        key: '_updateJob',
        value: {
          id: 'abc',
          from: '1.0.0',
          target: '1.1.0',
          state: 'backing-up',
          startedAt: new Date(Date.now() - 5000).toISOString(),
          actorId: null,
          backup: null,
          release: null,
          steps: [],
        },
      })
      .onConflictDoNothing();
    // Meanwhile the updater had run it (and rolled it back).
    f.updater.job = {
      id: 'job2',
      from: '1.0.0',
      target: '1.1.0',
      backup: '20301231T235959Z-pre-update-abc123',
      state: 'pulling',
      error: null,
      logs: null,
      steps: [],
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    await installer().resume();
    const v = (await admin.get('/api/v1/updates')).body;
    expect(v.install.last).toMatchObject({
      result: 'rolled-back',
      error: 'Colony 1.1.0 keeps stopping (restarted 3 times).',
      logs: 'Error: migration failed',
      backup: '20301231T235959Z-pre-update-abc123',
    });
    const log = (await admin.get('/api/v1/activity?action=update.install')).body.items;
    expect(log[0]).toMatchObject({ result: 'error', details: { result: 'rolled-back' } });
  });

  it(
    'says when the updater can’t be reached, and works again once it can',
    { timeout: 20_000 },
    async () => {
      f.updater.down = true;
      await new Promise((r) => setTimeout(r, 3100)); // the status is cached for 3 s
      let v = (await admin.get('/api/v1/updates')).body;
      expect(v.install).toMatchObject({ available: false, reason: 'unreachable' });
      f.updater.down = false;
      await new Promise((r) => setTimeout(r, 3100));
      // An updater from before POST /v1/check (it moves to the new version after the core):
      // the update goes ahead, and that updater checks when it gets it.
      f.updater.check = 'old';
      const r = await admin.post('/api/v1/updates/install', { version: '1.1.0' });
      expect(r.status).toBe(202);
      await installer().idle();
      v = (await admin.get('/api/v1/updates')).body;
      expect(v.install.job).toBeNull();
    },
  );

  it('an upgrade from outside (docker compose) is shown like one from Update now', async () => {
    await installer().noteUpgrade('0.9.0');
    const v = (await admin.get('/api/v1/updates')).body;
    expect(v.install.last).toMatchObject({
      from: '0.9.0',
      target: '1.0.0',
      result: 'updated',
      seen: false,
    });
    const id = v.install.last.id;
    // Starting again on the same version records nothing new.
    await installer().noteUpgrade('0.9.0');
    expect((await admin.get('/api/v1/updates')).body.install.last.id).toBe(id);
    const log = (await admin.get('/api/v1/activity?action=update.detected')).body.items;
    expect(log[0]).toMatchObject({ details: { from: '0.9.0', target: '1.0.0' } });
    // In the history: who (Update now by admin, or from outside), from and to, how it ended.
    const h = (await admin.get('/api/v1/updates/history')).body.items;
    expect(h[0]).toMatchObject({ by: { type: 'outside' }, kind: 'release', from: '0.9.0' });
    expect(h.find((e: { result: string }) => e.result === 'rolled-back')).toMatchObject({
      from: '1.0.0',
      target: '1.1.0',
    });
    const byAdmin = h.find(
      (e: { by: { type: string }; result: string }) =>
        e.by.type === 'user' && e.result === 'updated',
    );
    expect(byAdmin).toMatchObject({ by: { name: 'admin' }, from: '1.0.0', target: '1.1.0' });
    // Viewers can't read it.
    expect((await new TestClient(t.app).get('/api/v1/updates/history')).status).toBe(401);
  });
});

describe.runIf(TEST_DB_URL)('Update now on a build from a clone without the updater', () => {
  it('says the updater isn’t set up (install.sh --build sets it up)', async () => {
    const t = await createTestApp({ COLONY_LOCAL_BUILD: '1', COLONY_BUILD_SHA: 'a'.repeat(40) });
    try {
      const v = await t.deps.hub.installer.view();
      expect(v).toMatchObject({ available: false, reason: 'not_configured' });
    } finally {
      await t.close();
    }
  });
});

describe.runIf(TEST_DB_URL)('Update now for a build from a clone (integration)', () => {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const C = 'c'.repeat(40);
  const GH = 'github_pat_' + 'g'.repeat(30);
  let t: Awaited<ReturnType<typeof createTestApp>>;
  let admin: TestClient;
  let f: ReturnType<typeof fakes>;
  const commit = (sha: string, message: string) => ({
    sha,
    commit: { message, author: { name: 'dev', date: '2026-12-19T10:00:00Z' } },
    author: { login: 'dev' },
  });
  /** main is `ahead` commits past the build (newest last, as GitHub lists them). */
  const behind = (commits: ReturnType<typeof commit>[], aheadOfMain = 0) => ({
    status: aheadOfMain ? 'diverged' : 'ahead',
    ahead_by: commits.length,
    behind_by: aheadOfMain,
    base_commit: commit(A, 'base'),
    merge_base_commit: commit(A, 'base'),
    commits,
  });

  beforeAll(async () => {
    f = fakes();
    await new Promise<void>((r) => f.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(f.server.address() as AddressInfo).port}`;
    t = await createTestApp({
      COLONY_GITHUB_API_URL: base,
      COLONY_GITHUB_TOKEN: GH,
      // What install.sh --build bakes in.
      COLONY_LOCAL_BUILD: '1',
      COLONY_BUILD_SHA: A,
      COLONY_BUILD_BRANCH: 'main',
      COLONY_BUILD_REPO: 'Soup9x/Colony',
      COLONY_UPDATER_URL: `${base}/updater`,
      COLONY_UPDATER_TOKEN: TOKEN,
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
    await new Promise((r) => f?.server.close(r));
  });

  it('is offered once main has new commits, and not when the build has its own', async () => {
    f.github.compare = behind([], 0);
    let r = await admin.post('/api/v1/updates/check', {});
    expect(r.body.install).toMatchObject({ available: false, reason: 'no_update' });
    f.github.compare = behind([commit(B, 'Merge pull request #20 from x/fix\n\nFix it')], 2);
    r = await admin.post('/api/v1/updates/check', {});
    expect(r.body.install).toMatchObject({ available: false, reason: 'diverged' });
    f.github.compare = behind([commit(B, 'Merge pull request #20 from x/fix\n\nFix it')]);
    r = await admin.post('/api/v1/updates/check', {});
    expect(r.body.install).toMatchObject({ available: true, reason: null });
  });

  it('checks again, then hands the newest commit on main (and the token) to the updater', async () => {
    // main moved on after the page was loaded: the update takes the newest commit.
    f.github.compare = behind([
      commit(B, 'Merge pull request #20 from x/fix\n\nFix it'),
      commit(C, 'Merge pull request #21 from x/more\n\nMore'),
    ]);
    const r = await admin.post('/api/v1/updates/install', { version: B });
    expect(r.status).toBe(202);
    expect(r.body.install.job).toMatchObject({ kind: 'source', from: A, target: C });
    await t.deps.hub.installer.idle();

    const backups = await readdir(join(t.deps.config.dataDir, 'backups'));
    const id = backups.find((b) => b.includes('-pre-update-'))!;
    expect(f.updater.requests).toEqual([
      { kind: 'source', token: GH, target: C, from: A, backup: id },
    ]);
    const last = (await admin.get('/api/v1/updates')).body.install.last;
    expect(last).toMatchObject({ kind: 'source', from: A, target: C, result: 'updated' });
    expect(last.changes.map((c: { title: string }) => c.title)).toEqual(['#21 More', '#20 Fix it']);
    // The token went to the updater only; nothing the browser sees has it.
    expect(JSON.stringify((await admin.get('/api/v1/updates')).body)).not.toContain(GH);
    const log = (await admin.get('/api/v1/activity?action=update.install')).body.items;
    expect(log[0]).toMatchObject({ result: 'ok', subject: `colony@${C.slice(0, 7)}` });
  });

  it('refuses odd input', async () => {
    const r = await admin.post('/api/v1/updates/install', { version: 'main; reboot' });
    expect(r.status).toBe(400);
  });

  it('asks the updater before backing up: a refusal is the answer, not a failed update', async () => {
    const D = 'd'.repeat(40);
    f.github.compare = behind([commit(D, 'Merge pull request #22 from x/next\n\nNext')]);
    f.updater.job = null;
    f.updater.requests = [];
    f.updater.checks = [];
    const backups = async () =>
      (await readdir(join(t.deps.config.dataDir, 'backups'))).filter((b) =>
        b.includes('-pre-update-'),
      );
    const before = await backups();
    const lastBefore = (await admin.get('/api/v1/updates')).body.install.last;
    f.updater.check = {
      error: 'clone_moved',
      message: 'The clone is at ddddddd, but Colony runs aaaaaaa.',
    };
    const r = await admin.post('/api/v1/updates/install', { version: D });
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({
      error: 'clone_moved',
      message: 'The clone is at ddddddd, but Colony runs aaaaaaa.',
    });
    await t.deps.hub.installer.idle();
    // Asked with what the update would be (never the token); nothing else happened.
    expect(f.updater.checks).toEqual([{ kind: 'source', target: D, from: A }]);
    expect(f.updater.requests).toEqual([]);
    expect(await backups()).toEqual(before);
    const v = (await admin.get('/api/v1/updates')).body.install;
    expect(v.job).toBeNull();
    expect(v.last).toEqual(lastBefore);
    expect(v.available).toBe(true);
    f.updater.check = 'ok';
  });

  it('notices an upgrade from outside by its commit (all clone builds say 0.0.0-dev)', async () => {
    const installer = t.deps.hub.installer;
    // Last start ran C (Update now above); this one runs A, as if install.sh --build ran.
    await t.deps.db
      .insert(settingsTable)
      .values({ key: '_runningBuild', value: { version: '0.0.0-dev', sha: C } })
      .onConflictDoUpdate({
        target: settingsTable.key,
        set: { value: { version: '0.0.0-dev', sha: C } },
      });
    await installer.noteStart(null);
    // Starting again on the same commit records nothing.
    await installer.noteStart(null);

    const h = (await admin.get('/api/v1/updates/history')).body;
    expect(h.items).toHaveLength(2);
    expect(h.items[0]).toMatchObject({
      by: { type: 'outside' },
      kind: 'source',
      from: C,
      target: A,
      result: 'updated',
    });
    expect(h.items[1]).toMatchObject({
      by: { type: 'user', name: 'admin' },
      kind: 'source',
      from: A,
      target: C,
      result: 'updated',
    });
    expect(h.next).toBeNull();
  });
});
