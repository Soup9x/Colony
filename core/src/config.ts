import { isIP } from 'node:net';
import { z } from 'zod';
import { readBuildInfo, type BuildInfo } from './updates/buildInfo.js';
import { CORE_VERSION } from './version.js';

/**
 * Runtime configuration, read once from environment variables.
 * Everything has a safe default so the manual Compose path works without a .env file.
 */
const bool = z
  .enum(['1', '0', 'true', 'false', 'yes', 'no', ''])
  .transform((v) => v === '1' || v === 'true' || v === 'yes');

/**
 * Whose X-Forwarded-* headers count: nobody (0), whoever connects (1), or only the listed
 * proxies ("172.18.0.5, 10.0.0.0/8"). The list is the safe choice when Colony's port can be
 * reached without going through the proxy: with 1, such a client can claim any address.
 */
const trustProxy = z.string().transform((raw, ctx): boolean | string => {
  const v = raw.trim().toLowerCase();
  if (['', '0', 'false', 'no'].includes(v)) return false;
  if (['1', 'true', 'yes'].includes(v)) return true;
  const parts = v.split(',').map((p) => p.trim());
  const ok = parts.every((p) => {
    const [addr = '', bits, ...rest] = p.split('/');
    const family = isIP(addr);
    if (!family || rest.length) return false;
    if (bits === undefined) return true;
    return /^\d{1,3}$/.test(bits) && Number(bits) <= (family === 4 ? 32 : 128);
  });
  if (!ok) {
    ctx.addIssue({
      code: 'custom',
      message: 'Use 0, 1, or a comma-separated list of proxy addresses (IP or CIDR).',
    });
    return z.NEVER;
  }
  return parts.join(',');
});

const EnvSchema = z.object({
  /** Full connection URL. Overrides the COLONY_DB_* parts when set. */
  COLONY_DATABASE_URL: z.string().url().optional(),
  COLONY_DB_HOST: z.string().default('db'),
  COLONY_DB_PORT: z.coerce.number().int().default(5432),
  COLONY_DB_USER: z.string().default('colony'),
  /** Internal-only default: the database is never published outside the Compose network. */
  COLONY_DB_PASSWORD: z.string().default('colony-internal'),
  COLONY_DB_NAME: z.string().default('colony'),
  /** Port the core listens on inside the container. The host port is mapped by Compose. */
  COLONY_LISTEN_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  COLONY_LISTEN_HOST: z.string().default('0.0.0.0'),
  COLONY_DATA_DIR: z.string().default('/data'),
  /** Base64 32-byte key. When unset, one is generated into <data>/secrets/master.key. */
  COLONY_MASTER_KEY: z.string().optional(),
  COLONY_SAFE_MODE: bool.default(false),
  /** Honor X-Forwarded-* headers (set when running behind a reverse proxy). */
  COLONY_TRUST_PROXY: trustProxy.default(false),
  COLONY_LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
  /** Directory containing built web assets (index.html). Unset in dev. */
  COLONY_WEB_DIR: z.string().optional(),
  /** Folder with the bundled registry.json and official module zips (in the image: /app/registry). */
  COLONY_REGISTRY_DIR: z.string().optional(),
  /**
   * The module marketplace: a signed catalog (https), the project's own by default. A mirror
   * must serve the same signed file. `off`: only the bundled modules, and nothing is fetched.
   */
  COLONY_REGISTRY_URL: z
    .union([z.literal('off'), z.string().url().startsWith('https://')])
    .default('https://raw.githubusercontent.com/Soup9x/Colony/marketplace/marketplace.json'),
  /** Optional token for GitHub-hosted registries/packages (private repos, rate limits). */
  COLONY_GITHUB_TOKEN: z.string().optional(),
  /** GitHub's API, for update checks. Changed only by tests (a stand-in GitHub). */
  COLONY_GITHUB_API_URL: z.url({ protocol: /^https?$/ }).default('https://api.github.com'),
  /**
   * The colony-updater sidecar ("Update now"). Its token comes from .env (install.sh); without
   * one, Colony shows how to upgrade by hand instead.
   */
  COLONY_UPDATER_TOKEN: z.string().min(32).max(200).optional(),
  COLONY_UPDATER_URL: z.url({ protocol: /^https?$/ }).default('http://updater:8090'),
  /** Where icon sets are downloaded from (a jsDelivr-compatible mirror). Cached under data. */
  COLONY_ICON_CDN: z.string().url().default('https://cdn.jsdelivr.net'),
  /** Folder with bundled agent binaries and builds.json (in the image: /app/agent). */
  COLONY_AGENT_DIR: z.string().optional(),
  COLONY_LOCAL_BUILD: z.enum(['0', '1']).optional(),
  COLONY_LAN_URL: z.url({ protocol: /^https?$/ }).optional(),
  /** Default memory cap per module worker (MB); a manifest may ask for up to 1024. */
  COLONY_MODULE_MEMORY_MB: z.coerce.number().int().min(32).max(1024).default(128),
  /** 1 = module widgets use their mock fixtures (module development). */
  COLONY_MODULE_MOCK: bool.default(false),
  /**
   * Module development: install every built module in this folder as a `dev` module (with
   * its permissions approved) and reload it when it changes. Unset in normal use.
   */
  COLONY_MODULE_DEV_DIR: z.string().optional(),
});

