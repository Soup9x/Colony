import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import semver from 'semver';
import { z } from 'zod';
import { PACKAGE_LIMITS, PackageError, readPackage, type ModulePackage } from './package.js';

/**
 * registry.json: the list of installable modules. Colony always reads the copy bundled in
 * the image (official modules, works offline) and optionally a remote one
 * (COLONY_REGISTRY_URL), cached on disk with its ETag.
 */

const versionEntry = z.object({
  version: z.string().refine((v) => semver.valid(v) !== null, 'invalid version'),
  /** Relative to the registry file (bundled packages) or an https:// URL. */
  url: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  colonyApi: z.number().int().positive(),
  requiresCore: z.string().optional(),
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
    readonly code: 'registry_invalid' | 'registry_unavailable' | 'not_found' | 'download_failed',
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
  fetch?: typeof fetch;
}

export class RegistryService {
  private bundled: Registry | null = null;
  private remote: Registry | null = null;
  private remoteCheckedAt = 0;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: RegistryOptions) {
    this.fetchImpl = opts.fetch ?? fetch;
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

  private headers(url: string, extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = { 'user-agent': 'colony', ...extra };
    if (this.opts.githubToken && GITHUB_HOSTS.has(new URL(url).hostname)) {
      h.authorization = `Bearer ${this.opts.githubToken}`;
    }
    return h;
  }

  /** Remote registry with an on-disk ETag cache. Falls back to the cache when offline. */
  private async loadRemote(force = false): Promise<Registry | null> {
    const url = this.opts.remoteUrl;
    if (!url) return null;
    const fresh = Date.now() - this.remoteCheckedAt < (this.opts.refreshMs ?? 6 * 3600_000);
    if (this.remote && fresh && !force) return this.remote;

    const cacheFile = join(this.opts.cacheDir, 'registry.json');
    let cached: { etag?: string; body: unknown } | null = null;
    try {
      cached = JSON.parse(await readFile(cacheFile, 'utf8')) as { etag?: string; body: unknown };
    } catch {
      /* no cache yet */
    }
    try {
      const res = await this.fetchImpl(url, {
        headers: this.headers(url, cached?.etag ? { 'if-none-match': cached.etag } : {}),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.status === 304 && cached) {
        this.remote = parseRegistry(cached.body);
      } else if (res.ok) {
        const body: unknown = await res.json();
        this.remote = parseRegistry(body);
        await mkdir(this.opts.cacheDir, { recursive: true });
        await writeFile(
          cacheFile,
          JSON.stringify({ etag: res.headers.get('etag') ?? undefined, body }),
        );
      } else {
        throw new RegistryError('registry_unavailable', `Registry returned HTTP ${res.status}.`);
      }
    } catch (err) {
      if (err instanceof RegistryError && err.code === 'registry_invalid') throw err;
      if (!cached) {
        if (this.remote) return this.remote;
        throw new RegistryError(
          'registry_unavailable',
          `Couldn't reach the module registry at ${url}.`,
        );
      }
      this.remote = parseRegistry(cached.body);
    }
    this.remoteCheckedAt = Date.now();
    return this.remote;
  }

  /**
   * All modules, bundled merged with remote. For a version present in both, the bundled
   * entry wins (it shipped inside the image, so it's what we trust).
   */
  async list(opts: { refresh?: boolean } = {}): Promise<RegistryModule[]> {
    const bundled = await this.loadBundled();
    // Offline or broken remote: bundled modules still work.
    const remote = await this.loadRemote(opts.refresh).catch(() => null);
    const out = new Map<string, RegistryModule>();
    for (const [source, reg] of [
      ['remote', remote],
      ['bundled', bundled],
    ] as const) {
      for (const m of reg?.modules ?? []) {
        const versions = m.versions.map((v) => ({ ...v, source }));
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
    const { version: v } = await this.find(id, version);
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
    if (/^https:\/\//.test(v.url)) {
      const res = await this.fetchImpl(v.url, {
        headers: this.headers(v.url),
        signal: AbortSignal.timeout(60_000),
      }).catch(() => null);
      if (!res?.ok || !res.body) {
        throw new RegistryError('download_failed', `Couldn't download ${v.url}.`);
      }
      return readCapped(res.body, PACKAGE_LIMITS.zipBytes);
    }
    if (v.source !== 'bundled' || !this.opts.bundledDir || /^[a-z]+:/i.test(v.url)) {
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
    if (size > max) throw new PackageError('too_large', 'Package download is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
