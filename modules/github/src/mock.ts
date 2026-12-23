import {
  sumUp,
  type Checks,
  type Outcome,
  type Part,
  type Pull,
  type Release,
  type Run,
} from './github.ts';

/** Sample data for mock mode (module development and screenshots). */

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

const face = (color: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="${color}"/><circle cx="32" cy="25" r="11" fill="#fff" opacity=".85"/><path d="M10 64a22 22 0 0144 0" fill="#fff" opacity=".85"/></svg>`,
  )}`;
export const samplePictures: Record<string, string> = {
  alex: face('#7c5cff'),
  sam: face('#0ea5a4'),
  bot: face('#3b82f6'),
  tools: face('#e11d63'),
  media: face('#f59e0b'),
};

const run = (workflow: string, outcome: Outcome, hours: number, seconds: number): Run => ({
  workflow,
  key: workflow,
  title: 'Merge pull request #41',
  outcome,
  startedAt: ago(hours),
  seconds: outcome === 'running' ? null : seconds,
  url: 'https://github.com/example/dashboard/actions',
});

export function sampleChecks(): Part<Checks> {
  const repo = (name: string, avatar: string, runs: Run[], isPrivate = false): Checks => ({
    repo: name,
    private: isPrivate,
    avatar,
    branch: 'main',
    ...sumUp(runs),
    runs,
  });
  const many = (n: number, first: number, wrong: number[], base: number) =>
    Array.from({ length: n }, (_, i) =>
      run('CI', wrong.includes(i) ? 'failed' : 'passed', first + i * 7, base + ((i * 53) % 90)),
    );
  return {
    items: [
      repo('alex/dashboard', 'alex', [run('CI', 'running', 0.05, 0), ...many(22, 2, [6, 7], 240)]),
      repo('alex/backup-scripts', 'alex', many(14, 5, [0, 1], 60), true),
      repo('example-tools/firewall', 'tools', many(18, 11, [12], 420)),
      repo('alex/website', 'alex', many(9, 30, [], 45)),
    ],
    notes: [],
  };
}

export function samplePulls(): Part<Pull> {
  const pull = (
    repo: string,
    number: number,
    title: string,
    author: string,
    hours: number,
    checks: Outcome,
    over: Partial<Pull> = {},
  ): Pull => ({
    repo,
    private: false,
    number,
    title,
    author,
    avatar: author === 'dependabot' ? 'bot' : author,
    bot: author === 'dependabot',
    draft: false,
    createdAt: ago(hours),
    updatedAt: ago(hours / 2),
    forMe: false,
    url: `https://github.com/${repo}/pull/${number}`,
    checks,
    failed: checks === 'failed' ? ['CI'] : [],
    ...over,
  });
  return {
    items: [
      pull('alex/dashboard', 42, 'Show the weather for tomorrow', 'sam', 3, 'passed', {
        forMe: true,
      }),
      pull('alex/dashboard', 43, 'Redraw the sidebar on phones', 'alex', 1, 'running'),
      pull('example-tools/firewall', 118, 'Reject rules that overlap', 'sam', 26, 'failed'),
      pull('alex/website', 9, 'Bump vite from 8.0.4 to 8.1.0', 'dependabot', 50, 'passed'),
      pull('alex/backup-scripts', 7, 'Copy snapshots to the second NAS', 'alex', 90, 'none', {
        draft: true,
        private: true,
      }),
    ],
    notes: [],
  };
}

export function sampleReleases(): Part<Release> {
  let id = 0;
  const release = (
    repo: string,
    avatar: string,
    version: string,
    hours: number,
    over: Partial<Release> = {},
  ): Release => ({
    repo,
    private: false,
    followed: false,
    avatar,
    id: ++id,
    version,
    name: null,
    prerelease: false,
    publishedAt: ago(hours),
    url: `https://github.com/${repo}/releases`,
    ...over,
  });
  return {
    items: [
      release('alex/dashboard', 'alex', 'v2.4.0', 5, { name: 'Weather and phones' }),
      release('example-media/server', 'media', 'v10.11.2', 40, { followed: true }),
      release('example-tools/firewall', 'tools', '1.18.0', 24 * 9),
      release('example-media/photos', 'media', 'v3.0.1', 24 * 23, { followed: true }),
    ],
    notes: [],
  };
}
