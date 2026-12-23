import {
  defineModule,
  type AttentionItem,
  type Sdk,
  type Status,
  type WidgetContext,
} from '@colony/sdk';
import {
  connOf,
  forget,
  GithubError,
  picturesOf,
  readChecks,
  readPulls,
  readReleases,
  readRepos,
  type Checks,
  type Conn,
  type Outcome,
  type Part,
  type Pull,
  type Release,
  type Run,
} from './github.ts';
import { sampleChecks, samplePictures, samplePulls, sampleReleases } from './mock.ts';

/**
 * GitHub: pull requests, checks and releases of one account. Boards ask when they refresh.
 * Colony's own check of the integration, every five minutes, also reports each repository's
 * checks as a status and each new release as an event, so alert rules work with no board open.
 */

/** By the address of the picture. */
type Pictures = Record<string, string>;

export interface OverviewData {
  /** Repositories with checks, by how those went. */
  checks: { passed: number; failed: number; running: number };
  pulls: { open: number; failed: number; forMe: number };
  release: Release | null;
  problems: {
    repo: string;
    branch: string;
    workflow: string;
    at: string | null;
    url: string | null;
  }[];
  notes: string[];
  pictures: Pictures;
}

export interface PullsData {
  pulls: Pull[];
  notes: string[];
  pictures: Pictures;
}

export type CheckRow = Omit<Checks, 'runs' | 'failed'> & {
  failed: Pick<Run, 'workflow' | 'title' | 'startedAt' | 'url'>[];
  /** Oldest first, for the bars. */
  runs: Omit<Run, 'key'>[];
};

export interface ChecksData {
  repos: CheckRow[];
  /** The widget is set to leave out the others. */
  onlyFailed: boolean;
  notes: string[];
  pictures: Pictures;
}

export interface ReleasesData {
  releases: Release[];
  notes: string[];
  pictures: Pictures;
}

type Options = Record<string, unknown>;

/** What the options leave out isn't sent either: visitors of a public board get the data as is. */
const shown =
  (options: Options) =>
  (x: { repo: string; private: boolean }): boolean => {
    const only = typeof options.repository === 'string' ? options.repository.trim() : '';
    return (
      (options.private !== false || !x.private) &&
      (!only || x.repo.toLowerCase() === only.toLowerCase())
    );
  };

/** A note names repositories, which may be private ones. */
const notesFor = (options: Options, notes: string[]) =>
  options.private === false ? [] : [...new Set(notes)];

const RANK: Record<Outcome, number> = { failed: 0, running: 1, passed: 2, none: 3 };

// ── Widgets ────────────────────────────────────────────────────────────────────────────────

function overviewOf(
  checks: Part<Checks>,
  pulls: Part<Pull>,
  releases: Part<Release>,
  options: Options,
): Omit<OverviewData, 'pictures'> {
  const repos = checks.items.filter(shown(options)).filter((c) => c.outcome !== 'none');
  const open = pulls.items.filter(shown(options));
  const count = (o: Outcome) => repos.filter((c) => c.outcome === o).length;
  return {
    checks: { passed: count('passed'), failed: count('failed'), running: count('running') },
    pulls: {
      open: open.length,
      failed: open.filter((p) => p.checks === 'failed').length,
      forMe: open.filter((p) => p.forMe).length,
    },
    release: releases.items.find(shown(options)) ?? null,
    problems: repos.flatMap((c) =>
      c.failed.map((f) => ({
        repo: c.repo,
        branch: c.branch,
        workflow: f.workflow,
        at: f.startedAt,
        url: f.url,
      })),
    ),
    notes: notesFor(options, [...checks.notes, ...pulls.notes, ...releases.notes]),
  };
}

const wantsPull = (options: Options) => (p: Pull) =>
  shown(options)(p) && (options.drafts !== false || !p.draft) && (options.bots !== false || !p.bot);

const BARS = 24;

