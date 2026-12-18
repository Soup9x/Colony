import semver from 'semver';

/** The default repository for update checks when the build didn't record one. */
export const DEFAULT_REPO = 'Soup9x/Colony';

/**
 * How this Colony was installed, which decides what "an update" is:
 * - `local`: built from a clone by `install.sh --build`: compare the commit with its branch.
 * - `release`: a published image (GHCR): compare the version with the latest GitHub Release.
 * - `dev`: running from source (`./dev`); compared like a local build if it knows its commit.
 */
export type InstallType = 'local' | 'release' | 'dev';

export interface BuildInfo {
  version: string;
  installType: InstallType;
  /** Full commit SHA, when known. */
  sha: string | null;
  branch: string | null;
  /** ISO times. */
  commitDate: string | null;
  buildTime: string | null;
  /** `owner/name` on GitHub. */
  repo: string;
  /** Built with uncommitted changes to tracked files. */
  dirty: boolean;
  /** Host folders (local builds): the clone it was built from and the install folder. */
  sourceDir: string | null;
  installDir: string | null;
}

const SHA = /^[0-9a-f]{40}$/;
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
// A git branch name without anything a URL path or shell would trip over.
const BRANCH = /^(?!-)[A-Za-z0-9._/-]{1,200}$/;
// Absolute host paths, as printed in the upgrade command.
const PATH = /^\/[^\0\n\r]{0,500}$/;

const pick = (v: string | undefined, re: RegExp) => (v && re.test(v) ? v : null);
const isoTime = (v: string | undefined) => (v && !Number.isNaN(Date.parse(v)) ? v : null);

/**
 * Reads the build info the image was built with (deploy/Dockerfile `COLONY_BUILD_*`). It's
 * information, not configuration: anything malformed is left out rather than refusing to start.
 */
export function readBuildInfo(env: NodeJS.ProcessEnv, version: string): BuildInfo {
  const local = env.COLONY_LOCAL_BUILD === '1';
  const v = semver.valid(version);
  const installType: InstallType = local
    ? 'local'
    : v && !version.startsWith('0.0.0-')
      ? 'release'
      : 'dev';
  return {
    version,
    installType,
    sha: pick(env.COLONY_BUILD_SHA, SHA),
    branch: env.COLONY_BUILD_BRANCH === 'HEAD' ? null : pick(env.COLONY_BUILD_BRANCH, BRANCH),
    commitDate: isoTime(env.COLONY_BUILD_COMMIT_DATE),
    buildTime: isoTime(env.COLONY_BUILD_TIME),
    repo: pick(env.COLONY_BUILD_REPO, REPO) ?? DEFAULT_REPO,
    dirty: env.COLONY_BUILD_DIRTY === '1',
    sourceDir: pick(env.COLONY_BUILD_SOURCE_DIR, PATH),
    installDir: pick(env.COLONY_BUILD_INSTALL_DIR, PATH) ?? pick(env.COLONY_INSTALL_DIR, PATH),
  };
}

/** POSIX shell quoting, only when needed: `/opt/colony` stays as is. */
export function shellQuote(s: string): string {
  return /^[A-Za-z0-9_./=:@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The command that upgrades this install, as the admin runs it on the host. */
export function upgradeCommand(b: BuildInfo, latestVersion?: string | null): string {
  if (b.installType === 'release') {
    // .env pins the exact version (install.sh): an upgrade changes that one line first.
    const v =
      latestVersion && /^[0-9]+\.[0-9]+\.[0-9]+$/.test(latestVersion)
        ? latestVersion
        : '<new version>';
    return (
      `cd ${shellQuote(b.installDir ?? '/opt/colony')} && ` +
      `sed -i 's/^COLONY_VERSION=.*/COLONY_VERSION=${v}/' .env && ` +
      `docker compose pull && docker compose up -d`
    );
  }
  const src = b.sourceDir ? shellQuote(b.sourceDir) : '<your clone>';
  const dir = b.installDir ? shellQuote(b.installDir) : '<install folder>';
  return `cd ${src} && git pull && ./deploy/install.sh --build --dir ${dir}`;
}

/** The commit's page on GitHub. */
export const commitUrl = (b: Pick<BuildInfo, 'repo' | 'sha'>) =>
  b.sha ? `https://github.com/${b.repo}/commit/${b.sha}` : null;
