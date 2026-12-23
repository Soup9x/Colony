import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Manifest, WidgetIntegration } from '@colony/sdk';
import { createFakeCore, type FakeHttpRequest, type FakeHttpResponse } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import module, {
  type ChecksData,
  type OverviewData,
  type PullsData,
  type ReleasesData,
} from './backend.ts';
import { sumUp, type Outcome, type Run } from './github.ts';

const manifest = JSON.parse(
  readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'),
) as Manifest;

const TOKEN = 'github_pat_0123456789abcdef';
const NOW = Date.parse('2026-12-23T12:00:00Z');
const HOUR = 3_600_000;
const at = (hours: number) => new Date(NOW + hours * HOUR).toISOString();

type Obj = Record<string, unknown>;
const repo = (name: string, over: Obj = {}): Obj => ({
  full_name: name,
  private: false,
  fork: false,
  archived: false,
  default_branch: 'main',
  open_issues_count: 1,
  pushed_at: at(-1),
  owner: { login: name.split('/')[0], avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4' },
  ...over,
});
const run = (name: string, conclusion: string | null, hours: number, over: Obj = {}): Obj => ({
  name,
  workflow_id: name.length,
  event: 'push',
  path: `.github/workflows/${name}.yml`,
  status: conclusion ? 'completed' : 'in_progress',
  conclusion,
  display_title: `Merge ${name}`,
  run_started_at: at(hours),
  updated_at: at(hours + 0.05),
  html_url: `https://github.com/me/app/actions/runs/${Math.abs(hours * 100)}`,
  ...over,
});
const pull = (number: number, over: Obj = {}): Obj => ({
  number,
  title: `Change ${number}`,
  user: { login: 'sam', type: 'User', avatar_url: 'https://avatars.githubusercontent.com/u/2?v=4' },
  draft: false,
  created_at: at(-5),
  updated_at: at(-number),
  requested_reviewers: [],
  head: { sha: `sha${number}` },
  html_url: `https://github.com/me/app/pull/${number}`,
  ...over,
});
const release = (tag: string, hours: number, over: Obj = {}): Obj => ({
  id: 1,
  tag_name: tag,
  name: tag,
  draft: false,
  prerelease: false,
  published_at: at(hours),
  html_url: `https://github.com/me/app/releases/tag/${tag}`,
  ...over,
});

/** A stand-in for GitHub. `refuse` lists what the token may not read. */
function github() {
  return {
    refuse: [] as string[],
    down: false,
    limited: false,
    repos: [repo('me/app')],
    runs: { 'me/app': [run('CI', 'success', -1)] } as Record<string, Obj[]>,
    byCommit: {} as Record<string, Obj[]>,
    pulls: { 'me/app': [pull(1)] } as Record<string, Obj[]>,
    releases: { 'me/app': [release('v1.0.0', -48)] } as Record<string, Obj[]>,
    unchanged: 0,
    answer(req: FakeHttpRequest): FakeHttpResponse {
      const url = new URL(req.url);
      if (url.hostname === 'avatars.githubusercontent.com')
        return { status: 200, headers: { 'content-type': 'image/png' }, body: 'cGljdHVyZQ==' };
      if (this.down) return { status: 502, body: '<html>' };
      if (this.limited)
        return {
          status: 403,
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String((Date.now() + HOUR / 2) / 1000),
          },
          body: '{}',
        };
      if (req.headers?.authorization !== `Bearer ${TOKEN}`) return { status: 401, body: '{}' };
      if (this.refuse.some((r) => url.pathname.includes(r))) return { status: 403, body: '{}' };
      const ok = (value: unknown) => {
        const body = JSON.stringify(value);
        const etag = `"${createHash('sha1').update(body).digest('hex')}"`;
        if (req.headers?.['if-none-match'] === etag) {
          this.unchanged++;
          return { status: 304, body: '' };
        }
        return { status: 200, headers: { etag }, body };
      };
      if (url.pathname === '/user') return ok({ login: 'me' });
      if (url.pathname === '/user/repos') return ok(this.repos);
      const [, name = '', rest = ''] = /^\/repos\/([^/]+\/[^/]+)(.*)$/.exec(url.pathname) ?? [];
      const known = this.repos.find((r) => r.full_name === name);
      if (!rest) return known ? ok(known) : { status: 404, body: '{}' };
      if (!known && !this.releases[name]) return { status: 404, body: '{}' };
      if (rest === '/pulls') return ok(this.pulls[name] ?? []);
      if (rest === '/releases') return ok(this.releases[name] ?? []);
      if (rest === '/actions/runs') {
        const sha = url.searchParams.get('head_sha');
        return ok({ workflow_runs: (sha ? this.byCommit[sha] : this.runs[name]) ?? [] });
      }
      return { status: 404, body: '{}' };
    },
  };
}

