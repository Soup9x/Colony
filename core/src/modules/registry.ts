import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import semver from 'semver';
import { z } from 'zod';
import { PACKAGE_LIMITS, PackageError, readPackage, type ModulePackage } from './package.js';
import { loadTrustedKeys, openSignedCatalog, type TrustedKey } from './signedCatalog.js';

/**
 * registry.json: the list of installable modules. Colony always reads the copy bundled in
 * the image (official modules, works offline) and the marketplace's (COLONY_REGISTRY_URL,
 * the project's GitHub by default), cached on disk with its ETag. The marketplace's is used
 * only when it's signed by a key shipped in the image (signedCatalog.ts); there is no way
 * to turn that off.
 */

const versionEntry = z.object({
  version: z.string().refine((v) => semver.valid(v) !== null, 'invalid version'),
  /** Relative to the registry file, or an https:// URL. */
  url: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  colonyApi: z.number().int().positive(),
  /** manifest.requires, to say what's missing before downloading. */
  requires: z
    .object({
      core: z.string().optional(),
      apiRevision: z.number().int().positive().optional(),
      modules: z.record(z.string(), z.string()).optional(),
      collectors: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  /** This version's part of the module's CHANGELOG.md (Markdown). */
  changes: z.string().max(20_000).optional(),
  /** manifest.permissions, to show before downloading; the package's own are what's approved. */
  permissions: z.record(z.string(), z.unknown()).optional(),
  publishedAt: z.string().optional(),
});

const moduleEntry = z.object({
  id: z.string().regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/),
  name: z.string().min(1),
  description: z.string().default(''),
  icon: z.string().optional(),
  repo: z.string().optional(),
  official: z.boolean().default(false),
  /** Bundled official modules only: installed and enabled on first boot. */
  autoInstall: z.boolean().default(false),
  latest: z.string(),
  versions: z.array(versionEntry).min(1),
});

export const registrySchema = z.object({
  schemaVersion: z.literal(1),
  /** The marketplace's only: goes up with every publication, so an old copy is recognized. */
  sequence: z.number().int().nonnegative().optional(),
  modules: z.array(moduleEntry),
});

export type Registry = z.infer<typeof registrySchema>;
export type RegistryVersion = z.infer<typeof versionEntry> & { source: 'bundled' | 'remote' };
export type RegistryModule = Omit<z.infer<typeof moduleEntry>, 'versions'> & {
  source: 'bundled' | 'remote';
  versions: RegistryVersion[];
};

export class RegistryError extends Error {
  constructor(
    readonly code:
      | 'registry_invalid'
      | 'registry_untrusted'
      | 'registry_unavailable'
      | 'not_found'
      | 'download_failed',
    message: string,
  ) {
    super(message);
  }
}

export function parseRegistry(json: unknown): Registry {
  const r = registrySchema.safeParse(json);
  if (!r.success) {
    const issue = r.error.issues[0];
    throw new RegistryError(
      'registry_invalid',
      `registry.json is invalid at ${issue?.path.join('.') || '/'}: ${issue?.message ?? ''}`,
    );
  }
  return r.data;
}

/** How the marketplace is doing, for Admin → Modules. */
export interface MarketplaceStatus {
  /**
   * `checking`: the first answer is still on its way. `off`: turned off (COLONY_REGISTRY_URL=off). `no_key`: this build trusts no signing key,
   * so nothing is fetched. `ok`: a signed catalog is in use. `unavailable`: couldn't be
   * fetched. `refused`: fetched, but not signed by a trusted key, older than the one
   * already seen, or invalid.
   */
  state: 'checking' | 'off' | 'no_key' | 'ok' | 'unavailable' | 'refused';
  detail: string | null;
  /** When it was last fetched (or confirmed unchanged) successfully. */
  checkedAt: string | null;
}

/** Retry a marketplace that failed after this long (or when the admin asks). */
const RETRY_MS = 5 * 60_000;
/** How long a page waits for the marketplace; the check goes on without it. */
const WAIT_MS = 3000;
const MAX_CATALOG_BYTES = 5 * 1024 * 1024;

const GITHUB_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
]);

export interface RegistryOptions {
  /** Folder with the bundled registry.json (and the package zips it points to). */
  bundledDir: string | null;
  remoteUrl?: string | undefined;
  githubToken?: string | undefined;
  cacheDir: string;
  /** Re-check the remote registry at most this often. */
  refreshMs?: number;
  waitMs?: number;
  fetch?: typeof fetch;
}

