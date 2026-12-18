/**
 * The two GitHub REST calls the update check makes (both need only "Contents: read" on the
 * repository for a fine-grained token), and the reasons a check can fail, as codes the UI
 * explains in words (i18n `updates.error.<code>`).
 */

export type CheckErrorCode =
  /** No commit or version recorded at build time: nothing to compare. */
  | 'no_build_info'
  /** The repository isn't visible without a token (private, or misspelled). */
  | 'repo_not_found'
  /** GitHub rejected the token (wrong, expired or revoked). */
  | 'token_invalid'
  /** The token works but can't read this repository. */
  | 'token_no_access'
  /** The build's commit or branch isn't on GitHub (local commits, or a branch not pushed). */
  | 'commit_unknown'
  | 'branch_unknown'
  /** Release installs: the repository has no releases yet. */
  | 'no_releases'
  | 'rate_limited'
  /** No answer from GitHub: offline, DNS, firewall or timeout. */
  | 'offline'
  | 'github_error';

export interface CheckError {
  code: CheckErrorCode;
  /** Extra detail for people (GitHub's message, the network error). */
  detail?: string;
  /** rate_limited: when GitHub accepts requests again (ISO). */
  retryAt?: string;
}

export class GitHubError extends Error {
  constructor(readonly error: CheckError) {
    super(error.detail ?? error.code);
  }
}

export interface GitHubCommit {
  sha: string;
  message: string;
  author: string | null;
  date: string | null;
}

export interface Comparison {
  /** identical | behind (an update) | ahead (local commits) | diverged. */
  status: string;
  /** Commits on the branch that this build doesn't have. */
  behindBy: number;
  /** Commits in this build that aren't on the branch. */
  aheadBy: number;
  /** The branch's newest commit. */
  latest: GitHubCommit;
  /** Newest first, at most 250 (GitHub's limit without paging). */
  commits: GitHubCommit[];
}

export interface Release {
  tag: string;
  name: string | null;
  notes: string;
  url: string;
  publishedAt: string | null;
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

interface RawCommit {
  sha: string;
  commit: { message: string; author?: { name?: string; date?: string } | null };
}

const toCommit = (c: RawCommit): GitHubCommit => ({
  sha: c.sha,
  message: c.commit.message.slice(0, 2000),
  author: c.commit.author?.name ?? null,
  date: c.commit.author?.date ?? null,
});

export class GitHubClient {
  constructor(
    private readonly opts: {
      apiUrl: string;
      token: string | null;
      fetch?: FetchFn;
      timeoutMs?: number;
    },
  ) {}

  private async get<T>(path: string): Promise<T> {
    const headers: Record<string, string> = {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'colony-update-check',
    };
    if (this.opts.token) headers.authorization = `Bearer ${this.opts.token}`;
    let res: Response;
    try {
      res = await (this.opts.fetch ?? fetch)(`${this.opts.apiUrl}${path}`, {
        headers,
        signal: AbortSignal.timeout(this.opts.timeoutMs ?? 20_000),
      });
    } catch (err) {
      const e = err as Error & { cause?: { code?: string; message?: string } };
      const detail = e.cause?.code ?? e.cause?.message ?? e.message;
      throw new GitHubError({ code: 'offline', detail: String(detail).slice(0, 300) });
    }
    if (res.ok) return (await res.json()) as T;
    throw await this.failure(res);
  }

  private async failure(res: Response): Promise<GitHubError> {
    let message = '';
    try {
      message = String(((await res.json()) as { message?: unknown }).message ?? '');
    } catch {
      /* not JSON */
    }
    const detail = message.slice(0, 300) || `HTTP ${res.status}`;
    const remaining = res.headers.get('x-ratelimit-remaining');
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    const retryAfter = Number(res.headers.get('retry-after'));
    if (
      res.status === 429 ||
      (res.status === 403 && (remaining === '0' || /rate limit/i.test(message)))
    ) {
      const retryAt =
        reset > 0
          ? new Date(reset * 1000).toISOString()
          : retryAfter > 0
            ? new Date(Date.now() + retryAfter * 1000).toISOString()
            : undefined;
      return new GitHubError({
        code: 'rate_limited',
        detail,
        ...(retryAt ? { retryAt } : {}),
      });
    }
    if (res.status === 401) return new GitHubError({ code: 'token_invalid', detail });
    if (res.status === 403) {
      return new GitHubError({
        code: this.opts.token ? 'token_no_access' : 'github_error',
        detail,
      });
    }
    if (res.status === 404) return new GitHubError({ code: 'repo_not_found', detail });
    return new GitHubError({ code: 'github_error', detail });
  }