function checksOf(all: Part<Checks>, options: Options): Omit<ChecksData, 'pictures'> {
  return {
    repos: all.items
      .filter(shown(options))
      .filter((c) => c.runs.length && (options.failing !== true || c.outcome === 'failed'))
      .sort(
        (a, b) =>
          RANK[a.outcome] - RANK[b.outcome] ||
          (b.runs[0]?.startedAt ?? '').localeCompare(a.runs[0]?.startedAt ?? ''),
      )
      .map((c) => ({
        ...c,
        failed: c.failed.map(({ workflow, title, startedAt, url }) => ({
          workflow,
          title,
          startedAt,
          url,
        })),
        runs: c.runs
          .slice(0, BARS)
          .reverse()
          .map(({ key: _key, ...r }) => r),
      })),
    onlyFailed: options.failing === true,
    notes: notesFor(options, all.notes),
  };
}

const wantsRelease = (options: Options) => (r: Release) =>
  shown(options)(r) &&
  (options.show !== 'own' || !r.followed) &&
  (options.show !== 'followed' || r.followed);

function connFor(ctx: WidgetContext): Conn {
  const i = ctx.integration;
  if (!i) throw new GithubError('Choose a GitHub integration for this widget.');
  return connOf(i.config, i.secrets);
}

// ── Statuses and events ────────────────────────────────────────────────────────────────────

const subjectOf = (repo: string) => `github:${repo}`;
const failedText = (c: Checks) =>
  `${[...new Set(c.failed.map((f) => f.workflow))].join(', ')} failed on ${c.repo} (${c.branch})`;

/** Subjects reported, and when last. One not seen for a while was removed: nobody watches it. */
const seen = new Map<string, number>();
const GONE_MS = 20 * 60_000;

async function report(sdk: Sdk, checks: Checks[]) {
  const before = seen.size;
  for (const c of checks) {
    if (c.outcome === 'none') continue;
    const subject = subjectOf(c.repo);
    // One that runs again keeps what is known: it says so when it's done.
    await sdk.status.set(
      c.failed.length
        ? { subject, state: 'degraded', reason: `${failedText(c)}.`.slice(0, 500) }
        : { subject, state: 'up' },
    );
    seen.set(subject, Date.now());
  }
  if (seen.size !== before) await sdk.kv.set('subjects', [...seen.keys()]);
}

async function sweep(sdk: Sdk) {
  const gone = [...seen].filter(([, at]) => Date.now() - at > GONE_MS).map(([s]) => s);
  if (!gone.length) return;
  for (const subject of gone) {
    await sdk.status.set({ subject, state: 'unknown' });
    seen.delete(subject);
  }
  await sdk.kv.set('subjects', [...seen.keys()]);
}

interface Announced {
  /** When Colony started to look. */
  since: string;
  /** The newest release known of each repository, by when it was published. */
  newest: Record<string, string>;
}
const DAY = 86_400_000;

/** One at a time: two integrations may know the same repository. */
let announcing: Promise<void> = Promise.resolve();
function announce(sdk: Sdk, releases: Release[]) {
  const mine = announcing.then(() => announceNow(sdk, releases));
  announcing = mine.catch(() => {});
  return mine;
}

