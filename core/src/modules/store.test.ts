import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makePackage, testManifest } from '../test/packages.js';
import { readPackage } from './package.js';
import { PackageStore } from './store.js';

describe('PackageStore (unpacked modules on disk)', () => {
  let dir: string;
  let store: PackageStore;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'colony-store-'));
    store = new PackageStore(dir);
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  const pkg = (version: string, readme = 'v') =>
    readPackage(makePackage(testManifest({ version }), { 'README.md': readme }));

  it('unpacks once, and again only when the bytes changed (dev builds)', async () => {
    const a = pkg('1.0.0', 'first');
    const at = await store.write(a);
    expect(at).toBe(join(dir, 'modules', 'hello', '1.0.0'));
    const stored = (await store.meta('hello', '1.0.0'))!;
    expect(stored.sha256).toBe(a.sha256);
    await store.write(a);
    expect((await store.meta('hello', '1.0.0'))!.storedAt).toBe(stored.storedAt);

    const b = pkg('1.0.0', 'second');
    await store.write(b);
    expect((await store.readFile('hello', '1.0.0', 'README.md')).toString()).toBe('second');
    expect((await store.meta('hello', '1.0.0'))!.sha256).toBe(b.sha256);
    // No temp folders left behind.
    expect(
      (await readdir(join(dir, 'modules', 'hello'))).filter((n) => n.startsWith('.tmp')),
    ).toEqual([]);
  });

  it('a half-written version (no .package.json) is not "there"', async () => {
    await mkdir(store.dir('hello', '2.0.0'), { recursive: true });
    expect(store.has('hello', '2.0.0')).toBe(false);
    await store.write(pkg('2.0.0'));
    expect(store.has('hello', '2.0.0')).toBe(true);
  });

  it('prune keeps the current and previous versions and the manager’s own folders', async () => {
    for (const v of ['1.0.0', '1.1.0', '1.2.0']) await store.write(pkg(v));
    await mkdir(join(dir, 'modules', 'hello', '.snapshots'), { recursive: true });
    await mkdir(join(dir, 'modules', 'hello', '.tmp-9.9.9-1-1'), { recursive: true });
    await store.prune('hello', ['1.2.0', '1.1.0', null]);
    expect((await readdir(join(dir, 'modules', 'hello'))).sort()).toEqual([
      '.snapshots',
      '1.1.0',
      '1.2.0',
    ]);
    expect(await store.versions('hello')).toEqual(expect.arrayContaining(['1.1.0', '1.2.0']));
    await store.removeAll('hello');
    expect(existsSync(join(dir, 'modules', 'hello'))).toBe(false);
    expect(await store.versions('hello')).toEqual([]);
  });
});
