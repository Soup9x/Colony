import { useQuery } from '@tanstack/react-query';
import { get } from './api.js';
import { useMe } from './auth.js';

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
    release?: {
      tag: string;
      name: string | null;
      notes: string;
      url: string;
      publishedAt: string | null;
    };
  } | null;
  build: VersionInfo & { sourceDir: string | null; installDir: string | null };
  command: string;
  intervalHours: number;
  token: 'saved' | 'env' | null;
  checking: boolean;
  updateAvailable: boolean;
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
    // The server checks on its own schedule; this only picks up its answer.
    refetchInterval: 10 * 60_000,
  });
}
