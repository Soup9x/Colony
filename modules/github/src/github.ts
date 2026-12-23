import type { Json, Sdk } from '@colony/sdk';

/**
 * What Colony reads from GitHub's REST API (https://docs.github.com/en/rest): repositories, open
 * pull requests, GitHub Actions runs and releases. Only GETs.
 *
 * Checks come from GitHub Actions and not from the Checks API, which refuses fine-grained tokens.
 * An unchanged answer (304) doesn't count towards GitHub's 5,000 requests an hour.
 */

const API = 'https://api.github.com';

export interface Conn {
  token: string;
  /** Empty: the user's own. */
  repositories: string[];
  follow: string[];
}

export interface Repo {
  /** "owner/name", as GitHub spells it. */
  name: string;
  private: boolean;
  branch: string;
  /** Issues and pull requests together. */
  open: number;
  pushedAt: string | null;
  /** The owner's picture. */
  avatar: string | null;
}

export type Outcome = 'passed' | 'failed' | 'running' | 'none';

export interface Run {
  workflow: string;
  /** Tells workflows (and what started them) apart. */
  key: string;
  title: string;
  /** `none`: cancelled or skipped, says nothing. */
  outcome: Outcome;
  startedAt: string | null;
  /** How long it took; null while it runs. */
  seconds: number | null;
  url: string | null;
}

export interface Pull {
  repo: string;
  private: boolean;
  number: number;
  title: string;
  author: string;
  avatar: string | null;
  bot: boolean;
  draft: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  /** The user of the token was asked for a review. */
  forMe: boolean;
  url: string | null;
  checks: Outcome;
  /** Workflows that failed. */
  failed: string[];
}

export interface Checks {
  repo: string;
  private: boolean;
  avatar: string | null;
  branch: string;
  outcome: Outcome;
  running: boolean;
  /** The runs that failed, the latest of each workflow. */
  failed: Run[];
  /** Newest first. */
  runs: Run[];
}

export interface Release {
  repo: string;
  private: boolean;
  followed: boolean;
  avatar: string | null;
  id: number;
  version: string;
  name: string | null;
  prerelease: boolean;
  publishedAt: string;
  url: string | null;
}

/** `notes` says what is left out, in words. */
export interface Part<T> {
  items: T[];
  notes: string[];
}

export class GithubError extends Error {
  /** 401, 403, 404… or null when there was no answer. */
  readonly status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.status = status;
  }
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const date = (v: unknown) => {
  const s = str(v);
  return s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null;
};
/** Links go into a page: only GitHub's own. */
const link = (v: unknown) => {
  const s = str(v);
  return s?.startsWith('https://github.com/') ? s : null;
};

const NAME = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;
const namesOf = (v: unknown) => {
  const seen = new Map<string, string>();
  for (const x of Array.isArray(v) ? v : [])
    if (typeof x === 'string' && NAME.test(x.trim())) seen.set(x.trim().toLowerCase(), x.trim());
  return [...seen.values()];
};

export function connOf(config: Record<string, Json>, secrets: Record<string, string>): Conn {
  const token = (secrets.token ?? '').trim();
  if (!token) throw new GithubError('Set an access token.');
  return { token, repositories: namesOf(config.repositories), follow: namesOf(config.follow) };
}

// ── Requests ───────────────────────────────────────────────────────────────────────────────

/** Colony allows a module 5 requests a second after a burst of 20: stay a little below that. */
const EVERY_MS = 220;
const BURST = 17;
let nextAt = 0;

async function turn() {
  const now = Date.now();
  nextAt = Math.max(nextAt, now - BURST * EVERY_MS) + EVERY_MS;
  if (nextAt > now) await new Promise((r) => setTimeout(r, nextAt - now));
}

/** Colony also refuses more than 10 requests of a module at the same time, pictures included. */
const AT_ONCE = 8;
let busy = 0;
const waiting: (() => void)[] = [];

async function inTurn<T>(run: () => Promise<T>): Promise<T> {
  // Whoever is done hands its place over, so `busy` stays the same.
  if (busy >= AT_ONCE) await new Promise<void>((r) => waiting.push(r));
  else busy++;
  try {
    return await run();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else busy--;
  }
}

