import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ModulePackage } from './package.js';

/**
 * Unpacked packages on disk: <dataDir>/modules/<id>/<version>/. Which version is active is
 * tracked in the database (core.modules), not by symlinks, so the DB is the single source of
 * truth and a restore can't disagree with the filesystem.
 */
export class PackageStore {
  readonly root: string;
  constructor(dataDir: string) {
    this.root = join(dataDir, 'modules');
  }

  dir(id: string, version: string): string {
    return join(this.root, id, version);
  }

  has(id: string, version: string): boolean {
    return existsSync(join(this.dir(id, version), '.package.json'));
  }

  /** Unpack atomically: write to a temp folder, then rename into place. Idempotent. */
  async write(pkg: ModulePackage): Promise<string> {
    const { id, version } = pkg.manifest;
    const final = this.dir(id, version);
    if (this.has(id, version)) {
      const meta = await this.meta(id, version);
      if (meta?.sha256 === pkg.sha256) return final;
      await rm(final, { recursive: true, force: true }); // same version, different bytes (dev builds)
    }
    const tmp = join(this.root, id, `.tmp-${version}-${process.pid}-${Date.now()}`);
    await rm(tmp, { recursive: true, force: true });
    for (const [name, data] of pkg.files) {
      const p = join(tmp, name);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, data, { mode: 0o644 });
    }
    await writeFile(
      join(tmp, '.package.json'),
      JSON.stringify({ sha256: pkg.sha256, storedAt: new Date().toISOString() }),
    );
    await rm(final, { recursive: true, force: true });
    await rename(tmp, final);
    return final;
  }

  async meta(id: string, version: string): Promise<{ sha256: string; storedAt: string } | null> {
    try {
      return JSON.parse(await readFile(join(this.dir(id, version), '.package.json'), 'utf8')) as {
        sha256: string;
        storedAt: string;
      };
    } catch {
      return null;
    }
  }

  async readFile(id: string, version: string, name: string): Promise<Buffer> {
    return readFile(join(this.dir(id, version), name));
  }

  async versions(id: string): Promise<string[]> {
    try {
      return (await readdir(join(this.root, id))).filter((v) => !v.startsWith('.'));
    } catch {
      return [];
    }
  }

  /** Delete every stored version of a module except `keep` (current + previous for rollback). */
  async prune(id: string, keep: (string | null | undefined)[]): Promise<void> {
    const keepSet = new Set(keep.filter(Boolean));
    for (const v of await readdir(join(this.root, id)).catch(() => [])) {
      // Dot-folders (.snapshots) belong to the manager; only versions and stale temp dirs go.
      if (v.startsWith('.') && !v.startsWith('.tmp-')) continue;
      if (!keepSet.has(v)) await rm(join(this.root, id, v), { recursive: true, force: true });
    }
  }

  async removeAll(id: string): Promise<void> {
    await rm(join(this.root, id), { recursive: true, force: true });
  }
}
