import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import i18n from '../../../i18n/index.js';
import type { UpdateView, VersionInfo } from '../../updates.js';
import { AboutPage } from './AboutPage.js';
import { UpdatesPage } from './UpdatesPage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHA = '0123456789abcdef0123456789abcdef01234567';
const version: VersionInfo = {
  version: '0.0.0-dev',
  installType: 'local',
  sha: SHA,
  shortSha: '0123456',
  branch: 'main',
  commitDate: '2026-12-18T10:00:00Z',
  buildTime: '2026-12-18T10:05:00Z',
  repo: 'Soup9x/Colony',
  dirty: false,
  commitUrl: `https://github.com/Soup9x/Colony/commit/${SHA}`,
};
const base: UpdateView = {
  attemptAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  trigger: 'schedule',
  error: null,
  result: null,
  build: { ...version, sourceDir: '/home/me/colony-deploy', installDir: '/opt/colony' },
  command: 'cd /home/me/colony-deploy && git pull && ./deploy/install.sh --build --dir /opt/colony',
  intervalHours: 6,
  token: null,
  checking: false,
  updateAvailable: false,
};
const behind: UpdateView = {
  ...base,
  updateAvailable: true,
  result: {
    checkedAt: base.attemptAt!,
    updateAvailable: true,
    kind: 'commits',
    branch: 'main',
    status: 'behind',
    behindBy: 2,
    aheadBy: 0,
    latest: {
      sha: 'c'.repeat(40),
      title: 'Merge pull request #12 from Soup9x/gui-update-check',
      author: 'Dev',
      date: '2026-12-18T12:00:00Z',
      url: `https://github.com/Soup9x/Colony/commit/${'c'.repeat(40)}`,
    },
    commits: [
      {
        sha: 'c'.repeat(40),
        title: 'Merge pull request #12 from Soup9x/gui-update-check',
        author: 'Dev',
        date: '2026-12-18T12:00:00Z',
        url: 'https://github.com/Soup9x/Colony/commit/c',
      },
      {
        sha: 'b'.repeat(40),
        title: 'web: update badge',
        author: 'Dev',
        date: '2026-12-18T11:00:00Z',
        url: 'https://github.com/Soup9x/Colony/commit/b',
      },
    ],
    pullRequests: [
      {
        number: 12,
        title: 'Check for updates from the GUI',
        url: 'https://github.com/Soup9x/Colony/pull/12',
      },
    ],
  },
};

let root: Root | null = null;
const page = () => document.body.firstElementChild as HTMLElement;

function render(el: React.ReactElement, updates: UpdateView) {
  const qc = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  qc.setQueryData(['me'], { user: { id: '1', username: 'admin', role: 'admin' } });
  qc.setQueryData(['updates'], updates);
  qc.setQueryData(['version'], version);
  document.body.innerHTML = '<div></div>';
  root = createRoot(page());
  act(() =>
    root!.render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>{el}</MemoryRouter>
      </QueryClientProvider>,
    ),
  );
}

beforeAll(async () => {
  await i18n.changeLanguage('en');
  // Nothing here may reach the network: every query is seeded.
  vi.stubGlobal('fetch', () => Promise.reject(new Error('no network in this test')));
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

describe('Admin → Updates', () => {
  it('shows "N commits behind", the merged PRs, the commits and the exact upgrade command', () => {
    render(<UpdatesPage />, behind);
    const text = page().textContent!;
    expect(text).toContain('2 commits behind');
    expect(text).toContain('Last checked');
    expect(text).toContain('#12 Check for updates from the GUI');
    expect(text).toContain('web: update badge');
    const commands = [...page().querySelectorAll('pre.command-block')].map((p) => p.textContent);
    expect(commands[1]).toBe(
      'cd /home/me/colony-deploy && git pull && ./deploy/install.sh --build --dir /opt/colony',
    );
    expect(commands[0]).toContain('pg_dumpall');
    expect(text).toContain('Back up the database first');
    // The running commit links to GitHub.
    expect(page().querySelector(`a[href="${version.commitUrl}"]`)?.textContent).toBe('0123456');
  });

  it('says it is up to date', () => {
    render(<UpdatesPage />, {
      ...base,
      result: {
        ...behind.result!,
        updateAvailable: false,
        behindBy: 0,
        status: 'identical',
        commits: [],
      },
    });
    expect(page().textContent).toContain('Up to date');
    expect(page().textContent).not.toContain('What’s new');
  });

  it('explains a missing or rejected token instead of a generic error', () => {
    render(<UpdatesPage />, { ...base, error: { code: 'repo_not_found', detail: 'Not Found' } });
    expect(page().textContent).toContain(
      'GitHub doesn’t show Soup9x/Colony without a token: it’s private (or the name is wrong). Add a GitHub token below.',
    );
    act(() => root?.unmount());
    render(<UpdatesPage />, {
      ...behind,
      token: 'saved',
      error: { code: 'token_invalid', detail: 'Bad credentials' },
    });
    const text = page().textContent!;
    expect(text).toContain('GitHub rejected the token: it’s wrong, expired or revoked.');
    // The last good answer stays, marked as such.
    expect(text).toContain('Showing what the last successful check found');
    expect(text).toContain('2 commits behind');
    expect(page().querySelector<HTMLInputElement>('#update-token')!.placeholder).toContain(
      'A token is saved',
    );
  });
});

describe('Admin → About', () => {
  it('shows the embedded build info', () => {
    render(<AboutPage />, base);
    const text = page().textContent!;
    expect(text).toContain(SHA);
    expect(text).toContain('Built from a clone (install.sh --build)');
    expect(text).toContain('/home/me/colony-deploy');
    expect(text).toContain('/opt/colony');
  });
});