interface Kept {
  value?: unknown;
  etag?: string | undefined;
  /** When it was last known to be right. */
  at: number;
  /** When it was last asked for, right or not. */
  triedAt: number;
  asking?: Promise<unknown> | undefined;
}
const kept = new Map<string, Kept>();
/** After a failure, an earlier answer still counts for this long. */
const FALLBACK_MS = 3_600_000;
const FORGET_MS = 24 * 3_600_000;
/** Tokens GitHub told to wait, and until when. */
const paused = new Map<string, number>();

const LIMITED = 'GitHub has had too many requests with this token. Colony tries again later.';

function pauseOf(status: number, headers: Record<string, string>): number | null {
  if (status !== 403 && status !== 429) return null;
  const now = Date.now();
  const after = Number(headers['retry-after']);
  if (after > 0) return now + Math.min(after, 3600) * 1000;
  if (headers['x-ratelimit-remaining'] === '0') {
    const reset = Number(headers['x-ratelimit-reset']) * 1000;
    return Math.min(Math.max(reset || 0, now + 60_000), now + 3_600_000);
  }
  return status === 429 ? now + 60_000 : null;
}

async function ask<T>(sdk: Sdk, conn: Conn, path: string, entry: Kept, map: (b: unknown) => T) {
  if ((paused.get(conn.token) ?? 0) > Date.now()) throw new GithubError(LIMITED, 429);
  await turn();
  let res;
  try {
    res = await inTurn(() =>
      sdk.http.fetch(`${API}${path}`, {
        headers: {
          authorization: `Bearer ${conn.token}`,
          accept: 'application/vnd.github+json',
          'x-github-api-version': '2022-11-28',
          'user-agent': 'Colony',
          ...(entry.etag ? { 'if-none-match': entry.etag } : {}),
        },
        timeoutMs: 10_000,
      }),
    );
  } catch (err) {
    if ((err as { code?: string }).code === 'ERR_PERMISSION') throw err;
    const text = (err instanceof Error ? err.message : String(err)).split(conn.token).join('…');
    throw new GithubError(`GitHub did not answer: ${text.slice(0, 200)}`);
  }
  if (res.status === 304 && entry.value !== undefined) return entry.value as T;
  if (!res.ok) {
    const until = pauseOf(res.status, res.headers);
    if (until) {
      paused.set(conn.token, until);
      throw new GithubError(LIMITED, 429);
    }
    if (res.status === 401)
      throw new GithubError(
        'GitHub refused the access token. Check that it is copied whole and has not expired.',
        401,
      );
    throw new GithubError(`GitHub answered HTTP ${res.status}.`, res.status);
  }
  let body: unknown;
  try {
    body = JSON.parse(res.body);
  } catch {
    throw new GithubError('GitHub’s answer could not be read.');
  }
  const value = map(body);
  entry.etag = res.headers.etag;
  return value;
}

/** Ask once per `freshMs`, one question at a time. What `map` leaves out isn't kept in memory. */
async function get<T>(
  sdk: Sdk,
  conn: Conn,
  path: string,
  freshMs: number,
  map: (body: unknown) => T,
): Promise<T> {
  const now = Date.now();
  const key = `${conn.token} ${path}`;
  const entry: Kept = kept.get(key) ?? { at: 0, triedAt: 0 };
  // Last used is last in the map.
  kept.delete(key);
  for (const [k, v] of kept) if (!v.asking && now - v.triedAt > FORGET_MS) kept.delete(k);
  kept.set(key, entry);
  if (entry.value !== undefined && now - entry.triedAt < freshMs && now - entry.at < FALLBACK_MS)
    return entry.value as T;
  entry.asking ??= ask(sdk, conn, path, entry, map)
    .then((value) => {
      entry.value = value;
      entry.at = Date.now();
      return value;
    })
    .finally(() => {
      entry.asking = undefined;
      entry.triedAt = Date.now();
    });
  try {
    return (await entry.asking) as T;
  } catch (err) {
    const status = err instanceof GithubError ? err.status : 0;
    const passing = status === null || status === 429 || (status ?? 0) >= 500;
    if (passing && entry.value !== undefined && now - entry.at < FALLBACK_MS)
      return entry.value as T;
    // Something else than GitHub refusing: what was known is of no use any more.
    if (!passing) entry.value = entry.etag = undefined;
    throw err;
  }
}