  /**
   * A 404 from a repository path means "no such repo, or you can't see it" for the whole
   * repo, but "no such commit/ref" inside one you can see. Ask for the repo to tell them apart.
   */
  private async explain404(repo: string, err: GitHubError, inside: CheckError): Promise<never> {
    if (err.error.code !== 'repo_not_found') throw err;
    try {
      await this.get(`/repos/${repo}`);
    } catch (e) {
      if (e instanceof GitHubError && e.error.code === 'repo_not_found' && this.opts.token) {
        throw new GitHubError({ code: 'token_no_access', detail: e.error.detail });
      }
      throw e;
    }
    throw new GitHubError(inside);
  }

  /** How `sha` compares with the tip of `branch`. */
  async compare(repo: string, sha: string, branch: string): Promise<Comparison> {
    type Raw = {
      status: string;
      ahead_by: number;
      behind_by: number;
      base_commit: RawCommit;
      merge_base_commit: RawCommit;
      commits: RawCommit[];
    };
    let raw: Raw;
    try {
      raw = await this.get<Raw>(
        `/repos/${repo}/compare/${sha}...${branch.split('/').map(encodeURIComponent).join('/')}`,
      );
    } catch (err) {
      if (!(err instanceof GitHubError) || err.error.code !== 'repo_not_found') throw err;
      // Which of the two GitHub can't find: the branch, or this build's commit.
      const branchKnown = await this.get(
        `/repos/${repo}/branches/${encodeURIComponent(branch)}`,
      ).then(
        () => true,
        () => false,
      );
      return this.explain404(repo, err, {
        code: branchKnown ? 'commit_unknown' : 'branch_unknown',
        detail: branchKnown ? sha.slice(0, 12) : branch,
      });
    }
    // In GitHub's terms the branch is "ahead" of this build by the commits we lack.
    const commits = raw.commits.map(toCommit).reverse();
    return {
      status: raw.status === 'ahead' ? 'behind' : raw.status === 'behind' ? 'ahead' : raw.status,
      behindBy: raw.ahead_by,
      aheadBy: raw.behind_by,
      // No newer commits: the tip is this build (identical), or where it left the branch.
      latest:
        commits[0] ?? toCommit(raw.status === 'behind' ? raw.merge_base_commit : raw.base_commit),
      commits,
    };
  }

  /** The newest published release. */
  async latestRelease(repo: string): Promise<Release> {
    type Raw = {
      tag_name: string;
      name: string | null;
      body: string | null;
      html_url: string;
      published_at: string | null;
    };
    let raw: Raw;
    try {
      raw = await this.get<Raw>(`/repos/${repo}/releases/latest`);
    } catch (err) {
      if (!(err instanceof GitHubError)) throw err;
      return this.explain404(repo, err, { code: 'no_releases' });
    }
    return {
      tag: raw.tag_name,
      name: raw.name,
      notes: (raw.body ?? '').slice(0, 20_000),
      url: raw.html_url,
      publishedAt: raw.published_at,
    };
  }
}

/**
 * Pull requests merged since this build, read from the commit messages: GitHub's merge commits
 * ("Merge pull request #12 from owner/branch" + title) and squash merges ("Title (#12)").
 * Reading messages needs no extra token permission (the PR API would need "Pull requests").
 */
export function mergedPullRequests(commits: GitHubCommit[]): { number: number; title: string }[] {
  const out: { number: number; title: string }[] = [];
  const seen = new Set<number>();
  for (const c of commits) {
    const [first = '', ...rest] = c.message.split('\n');
    const merge = /^Merge pull request #(\d+) from \S+/.exec(first);
    const squash = /^(.+) \(#(\d+)\)$/.exec(first);
    const number = merge ? Number(merge[1]) : squash ? Number(squash[2]) : null;
    if (number == null || seen.has(number)) continue;
    seen.add(number);
    const title = merge ? (rest.find((l) => l.trim())?.trim() ?? first) : squash![1]!;
    out.push({ number, title: title.slice(0, 300) });
  }
  return out;
}