let gh: ReturnType<typeof github>;
async function start() {
  const core = createFakeCore(module, { manifest, http: (req) => gh.answer(req) });
  await core.start();
  return core;
}
type Core = Awaited<ReturnType<typeof start>>;
const integration = (config: WidgetIntegration['config'] = {}): WidgetIntegration => ({
  id: 1,
  type: 'github.account',
  name: 'GitHub',
  config,
  secrets: { token: TOKEN },
});
const widget = <T>(core: Core, id: string, options: object = {}, config = {}) =>
  core.widget(id, options as never, integration(config)) as Promise<T>;
const test = (core: Core, config = {}, token = TOKEN) =>
  core.integrationTest('account', config, { token });
const asked = (core: Core, part: string) => core.httpCalls.filter((c) => c.url.includes(part));

beforeEach(() => {
  // Requests wait their turn with timers: time moves on by itself.
  vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true, advanceTimeDelta: 20 });
  gh = github();
});
afterEach(() => vi.useRealTimers());

describe('what counts as failed', () => {
  const r = (key: string, outcome: Outcome): Run => ({
    key,
    workflow: key,
    outcome,
    title: '',
    startedAt: null,
    seconds: null,
    url: null,
  });
  it('is the latest finished run of each workflow', () => {
    expect(sumUp([r('a', 'passed'), r('a', 'failed')]).outcome).toBe('passed');
    expect(sumUp([r('a', 'passed'), r('b', 'failed'), r('b', 'passed')])).toMatchObject({
      outcome: 'failed',
      failed: [{ key: 'b' }],
    });
    // A cancelled one says nothing; a running one hasn't fixed it yet.
    expect(sumUp([r('a', 'none'), r('a', 'failed')]).outcome).toBe('failed');
    expect(sumUp([r('a', 'running'), r('a', 'failed')])).toMatchObject({
      outcome: 'failed',
      running: true,
    });
    expect(sumUp([r('a', 'running'), r('a', 'passed')]).outcome).toBe('running');
    expect(sumUp([r('a', 'none')]).outcome).toBe('none');
  });
});