/** An event for each release that wasn't there before. */
async function announceNow(sdk: Sdk, releases: Release[]) {
  const was = await sdk.kv.get<Announced>('releases');
  const now: Announced = {
    since: was?.since ?? new Date().toISOString(),
    newest: { ...was?.newest },
  };
  const fresh = releases.filter((r) => {
    const known = now.newest[r.repo];
    if (known !== undefined && r.publishedAt <= known) return false;
    now.newest[r.repo] = r.publishedAt;
    if (!was) return false;
    // A repository's very first release counts, but not the last one of a project just added.
    return (
      known !== undefined ||
      (r.publishedAt > now.since && Date.now() - Date.parse(r.publishedAt) < DAY)
    );
  });
  if (!was || JSON.stringify(was.newest) !== JSON.stringify(now.newest))
    await sdk.kv.set('releases', { ...now });
  for (const r of fresh)
    await sdk.events.publish(
      'release.published',
      {
        repository: r.repo,
        version: r.version,
        prerelease: r.prerelease,
        ...(r.url ? { url: r.url } : {}),
      },
      { subject: subjectOf(r.repo) },
    );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default defineModule({
  async onEnable(sdk) {
    forget();
    seen.clear();
    for (const s of (await sdk.kv.get<string[]>('subjects')) ?? []) seen.set(s, Date.now());
    sdk.schedule.every('5m', () => sweep(sdk), { name: 'Forget what was removed' });
  },
  onDisable: forget,

  async attention({ sdk, integrations }) {
    // One that is down is listed by Colony itself.
    const up = integrations.filter((i) => i.status?.state !== 'down');
    const all = await Promise.all(up.map((i) => readChecks(sdk, connOf(i.config, i.secrets))));
    const items = new Map<string, AttentionItem>();
    for (const c of all.flatMap((a) => a.items)) {
      const [first] = c.failed;
      if (!first) continue;
      items.set(c.repo, {
        key: subjectOf(c.repo),
        subject: subjectOf(c.repo),
        title: failedText(c).slice(0, 200),
        severity: 'warning',
        ...(first.title ? { detail: first.title } : {}),
        ...(first.startedAt ? { since: first.startedAt } : {}),
        ...(first.url ? { href: first.url } : {}),
      });
    }
    return [...items.values()];
  },

  integrations: {
    account: {
      async test(config, secrets, { sdk }): Promise<Status> {
        try {
          const conn = connOf(config, secrets);
          const repos = await readRepos(sdk, conn);
          if (!repos.items.length && !conn.follow.length)
            return {
              state: 'down',
              reason:
                repos.notes[0] ?? 'The token sees no repositories. Give it access to some of them.',
            };
          const [checks, pulls, releases] = await Promise.all([
            readChecks(sdk, conn),
            readPulls(sdk, conn),
            readReleases(sdk, conn, { prereleases: true }),
          ]);
          await report(sdk, checks.items);
          await announce(sdk, releases.items);
          const notes = new Set([...checks.notes, ...pulls.notes, ...releases.notes]);
          return {
            state: 'up',
            reason: [
              `Reads ${plural(repos.items.length, 'repository', 'repositories')} with ${plural(pulls.items.length, 'open pull request')}.`,
              ...notes,
            ]
              .join(' ')
              .slice(0, 500),
          };
        } catch (err) {
          return { state: 'down', reason: err instanceof Error ? err.message : String(err) };
        }
      },
    },
  },

  widgets: {
    async overview(options, ctx): Promise<OverviewData> {
      const conn = connFor(ctx);
      const [checks, pulls, releases] = await Promise.all([
        readChecks(ctx.sdk, conn),
        readPulls(ctx.sdk, conn),
        readReleases(ctx.sdk, conn, { followed: false }),
      ]);
      const data = overviewOf(checks, pulls, releases, options);
      return { ...data, pictures: await picturesOf(ctx.sdk, [data.release?.avatar ?? null]) };
    },
    async pulls(options, ctx): Promise<PullsData> {
      const { items, notes } = await readPulls(ctx.sdk, connFor(ctx), wantsPull(options));
      return {
        pulls: items,
        notes: notesFor(options, notes),
        pictures: await picturesOf(
          ctx.sdk,
          items.map((p) => p.avatar),
        ),
      };
    },
    async checks(options, ctx): Promise<ChecksData> {
      const data = checksOf(await readChecks(ctx.sdk, connFor(ctx)), options);
      return {
        ...data,
        pictures: await picturesOf(
          ctx.sdk,
          data.repos.map((c) => c.avatar),
        ),
      };
    },
    async releases(options, ctx): Promise<ReleasesData> {
      const { items, notes } = await readReleases(ctx.sdk, connFor(ctx), {
        followed: options.show !== 'own',
        prereleases: options.prereleases === true,
      });
      const releases = items.filter(wantsRelease(options));
      return {
        releases,
        notes: notesFor(options, notes),
        pictures: await picturesOf(
          ctx.sdk,
          releases.map((r) => r.avatar),
        ),
      };
    },
  },

  mock: {
    widgets: {
      overview: (options) => ({
        ...overviewOf(sampleChecks(), samplePulls(), sampleReleases(), options ?? {}),
        pictures: samplePictures,
      }),
      pulls: (options) => ({
        pulls: samplePulls().items.filter(wantsPull(options ?? {})),
        notes: [],
        pictures: samplePictures,
      }),
      checks: (options) => ({
        ...checksOf(sampleChecks(), options ?? {}),
        pictures: samplePictures,
      }),
      releases: (options) => ({
        releases: sampleReleases().items.filter(wantsRelease(options ?? {})),
        notes: [],
        pictures: samplePictures,
      }),
    },
  },
});
