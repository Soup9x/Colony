import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { makePackage, testManifest } from '../test/packages.js';
import { PackageError, sha256Hex } from './package.js';
import { parseRegistry, RegistryError, RegistryService } from './registry.js';
import { PackageStore } from './store.js';

const entry = (
  id: string,
  version: string,
  sha256: string,
  url = `packages/${id}-${version}.zip`,
) => ({
  version,
  url,
  sha256,
  colonyApi: 1,
});

async function bundledRegistry(
  dir: string,
  pkgs: { id: string; version: string; zip: Uint8Array }[],
) {
  await mkdir(join(dir, 'packages'), { recursive: true });
  const modules = new Map<
    string,
    { id: string; name: string; latest: string; versions: unknown[] }
  >();
  for (const p of pkgs) {
    await writeFile(join(dir, 'packages', `${p.id}-${p.version}.zip`), p.zip);
    const m = modules.get(p.id) ?? { id: p.id, name: p.id, latest: p.version, versions: [] };
    m.versions.push(entry(p.id, p.version, sha256Hex(p.zip)));
    m.latest = p.version;
    modules.set(p.id, m);
  }
  await writeFile(
    join(dir, 'registry.json'),
    JSON.stringify({ schemaVersion: 1, modules: [...modules.values()] }),
  );
}

describe('registry', () => {
  let dir: string;
  let cacheDir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'colony-reg-'));
    cacheDir = join(dir, 'cache');
  });

  it('parses valid registries and explains invalid ones', () => {
    expect(parseRegistry({ schemaVersion: 1, modules: [] }).modules).toEqual([]);
    expect(() => parseRegistry({ schemaVersion: 2, modules: [] })).toThrow(RegistryError);
    expect(() =>
      parseRegistry({
        schemaVersion: 1,
        modules: [
          { id: 'x1', name: 'X', latest: '1.0.0', versions: [entry('x1', 'nope', 'a'.repeat(64))] },
        ],
      }),
    ).toThrow(/versions\.0\.version/);
  });

  it('installs a bundled package after verifying its checksum', async () => {
    const zip = makePackage(testManifest({ version: '1.2.0' }));
    await bundledRegistry(dir, [{ id: 'hello', version: '1.2.0', zip }]);
    const reg = new RegistryService({ bundledDir: dir, cacheDir });
    const pkg = await reg.fetchPackage('hello');
    expect(pkg.manifest.version).toBe('1.2.0');

    const store = new PackageStore(join(dir, 'data'));
    const path = await store.write(pkg);
    expect(await readFile(join(path, 'backend.js'), 'utf8')).toContain('export default');
    expect(store.has('hello', '1.2.0')).toBe(true);
    await store.write(pkg); // idempotent
    expect(await store.versions('hello')).toEqual(['1.2.0']);
  });

  it('refuses a bundled package whose bytes changed', async () => {
    const zip = makePackage();
    await bundledRegistry(dir, [{ id: 'hello', version: '1.0.0', zip }]);
    await writeFile(
      join(dir, 'packages', 'hello-1.0.0.zip'),
      makePackage(testManifest({ name: 'Evil' })),
    );
    const reg = new RegistryService({ bundledDir: dir, cacheDir });
    await expect(reg.fetchPackage('hello')).rejects.toMatchObject({ code: 'checksum_mismatch' });
  });

  it('refuses an entry whose package is a different module', async () => {
    const zip = makePackage(testManifest({ id: 'other' }));
    await bundledRegistry(dir, [{ id: 'hello', version: '1.0.0', zip }]);
    await expect(
      new RegistryService({ bundledDir: dir, cacheDir }).fetchPackage('hello'),
    ).rejects.toThrow(PackageError);
  });

  it('refuses package paths outside the registry folder', async () => {
    await writeFile(
      join(dir, 'registry.json'),
      JSON.stringify({
        schemaVersion: 1,
        modules: [
          {
            id: 'hello',
            name: 'H',
            latest: '1.0.0',
            versions: [entry('hello', '1.0.0', 'a'.repeat(64), '../x.zip')],
          },
        ],
      }),
    );
    await expect(
      new RegistryService({ bundledDir: dir, cacheDir }).fetchPackage('hello'),
    ).rejects.toThrow(/escapes/);
  });

  it('merges a remote registry, caches it with ETag and works offline from the cache', async () => {
    const zip = makePackage();
    await bundledRegistry(dir, [{ id: 'hello', version: '1.0.0', zip }]);
    const remote = {
      schemaVersion: 1,
      modules: [
        {
          id: 'hello',
          name: 'Hello',
          latest: '1.1.0',
          versions: [
            entry('hello', '1.1.0', 'b'.repeat(64), 'https://example.com/hello-1.1.0.zip'),
          ],
        },
        {
          id: 'weather',
          name: 'Weather',
          latest: '1.0.0',
          versions: [entry('weather', '1.0.0', 'c'.repeat(64), 'https://example.com/w.zip')],
        },
      ],
    };
    const calls: { url: string; headers: Record<string, string> }[] = [];
    let online = true;
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      calls.push({ url, headers: init?.headers as Record<string, string> });
      if (!online) throw new TypeError('fetch failed');
      if ((init?.headers as Record<string, string>)['if-none-match'] === '"v1"') {
        return new Response(null, { status: 304 });
      }
      return Response.json(remote, { headers: { etag: '"v1"' } });
    }) as typeof fetch;

    const opts = {
      bundledDir: dir,
      cacheDir,
      remoteUrl: 'https://raw.githubusercontent.com/x/y/main/registry.json',
      githubToken: 'tok',
      fetch: fakeFetch,
    };
    const list = await new RegistryService(opts).list();
    expect(list.map((m) => m.id)).toEqual(['hello', 'weather']);
    const hello = list.find((m) => m.id === 'hello')!;
    expect(hello.versions.map((v) => v.version)).toEqual(['1.1.0', '1.0.0']);
    expect(hello.latest).toBe('1.1.0');
    expect(calls[0]?.headers.authorization).toBe('Bearer tok');

    // A new process revalidates with the cached ETag...
    await new RegistryService(opts).list();
    expect(calls[1]?.headers['if-none-match']).toBe('"v1"');
    // ...and offline it falls back to the cache.
    online = false;
    expect((await new RegistryService(opts).list()).map((m) => m.id)).toEqual(['hello', 'weather']);
  });

  it('never sends the GitHub token to other hosts', async () => {
    let auth: string | undefined;
    const fakeFetch = (async (_url: string, init?: RequestInit) => {
      auth = (init?.headers as Record<string, string>).authorization;
      return Response.json({ schemaVersion: 1, modules: [] });
    }) as typeof fetch;
    await new RegistryService({
      bundledDir: null,
      cacheDir,
      remoteUrl: 'https://registry.example.com/registry.json',
      githubToken: 'tok',
      fetch: fakeFetch,
    }).list();
    expect(auth).toBeUndefined();
  });

  it('still lists bundled modules when the remote is down and never cached', async () => {
    await bundledRegistry(dir, [{ id: 'hello', version: '1.0.0', zip: makePackage() }]);
    const reg = new RegistryService({
      bundledDir: dir,
      cacheDir,
      remoteUrl: 'https://example.com/r.json',
      fetch: (async () => {
        throw new TypeError('offline');
      }) as typeof fetch,
    });
    expect((await reg.list()).map((m) => m.id)).toEqual(['hello']);
  });
});
