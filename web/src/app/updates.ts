import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { get } from './api.js';
import { useMe } from './auth.js';

/** Builds from a clone (and dev runs) carry no release number: `0.0.0-dev`. */
export const isDevVersion = (v: string | null | undefined): boolean => !!v && v.endsWith('-dev');

/**
 * What to call this Colony's version on screen: the release number, or for a build from a
 * clone the date of the commit it was built from (the commit itself shows next to it).
 */
export function versionLabel(
  v: Pick<VersionInfo, 'version' | 'commitDate'>,
  t: TFunction,
  date: (d: string) => string,
): string {
  if (!isDevVersion(v.version)) return v.version;
  return v.commitDate ? t('about.buildOf', { date: date(v.commitDate) }) : t('about.devBuild');
}

/**
 * An agent's version. Agents built from a clone are numbered `0.0.0-dev.<n>` (n grows when
 * the agent's code changes): shown as "Build n". A plain `0.0.0-dev` is a build from before
 * that, or an unsigned one, which can't update itself.
 */
export function agentVersion(v: string | null | undefined, t: TFunction): string {
  if (!v) return '—';
  const build = /^0\.0\.0-dev\.(\d+)$/.exec(v);
  if (build) return t('agents.build', { number: build[1] });
  return isDevVersion(v) ? t('agents.devBuild') : v;
}

/** GET /version: what this Colony was built from (every signed-in user). */
export interface VersionInfo {
  version: string;
  installType: 'local' | 'release' | 'dev';
  sha: string | null;
  shortSha: string | null;
  branch: string | null;
  commitDate: string | null;
  buildTime: string | null;
  repo: string;
  dirty: boolean;
  commitUrl: string | null;
}

export type UpdateErrorCode =
  | 'no_build_info'
  | 'repo_not_found'
  | 'token_invalid'
  | 'token_no_access'
  | 'commit_unknown'
  | 'branch_unknown'
  | 'no_releases'
  | 'rate_limited'
  | 'offline'
  | 'github_error';

export interface CommitLine {
  sha: string;
  title: string;
  author: string | null;
  date: string | null;
  url: string;
}

export interface Release {
  tag: string;
  name: string | null;
  notes: string;
  url: string;
  publishedAt: string | null;
}

export interface UpdateStep {
  at: string;
  state: string;
  message: string;
}

/** "Update now" (core/src/updates/installer.ts). */
export interface InstallView {
  available: boolean;
  reason:
    | 'not_release'
    | 'not_configured'
    | 'unreachable'
    | 'no_update'
    | 'busy'
    | 'source_unknown'
    | 'not_main'
    | 'dirty'
    | 'diverged'
    | null;
  detail: string | null;
  updaterVersion: string | null;
  job: {
    id: string;
    /** `source`: a build from a clone; from/target are commits. */
    kind?: 'release' | 'source';
    from: string;
    target: string;
    state: 'backing-up' | 'installing';
    startedAt: string;
    backup: string | null;
    steps: UpdateStep[];
  } | null;
  last: {
    id: string;
    kind?: 'release' | 'source';
    /** source: what the new commits brought (merged pull requests, else commits). */
    changes?: { title: string; url: string }[];
    from: string;
    target: string;
    result: 'updated' | 'rolled-back' | 'failed';
    error: string | null;
    logs: string | null;
    backup: string | null;
    release: Release | null;
    steps: UpdateStep[];
    startedAt: string;
    finishedAt: string;
    seen: boolean;
  } | null;
}

/** GET /updates (admins). */
export interface UpdateView {
  attemptAt: string | null;
  trigger: 'schedule' | 'manual' | 'token' | 'start' | null;
  error: { code: UpdateErrorCode; detail?: string; retryAt?: string } | null;
  result: {
    checkedAt: string;
    updateAvailable: boolean;
    kind: 'commits' | 'release';
    branch?: string;
    status?: 'identical' | 'behind' | 'ahead' | 'diverged';
    behindBy?: number;
    aheadBy?: number;
    latest?: CommitLine;
    commits?: CommitLine[];
    pullRequests?: { number: number; title: string; url: string }[];
    latestVersion?: string;
    release?: Release;
  } | null;
  build: VersionInfo & { sourceDir: string | null; installDir: string | null };
  command: string;
  intervalHours: number;
  token: 'saved' | 'env' | null;
  checking: boolean;
  updateAvailable: boolean;
  install: InstallView;
}

export const useVersion = () =>
  useQuery({
    queryKey: ['version'],
    queryFn: () => get<VersionInfo>('/version'),
    staleTime: Infinity,
  });

/** Admins only (the query doesn't run for others). */
export function useUpdates() {
  const me = useMe();
  return useQuery({
    queryKey: ['updates'],
    queryFn: () => get<UpdateView>('/updates'),
    enabled: me.data?.user.role === 'admin',
    // The server checks on its own schedule; this only picks up its answer. During an update,
    // every 2 s, also while Colony restarts and doesn't answer (the last answer stays).
    refetchInterval: (q) => (q.state.data?.install.job ? 2000 : 10 * 60_000),
    retry: (n) => n < 2,
  });
}