describe('the connection', () => {
  it('says what it reads', async () => {
    const core = await start();
    expect(await test(core)).toEqual({
      state: 'up',
      reason: 'Reads 1 repository with 1 open pull request.',
    });
    expect(core.statuses).toContainEqual({ subject: 'github:me/app', state: 'up' });
  });

  it('explains a wrong token, and never repeats it', async () => {
    const core = await start();
    const s = await test(core, {}, 'github_pat_wrong_wrong_wrong');
    expect(s).toMatchObject({ state: 'down' });
    expect(s.reason).toContain('refused the access token');
    expect(JSON.stringify([s, core.logs])).not.toContain('github_pat_wrong');
  });

  it('leaves out what the token may not read, and says so', async () => {
    gh.refuse = ['/actions/'];
    const core = await start();
    const s = await test(core);
    expect(s.state).toBe('up');
    expect(s.reason).toContain('Can’t read the checks of me/app');
    const d = await widget<PullsData>(core, 'pulls');
    expect(d.pulls).toMatchObject([{ number: 1, checks: 'none' }]);
  });

  it('names repositories that are not there', async () => {
    const core = await start();
    expect(await test(core, { repositories: ['me/app', 'me/gone'] })).toMatchObject({
      state: 'up',
      reason: expect.stringContaining('not allowed for this token: me/gone.') as string,
    });
    expect((await test(core, { repositories: ['me/gone'] })).state).toBe('down');
  });

  it('leaves GitHub alone after "too many requests", and shows what it knew', async () => {
    const core = await start();
    await widget(core, 'checks');
    gh.limited = true;
    vi.setSystemTime(NOW + 5 * 60_000);
    expect((await widget<ChecksData>(core, 'checks')).repos).toHaveLength(1);
    const before = core.httpCalls.length;
    vi.setSystemTime(NOW + 10 * 60_000);
    expect((await widget<ChecksData>(core, 'checks')).repos).toHaveLength(1);
    expect(core.httpCalls.length).toBe(before);
    gh.limited = false;
    vi.setSystemTime(NOW + 40 * 60_000);
    await widget(core, 'checks');
    expect(core.httpCalls.length).toBeGreaterThan(before);
  });

  it('rides out a short outage, not a long one', async () => {
    const core = await start();
    await widget(core, 'checks');
    gh.down = true;
    vi.setSystemTime(NOW + 10 * 60_000);
    expect((await widget<ChecksData>(core, 'checks')).repos).toHaveLength(1);
    vi.setSystemTime(NOW + 2 * HOUR);
    await expect(widget(core, 'checks')).rejects.toThrow('HTTP 502');
  });

  it('asks once for several widgets, and lets GitHub say that nothing changed', async () => {
    const core = await start();
    await Promise.all([widget(core, 'checks'), widget(core, 'overview'), widget(core, 'pulls')]);
    expect(asked(core, '/user/repos')).toHaveLength(1);
    expect(asked(core, 'branch=main')).toHaveLength(1);
    vi.setSystemTime(NOW + 2 * 60_000);
    expect((await widget<ChecksData>(core, 'checks')).repos).toHaveLength(1);
    expect(gh.unchanged).toBe(2);
  });

  it('stays below the ten requests at the same time that Colony allows', async () => {
    gh.repos = Array.from({ length: 8 }, (_, n) => repo(`me/r${n}`));
    let now = 0;
    let most = 0;
    const core = createFakeCore(module, {
      manifest,
      http: async (req) => {
        most = Math.max(most, ++now);
        await new Promise((r) => setTimeout(r, 100));
        now--;
        return gh.answer(req);
      },
    });
    await core.start();
    expect((await test(core)).reason).toContain('Reads 8 repositories');
    expect(most).toBe(8);
  }, 20_000);

  it('asks about a quiet repository less often, until something is pushed', async () => {
    gh.repos = [repo('me/app', { pushed_at: at(-100) })];
    const core = await start();
    await widget(core, 'checks');
    vi.setSystemTime(NOW + 2 * 60_000);
    await widget(core, 'checks');
    expect(asked(core, 'branch=main')).toHaveLength(1);
    gh.repos = [repo('me/app', { pushed_at: at(0.03) })];
    vi.setSystemTime(NOW + 4 * 60_000);
    await widget(core, 'checks');
    expect(asked(core, 'branch=main')).toHaveLength(2);
  });
});

describe('pull requests', () => {
  it('come with their checks, latest activity first', async () => {
    gh.pulls['me/app'] = [
      pull(3),
      pull(2, { requested_reviewers: [{ login: 'me' }] }),
      pull(4, { user: { login: 'dependabot[bot]', type: 'Bot' }, draft: true }),
    ];
    gh.byCommit = {
      sha2: [run('CI', 'failure', -1), run('Docs', 'success', -1)],
      sha3: [run('CI', null, -0.1)],
    };
    const core = await start();
    const d = await widget<PullsData>(core, 'pulls');
    expect(d.pulls.map((p) => [p.number, p.checks, p.forMe, p.author])).toEqual([
      [2, 'failed', true, 'sam'],
      [3, 'running', false, 'sam'],
      [4, 'none', false, 'dependabot'],
    ]);
    expect(d.pulls[0]!.failed).toEqual(['CI']);
    expect(d.pictures[d.pulls[0]!.avatar!]).toBe('data:image/png;base64,cGljdHVyZQ==');

    const numbers = async (o: object) =>
      (await widget<PullsData>(core, 'pulls', o)).pulls.map((p) => p.number);
    expect(await numbers({ drafts: false })).toEqual([2, 3]);
    expect(await numbers({ bots: false })).toEqual([2, 3]);
    expect(await numbers({ repository: 'ME/APP' })).toEqual([2, 3, 4]);
    expect(await numbers({ repository: 'me/other' })).toEqual([]);
  });

  it('aren’t asked for where nothing is open', async () => {
    gh.repos = [repo('me/app', { open_issues_count: 0 })];
    const core = await start();
    expect((await widget<PullsData>(core, 'pulls')).pulls).toEqual([]);
    expect(asked(core, '/pulls')).toHaveLength(0);
  });
});