/** Forget everything (tests, and when the module stops). */
export function forget() {
  kept.clear();
  paused.clear();
  pictures.clear();
  nextAt = 0;
}

// ── Repositories ───────────────────────────────────────────────────────────────────────────

const MINUTE = 60_000;
/** Without a list of its own, an integration shows this many. */
export const MAX_OWN = 20;

function repoOf(r: Obj): Repo | null {
  const name = str(r.full_name);
  if (!name) return null;
  return {
    name,
    private: r.private !== false,
    branch: str(r.default_branch) ?? 'main',
    open: num(r.open_issues_count),
    pushedAt: date(r.pushed_at),
    avatar: str(obj(r.owner).avatar_url),
  };
}

const login = (sdk: Sdk, conn: Conn) =>
  get(sdk, conn, '/user', 60 * MINUTE, (b) => str(obj(b).login) ?? '');

/** `encodeURIComponent` leaves the slash out of it: names are checked, but belt and braces. */
const pathOf = (repo: string) => `/repos/${repo.split('/').map(encodeURIComponent).join('/')}`;

export async function readRepos(sdk: Sdk, conn: Conn): Promise<Part<Repo>> {
  if (!conn.repositories.length) {
    const all = await get(
      sdk,
      conn,
      '/user/repos?affiliation=owner,organization_member&sort=pushed&per_page=60',
      MINUTE,
      (b) =>
        arr(b)
          .filter((r) => r.fork !== true && r.archived !== true)
          .map(repoOf)
          .filter((r) => r !== null),
    );
    return { items: all.slice(0, MAX_OWN), notes: [] };
  }
  const missing: string[] = [];
  const found = await Promise.all(
    conn.repositories.map(async (name) => {
      try {
        return await get(sdk, conn, pathOf(name), MINUTE, (b) => repoOf(obj(b)));
      } catch (err) {
        if (!(err instanceof GithubError) || ![403, 404].includes(err.status ?? 0)) throw err;
        missing.push(name);
        return null;
      }
    }),
  );
  return {
    items: found.filter((r) => r !== null),
    notes: missing.length
      ? [`Not found, or not allowed for this token: ${missing.sort().join(', ')}.`]
      : [],
  };
}

/** A quiet repository is asked about less often; a push shows in the list right away. */
const freshFor = (r: Repo) =>
  r.pushedAt && Date.now() - Date.parse(r.pushedAt) < 24 * 60 * MINUTE ? MINUTE : 10 * MINUTE;

/**
 * Run `read` for each repository. What the token may not read (403, or 404 for a private one) is
 * left out and counted; any other failure is one of GitHub or the connection, and thrown.
 */
async function each<T>(repos: Repo[], what: string, read: (r: Repo) => Promise<T>) {
  const refused: string[] = [];
  const items = await Promise.all(
    repos.map(async (r) => {
      try {
        return await read(r);
      } catch (err) {
        if (!(err instanceof GithubError) || ![403, 404].includes(err.status ?? 0)) throw err;
        refused.push(r.name);
        return null;
      }
    }),
  );
  const names = refused.sort();
  return {
    items: items.filter((x) => x !== null) as NonNullable<Awaited<T>>[],
    notes: names.length
      ? [
          `Can’t read ${what} of ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}: not found, or the token lacks the permission.`,
        ]
      : [],
  };
}

// ── GitHub Actions ─────────────────────────────────────────────────────────────────────────

const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);

function runOf(r: Obj): Run {
  const done = r.status === 'completed';
  const startedAt = date(r.run_started_at) ?? date(r.created_at);
  const end = date(r.updated_at);
  return {
    workflow: str(r.name) ?? 'Workflow',
    key: `${num(r.workflow_id)} ${str(r.event) ?? ''}`,
    title: (str(r.display_title) ?? '').slice(0, 200),
    outcome: !done
      ? 'running'
      : r.conclusion === 'success'
        ? 'passed'
        : FAILED.has(str(r.conclusion) ?? '')
          ? 'failed'
          : 'none',
    startedAt,
    seconds:
      done && startedAt && end
        ? Math.max(0, Math.round((Date.parse(end) - Date.parse(startedAt)) / 1000))
        : null,
    url: link(r.html_url),
  };
}