export type Config = {
  databaseUrl: string;
  listenPort: number;
  listenHost: string;
  dataDir: string;
  masterKeyEnv: string | undefined;
  safeMode: boolean;
  /** false, true (any peer), or the proxies' addresses (IPs or CIDRs, comma-separated). */
  trustProxy: boolean | string;
  logLevel: z.infer<typeof EnvSchema>['COLONY_LOG_LEVEL'];
  webDir: string | undefined;
  registryDir: string | undefined;
  registryUrl: string | undefined;
  githubToken: string | undefined;
  githubApiUrl: string;
  updaterUrl: string;
  updaterToken: string | undefined;
  /** What this image was built from (deploy/Dockerfile COLONY_BUILD_*). */
  build: BuildInfo;
  moduleMemoryMb: number;
  iconCdn: string;
  moduleMock: boolean;
  moduleDevDir: string | undefined;
  agentDir: string | undefined;
  /** Built by `install.sh --build` (no published images; agent image tagged `:local`). */
  localBuild: boolean;
  /** This host's LAN address (written by install.sh), offered for agent install commands. */
  lanUrl: string | null;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat empty strings as unset so `FOO=` in a .env behaves like a missing value.
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== ''));
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${issues.join('\n')}`);
  }
  const e = parsed.data;
  const databaseUrl =
    e.COLONY_DATABASE_URL ??
    `postgres://${encodeURIComponent(e.COLONY_DB_USER)}:${encodeURIComponent(e.COLONY_DB_PASSWORD)}` +
      `@${e.COLONY_DB_HOST}:${e.COLONY_DB_PORT}/${encodeURIComponent(e.COLONY_DB_NAME)}`;
  return {
    databaseUrl,
    listenPort: e.COLONY_LISTEN_PORT,
    listenHost: e.COLONY_LISTEN_HOST,
    dataDir: e.COLONY_DATA_DIR,
    masterKeyEnv: e.COLONY_MASTER_KEY,
    safeMode: e.COLONY_SAFE_MODE,
    trustProxy: e.COLONY_TRUST_PROXY,
    logLevel: e.COLONY_LOG_LEVEL,
    webDir: e.COLONY_WEB_DIR,
    registryDir: e.COLONY_REGISTRY_DIR,
    registryUrl: e.COLONY_REGISTRY_URL === 'off' ? undefined : e.COLONY_REGISTRY_URL,
    githubToken: e.COLONY_GITHUB_TOKEN,
    githubApiUrl: e.COLONY_GITHUB_API_URL.replace(/\/+$/, ''),
    updaterUrl: e.COLONY_UPDATER_URL.replace(/\/+$/, ''),
    updaterToken: e.COLONY_UPDATER_TOKEN,
    build: readBuildInfo(env, env.COLONY_BUILD_VERSION || CORE_VERSION),
    moduleMemoryMb: e.COLONY_MODULE_MEMORY_MB,
    iconCdn: e.COLONY_ICON_CDN,
    moduleMock: e.COLONY_MODULE_MOCK,
    moduleDevDir: e.COLONY_MODULE_DEV_DIR,
    agentDir: e.COLONY_AGENT_DIR,
    localBuild: e.COLONY_LOCAL_BUILD === '1',
    lanUrl: e.COLONY_LAN_URL ? new URL(e.COLONY_LAN_URL).origin : null,
  };
}