describe('checks', () => {
  it('puts failed ones first, with their runs oldest first', async () => {
    gh.repos = [repo('me/app'), repo('me/site'), repo('me/fork', { fork: true }), repo('me/idle')];
    gh.runs = {
      'me/app': [run('CI', 'success', -1), run('CI', 'failure', -2)],
      'me/site': [
        run('Dependabot', 'failure', -1, { path: 'dynamic/dependabot/dependabot-updates' }),
        run('Deploy', 'timed_out', -3),
        run('Deploy', 'success', -4),
      ],
    };
    const core = await start();
    const d = await widget<ChecksData>(core, 'checks');
    expect(d.repos.map((c) => [c.repo, c.outcome])).toEqual([
      ['me/site', 'failed'],
      ['me/app', 'passed'],
    ]);
    expect(d.repos[0]!.failed.map((f) => f.workflow)).toEqual(['Deploy']);
    expect(d.repos[1]!.runs.map((r) => [r.outcome, r.seconds])).toEqual([
      ['failed', 180],
      ['passed', 180],
    ]);
    expect((await widget<ChecksData>(core, 'checks', { failing: true })).repos).toHaveLength(1);
  });

  it('reports a failed one to Needs attention and as a status', async () => {
    gh.runs['me/app'] = [run('CI', 'failure', -2)];
    const core = await start();
    await test(core);
    expect(core.statuses).toContainEqual({
      subject: 'github:me/app',
      state: 'degraded',
      reason: 'CI failed on me/app (main).',
    });
    const items = await core.attention([integration()]);
    expect(items).toEqual([
      {
        key: 'github:me/app',
        subject: 'github:me/app',
        title: 'CI failed on me/app (main)',
        detail: 'Merge CI',
        severity: 'warning',
        since: at(-2),
        href: 'https://github.com/me/app/actions/runs/200',
      },
    ]);
  });
});

describe('releases', () => {
  it('shows the newest of mine and of those I follow', async () => {
    gh.releases = {
      'me/app': [
        release('v2.0.0-rc1', -1, { prerelease: true }),
        release('v1.1.0', -30),
        release('v1.0.0', -48),
        release('v3', -1, { draft: true, published_at: null }),
      ],
      'other/tool': [release('9.1', -2, { name: 'Winter' })],
    };
    const core = await start();
    const config = { follow: ['other/tool', 'me/app', 'other/gone'] };
    const versions = async (o: object) =>
      (await widget<ReleasesData>(core, 'releases', o, config)).releases.map((r) => r.version);
    expect(await versions({})).toEqual(['9.1', 'v1.1.0']);
    expect(await versions({ prereleases: true })).toEqual(['v2.0.0-rc1', '9.1']);
    expect(await versions({ show: 'own' })).toEqual(['v1.1.0']);
    expect(await versions({ show: 'followed' })).toEqual(['9.1']);
    const d = await widget<ReleasesData>(core, 'releases', {}, config);
    expect(d.notes[0]).toContain('other/gone');
    expect(d.releases[0]).toMatchObject({ name: 'Winter', followed: true });
  });

  it('announces a new one once, and nothing the first time', async () => {
    const core = await start();
    await test(core);
    expect(core.published).toEqual([]);
    gh.releases['me/app']!.unshift(release('v1.1.0', 0.5));
    vi.setSystemTime(NOW + HOUR);
    await test(core);
    await test(core);
    expect(core.published).toMatchObject([
      { type: 'release.published', payload: { repository: 'me/app', version: 'v1.1.0' } },
    ]);
    // An older one is the newest again after a removal: no news. A followed project is no news either.
    gh.releases['me/app']!.shift();
    gh.releases['other/tool'] = [release('9.1', -2)];
    vi.setSystemTime(NOW + 2 * HOUR);
    await test(core, { follow: ['other/tool'] });
    expect(core.published).toHaveLength(1);
  });
});

describe('private repositories', () => {
  it('stay out of the data entirely when the widget says so', async () => {
    gh.repos = [repo('me/app'), repo('me/secret', { private: true })];
    gh.runs['me/secret'] = [run('CI', 'failure', -1)];
    gh.pulls['me/secret'] = [pull(8)];
    gh.releases['me/secret'] = [release('v7', -1)];
    const core = await start();
    for (const id of ['overview', 'pulls', 'checks', 'releases']) {
      expect(JSON.stringify(await widget(core, id, { private: false }))).not.toMatch(/secret|v7/);
      expect(JSON.stringify(await widget(core, id))).toContain('secret');
    }
    const d = await widget<OverviewData>(core, 'overview');
    expect(d).toMatchObject({
      checks: { passed: 1, failed: 1, running: 0 },
      pulls: { open: 2 },
      release: { version: 'v7' },
      problems: [{ repo: 'me/secret', workflow: 'CI' }],
    });
  });
});

it('has sample data for every widget', async () => {
  const core = createFakeCore(module, { manifest, mock: true });
  await core.start();
  for (const w of manifest.widgets ?? []) expect(await core.widget(w.id)).toBeTruthy();
});