const runsOf = (body: unknown) =>
  arr(obj(body).workflow_runs)
    // Dependabot's own update jobs aren't checks of the code.
    .filter((r) => !(str(r.path) ?? '').startsWith('dynamic/dependabot/'))
    .map(runOf);

/** Newest first. The latest finished run of each workflow counts; a cancelled one says nothing. */
export function sumUp(runs: Run[]): { outcome: Outcome; running: boolean; failed: Run[] } {
  const latest = new Map<string, Run>();
  for (const r of runs)
    if ((r.outcome === 'passed' || r.outcome === 'failed') && !latest.has(r.key))
      latest.set(r.key, r);
  const failed = [...latest.values()].filter((r) => r.outcome === 'failed');
  const running = runs.some((r) => r.outcome === 'running');
  return {
    outcome: failed.length ? 'failed' : running ? 'running' : latest.size ? 'passed' : 'none',
    running,
    failed,
  };
}

const RUNS = 30;

export async function readChecks(sdk: Sdk, conn: Conn): Promise<Part<Checks>> {
  const repos = await readRepos(sdk, conn);
  const got = await each(repos.items, 'the checks', async (r): Promise<Checks> => {
    const runs = await get(
      sdk,
      conn,
      `${pathOf(r.name)}/actions/runs?branch=${encodeURIComponent(r.branch)}&exclude_pull_requests=true&per_page=${RUNS}`,
      freshFor(r),
      runsOf,
    );
    return {
      repo: r.name,
      private: r.private,
      avatar: r.avatar,
      branch: r.branch,
      ...sumUp(runs),
      runs,
    };
  });
  return { items: got.items, notes: [...repos.notes, ...got.notes] };
}

// ── Pull requests ──────────────────────────────────────────────────────────────────────────

const PULLS = 50;
/** One request each: enough for a board, not for a company. */
const CHECKED = 25;

export async function readPulls(
  sdk: Sdk,
  conn: Conn,
  keep: (p: Pull) => boolean = () => true,
): Promise<Part<Pull>> {
  const [repos, me] = await Promise.all([
    readRepos(sdk, conn),
    // Whose review is asked for is a bonus.
    login(sdk, conn).catch(() => ''),
  ]);
  // The count holds issues too, but nothing open is nothing to ask.
  const active = repos.items.filter((r) => r.open > 0);
  const got = await each(active, 'the pull requests', (r) =>
    get(
      sdk,
      conn,
      `${pathOf(r.name)}/pulls?state=open&sort=updated&direction=desc&per_page=${PULLS}`,
      freshFor(r),
      (b) =>
        arr(b).map((p) => {
          const user = obj(p.user);
          return {
            sha: str(obj(p.head).sha),
            repo: r,
            reviewers: arr(p.requested_reviewers).map((u) => str(u.login)),
            pull: {
              repo: r.name,
              private: r.private,
              number: num(p.number),
              title: (str(p.title) ?? 'Untitled').slice(0, 300),
              author: (str(user.login) ?? 'someone').replace(/\[bot\]$/, ''),
              avatar: str(user.avatar_url),
              bot: user.type === 'Bot',
              draft: p.draft === true,
              createdAt: date(p.created_at),
              updatedAt: date(p.updated_at),
              url: link(p.html_url),
            },
          };
        }),
    ),
  );
  const pulls = got.items
    .flat()
    .map((x) => ({
      ...x,
      pull: {
        ...x.pull,
        forMe: !!me && x.reviewers.includes(me),
        checks: 'none' as Outcome,
        failed: [] as string[],
      },
    }))
    .filter((x) => keep(x.pull))
    .sort((a, b) => (b.pull.updatedAt ?? '').localeCompare(a.pull.updatedAt ?? ''));
  const items = await Promise.all(
    pulls.map(async ({ sha, repo, pull }, n): Promise<Pull> => {
      if (!sha || n >= CHECKED) return pull;
      try {
        const runs = await get(
          sdk,
          conn,
          `${pathOf(repo.name)}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=${RUNS}`,
          freshFor(repo),
          runsOf,
        );
        const { outcome, failed } = sumUp(runs);
        return { ...pull, checks: outcome, failed: [...new Set(failed.map((f) => f.workflow))] };
      } catch {
        // The pull request matters more than its checks.
        return pull;
      }
    }),
  );
  return { items, notes: [...repos.notes, ...got.notes] };
}