export class RegistryService {
  private bundled: Registry | null = null;
  private remote: Registry | null = null;
  private remoteCheckedAt = 0;
  private remoteFailed = false;
  private keys: TrustedKey[] | null = null;
  private loading: Promise<void> | null = null;
  private state: MarketplaceStatus;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: RegistryOptions) {
    this.fetchImpl = opts.fetch ?? fetch;
    this.state = {
      state: opts.remoteUrl ? 'checking' : 'off',
      detail: null,
      checkedAt: null,
    };
  }

  private async loadBundled(): Promise<Registry | null> {
    if (this.bundled || !this.opts.bundledDir) return this.bundled;
    try {
      const text = await readFile(join(this.opts.bundledDir, 'registry.json'), 'utf8');
      this.bundled = parseRegistry(JSON.parse(text));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    return this.bundled;
  }

  /**
   * GET. The GitHub token goes only to GitHub, and only when it's needed: without one first
   * (a public repository answers, even when the saved token has expired), then with it.
   */
  private async get(
    url: string,
    timeoutMs: number,
    extra: Record<string, string> = {},
  ): Promise<Response> {
    const once = (auth: Record<string, string>) =>
      this.fetchImpl(url, {
        headers: { 'user-agent': 'colony', ...extra, ...auth },
        signal: AbortSignal.timeout(timeoutMs),
      });
    const res = await once({});
    const token = this.opts.githubToken;
    if (!token || !GITHUB_HOSTS.has(new URL(url).hostname)) return res;
    return [401, 403, 404, 429].includes(res.status)
      ? once({ authorization: `Bearer ${token}` })
      : res;
  }

  marketplace(): MarketplaceStatus {
    return { ...this.state };
  }

  /** A signed catalog's text, verified and parsed. Throws RegistryError. */
  private open(text: string, keys: TrustedKey[]): Registry {
    let payload: unknown;
    try {
      payload = openSignedCatalog(text, keys);
    } catch (err) {
      throw new RegistryError(
        'registry_untrusted',
        `The module list was refused: ${(err as Error).message}.`,
      );
    }
    const r = parseRegistry(payload);
    if (r.sequence === undefined) {
      throw new RegistryError('registry_invalid', 'The module list has no sequence number.');
    }
    return r;
  }

  /** The marketplace's catalog, or null. Failures end up in `marketplace()`, not here. */
  private async loadRemote(force = false): Promise<Registry | null> {
    const url = this.opts.remoteUrl;
    if (!url) return null;
    const maxAge = this.remoteFailed ? RETRY_MS : (this.opts.refreshMs ?? 6 * 3600_000);
    if (force || Date.now() - this.remoteCheckedAt >= maxAge) {
      // One fetch at a time, however many ask.
      this.loading ??= this.refreshRemote(url).finally(() => (this.loading = null));
      if (force) await this.loading;
      else {
        let timer: NodeJS.Timeout | undefined;
        const enough = new Promise<void>((done) => {
          timer = setTimeout(done, this.opts.waitMs ?? WAIT_MS);
        });
        await Promise.race([this.loading, enough]).finally(() => clearTimeout(timer));
      }
    }
    return this.remote;
  }

  private async refreshRemote(url: string): Promise<void> {
    // Unreadable keys count as no keys: nothing is trusted.
    this.keys ??= this.opts.bundledDir
      ? await loadTrustedKeys(join(this.opts.bundledDir, 'keys')).catch(() => [])
      : [];
    const keys = this.keys;
    if (!keys.length) {
      this.state = { state: 'no_key', detail: null, checkedAt: null };
      this.remoteCheckedAt = Date.now();
      return;
    }

    // The copy on disk is verified again: it's only as good as its signature.
    const cacheFile = join(this.opts.cacheDir, 'marketplace.json');
    let etag: string | undefined;
    let cached: Registry | null = null;
    try {
      const c = JSON.parse(await readFile(cacheFile, 'utf8')) as {
        url: string;
        etag?: string;
        text: string;
      };
      if (c.url === url) {
        cached = this.open(c.text, keys);
        etag = c.etag;
      }
    } catch {
      /* none yet, or no longer trusted (a key was removed) */
    }

    try {
      const res = await this.get(url, 15_000, etag ? { 'if-none-match': etag } : {}).catch(() => {
        throw new RegistryError('registry_unavailable', `Couldn't reach ${url}.`);
      });
      if (res.status === 304 && cached) {
        this.remote = cached;
      } else if (res.ok && res.body) {
        const text = Buffer.from(await readCapped(res.body, MAX_CATALOG_BYTES)).toString('utf8');
        const next = this.open(text, keys);
        if (cached && next.sequence! < cached.sequence!) {
          throw new RegistryError(
            'registry_untrusted',
            'The module list is older than the one already seen; the newer one is kept.',
          );
        }
        this.remote = next;
        await mkdir(this.opts.cacheDir, { recursive: true });
        await writeFile(
          cacheFile,
          JSON.stringify({ url, etag: res.headers.get('etag') ?? undefined, text }),
        );
      } else {
        throw new RegistryError('registry_unavailable', `${url} answered HTTP ${res.status}.`);
      }
      this.remoteFailed = false;
      this.state = { state: 'ok', detail: null, checkedAt: new Date().toISOString() };
    } catch (err) {
      this.remote = cached;
      this.remoteFailed = true;
      const refused =
        (err instanceof RegistryError && err.code !== 'registry_unavailable') ||
        err instanceof PackageError;
      this.state = {
        state: refused ? 'refused' : 'unavailable',
        detail: (err as Error).message,
        checkedAt: this.state.checkedAt,
      };
    }
    this.remoteCheckedAt = Date.now();
  }

  /**
   * All modules, bundled merged with remote. For a version present in both, the bundled
   * entry wins (it shipped inside the image, so it's what we trust).
   */
  async list(opts: { refresh?: boolean } = {}): Promise<RegistryModule[]> {
    const bundled = await this.loadBundled();
    // Offline, or refused: bundled modules still work.
    const remote = await this.loadRemote(opts.refresh);
    const out = new Map<string, RegistryModule>();
    for (const [source, reg] of [
      ['remote', remote],
      ['bundled', bundled],
    ] as const) {
      for (const m of reg?.modules ?? []) {
        const versions = m.versions
          .map((v) => ({ ...v, source }))
          .sort((a, b) => semver.rcompare(a.version, b.version));
        const prev = out.get(m.id);
        if (!prev) {
          out.set(m.id, { ...m, source, versions });
          continue;
        }
        const byVersion = new Map(prev.versions.map((v) => [v.version, v]));
        for (const v of versions) byVersion.set(v.version, v);
        const merged = [...byVersion.values()].sort((a, b) =>
          semver.rcompare(a.version, b.version),
        );
        out.set(m.id, {
          ...prev,
          ...(source === 'bundled' ? { ...m, source } : {}),
          versions: merged,
          latest:
            semver.maxSatisfying(
              merged.map((v) => v.version),
              '*',
            ) ?? prev.latest,
        });
      }
    }
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** A module that ships in the image, without asking the marketplace (first start, offline). */
  async fetchBundled(id: string, version: string): Promise<ModulePackage> {
    const v = (await this.loadBundled())?.modules
      .find((m) => m.id === id)
      ?.versions.find((x) => x.version === version);
    if (!v) throw new RegistryError('not_found', `Module "${id}" ${version} isn't bundled.`);
    return this.readVersion(id, { ...v, source: 'bundled' });
  }

  /** Bundled official modules marked autoInstall, at their latest bundled version. */
  async autoInstall(): Promise<{ id: string; version: string }[]> {
    const bundled = await this.loadBundled();
    return (bundled?.modules ?? [])
      .filter((m) => m.official && m.autoInstall)
      .map((m) => ({ id: m.id, version: m.latest }));
  }

  async find(
    id: string,
    version?: string,
  ): Promise<{ module: RegistryModule; version: RegistryVersion }> {
    const mod = (await this.list()).find((m) => m.id === id);
    if (!mod) throw new RegistryError('not_found', `No module "${id}" in the registry.`);
    const want = version ?? mod.latest;
    const v = mod.versions.find((x) => x.version === want);
    if (!v) throw new RegistryError('not_found', `Module "${id}" has no version ${want}.`);
    return { module: mod, version: v };
  }

  /** Download (or read the bundled file) and verify against the registry's sha256. */
  async fetchPackage(id: string, version?: string): Promise<ModulePackage> {
    return this.readVersion(id, (await this.find(id, version)).version);
  }

  private async readVersion(id: string, v: RegistryVersion): Promise<ModulePackage> {
    const bytes = await this.readBytes(v);
    const pkg = readPackage(bytes, { expectedSha256: v.sha256 });
    if (pkg.manifest.id !== id || pkg.manifest.version !== v.version) {
      throw new PackageError(
        'invalid_manifest',
        `Registry entry ${id}@${v.version} contains ${pkg.manifest.id}@${pkg.manifest.version}.`,
      );
    }
    return pkg;
  }

  private async readBytes(v: RegistryVersion): Promise<Uint8Array> {
    if (v.source === 'remote') {
      const url = new URL(v.url, this.opts.remoteUrl);
      if (url.protocol !== 'https:') {
        throw new RegistryError('download_failed', `Unsupported package URL: ${v.url}`);
      }
      const res = await this.get(url.href, 60_000).catch(() => null);
      if (!res?.ok || !res.body) {
        throw new RegistryError('download_failed', `Couldn't download ${url.href}.`);
      }
      return readCapped(res.body, PACKAGE_LIMITS.zipBytes);
    }
    if (!this.opts.bundledDir || /^[a-z]+:/i.test(v.url)) {
      throw new RegistryError('download_failed', `Unsupported package URL: ${v.url}`);
    }
    const base = resolve(this.opts.bundledDir);
    const file = resolve(base, v.url);
    if (!file.startsWith(base + sep)) {
      throw new RegistryError(
        'download_failed',
        `Package path escapes the registry folder: ${v.url}`,
      );
    }
    return readFile(file);
  }
}

async function readCapped(body: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > max) throw new PackageError('too_large', 'The download is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