// ── Releases ───────────────────────────────────────────────────────────────────────────────

const releasesOf = (b: unknown) =>
  arr(b).flatMap((r) => {
    const publishedAt = date(r.published_at);
    const version = str(r.tag_name);
    if (r.draft === true || !publishedAt || !version) return [];
    const name = str(r.name);
    return [
      {
        id: num(r.id),
        version,
        name: name && name !== version ? name.slice(0, 200) : null,
        prerelease: r.prerelease === true,
        publishedAt,
        url: link(r.html_url),
      },
    ];
  });

/** The newest of each repository; with `prereleases`, that may be one. */
export async function readReleases(
  sdk: Sdk,
  conn: Conn,
  { followed = true, prereleases = false } = {},
): Promise<Part<Release>> {
  const repos = await readRepos(sdk, conn);
  const own = new Set(repos.items.map((r) => r.name.toLowerCase()));
  const others = (followed ? conn.follow : [])
    .filter((n) => !own.has(n.toLowerCase()))
    .map((name): Repo => ({
      name,
      private: false,
      branch: '',
      open: 0,
      pushedAt: null,
      // Not asked for themselves; GitHub also knows an owner's picture by name.
      avatar: `https://avatars.githubusercontent.com/${name.split('/')[0]}`,
    }));
  const got = await each([...repos.items, ...others], 'the releases', async (r) => {
    const list = await get(
      sdk,
      conn,
      `${pathOf(r.name)}/releases?per_page=10`,
      // A release comes with a tag, and that is a push.
      freshFor(r) === MINUTE ? 5 * MINUTE : 30 * MINUTE,
      releasesOf,
    );
    const [newest] = list
      .filter((x) => prereleases || !x.prerelease)
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
    if (!newest) return null;
    return {
      repo: r.name,
      private: r.private,
      followed: !own.has(r.name.toLowerCase()),
      avatar: r.avatar,
      ...newest,
    } satisfies Release;
  });
  return {
    items: got.items.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)),
    notes: [...repos.notes, ...got.notes],
  };
}

// ── Pictures ───────────────────────────────────────────────────────────────────────────────

const pictures = new Map<string, { until: number; data: Promise<string | null> }>();
const PICTURE_TYPES = /^image\/(png|jpeg|gif|webp)$/;

async function load(sdk: Sdk, url: string): Promise<string | null> {
  try {
    const res = await inTurn(() =>
      sdk.http.fetch(url, { encoding: 'base64', headers: { accept: 'image/*' } }),
    );
    const type = (res.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (!res.ok || !PICTURE_TYPES.test(type) || res.body.length > 40_000) return null;
    return /^[A-Za-z0-9+/]+=*$/.test(res.body) ? `data:${type};base64,${res.body}` : null;
  } catch {
    return null; // a picture is a bonus
  }
}

/** Small pictures as `data:` addresses, by the address they came from; late ones come next time. */
export async function picturesOf(
  sdk: Sdk,
  urls: (string | null)[],
): Promise<Record<string, string>> {
  const now = Date.now();
  for (const [k, v] of pictures) if (v.until < now) pictures.delete(k);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(r, 2_500, null)));
  const wanted = [...new Set(urls)]
    .filter((u) => u !== null)
    .filter((u) => u.startsWith('https://avatars.githubusercontent.com/'))
    .slice(0, 40);
  try {
    const got = await Promise.all(
      wanted.map(async (u) => {
        let p = pictures.get(u);
        if (!p) {
          p = {
            until: now + 24 * 60 * MINUTE,
            data: load(sdk, `${u}${u.includes('?') ? '&' : '?'}s=64`),
          };
          const entry = p;
          pictures.set(u, entry);
          void entry.data.then((d) => d ?? (entry.until = Date.now() + 10 * MINUTE));
        }
        return [u, await Promise.race([p.data, late])] as const;
      }),
    );
    return Object.fromEntries(got.filter((x): x is [string, string] => x[1] !== null));
  } finally {
    clearTimeout(timer);
  }
}
