import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { makePackage, testManifest } from '../test/packages.js';
import { PackageError, sha256Hex } from './package.js';
import { parseRegistry, RegistryError, RegistryService } from './registry.js';
import { SIGNING_CONTEXT, trustedKey } from './signedCatalog.js';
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

  it('still lists bundled modules when the marketplace is down and never cached', async () => {
    await bundledRegistry(dir, [{ id: 'hello', version: '1.0.0', zip: makePackage() }]);
    await trust(dir, signer());
    let calls = 0;
    const reg = new RegistryService({
      bundledDir: dir,
      cacheDir,
      remoteUrl: MARKET,
      fetch: (async () => {
        calls++;
        throw new TypeError('offline');
      }) as typeof fetch,
    });
    expect((await reg.list()).map((m) => m.id)).toEqual(['hello']);
    expect(reg.marketplace()).toMatchObject({ state: 'unavailable', checkedAt: null });
    // Not again on every look at the page, only when asked.
    await reg.list();
    expect(calls).toBe(1);
    await reg.list({ refresh: true });
    expect(calls).toBe(2);
  });

  it('installs a bundled module without asking the marketplace', async () => {
    await bundledRegistry(dir, [{ id: 'hello', version: '1.0.0', zip: makePackage() }]);
    await trust(dir, signer());
    const reg = new RegistryService({
      bundledDir: dir,
      cacheDir,
      remoteUrl: MARKET,
      fetch: (() => {
        throw new Error('fetched');
      }) as unknown as typeof fetch,
    });
    expect((await reg.fetchBundled('hello', '1.0.0')).manifest.id).toBe('hello');
    await expect(reg.fetchBundled('hello', '9.0.0')).rejects.toMatchObject({ code: 'not_found' });
  });
});

const MARKET = 'https://raw.githubusercontent.com/x/y/marketplace/marketplace.json';

function signer() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ type: 'spki', format: 'pem' }) as string;
  return {
    pub,
    priv: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    seal(catalog: object, context = SIGNING_CONTEXT) {
      const payload = Buffer.from(JSON.stringify(catalog));
      const sig = sign(null, Buffer.concat([Buffer.from(context), payload]), privateKey);
      return {
        format: 'colony-marketplace-v1',
        payload: payload.toString('base64'),
        signatures: [{ key: trustedKey(pub).id, sig: sig.toString('base64') }],
      };
    },
  };
}

async function trust(dir: string, ...signers: { pub: string }[]) {
  await mkdir(join(dir, 'keys'), { recursive: true });
  for (const [i, s] of signers.entries()) await writeFile(join(dir, 'keys', `k${i}.pem`), s.pub);
}

describe('marketplace', () => {
  let dir: string;
  let cacheDir: string;
  const key = signer();
  const zip = makePackage(testManifest({ version: '1.1.0' }));
  const catalog = (sequence: number, version = '1.1.0') => ({
    schemaVersion: 1,
    sequence,
    modules: [
      {
        id: 'hello',
        name: 'Hello',
        official: true,
        latest: version,
        versions: [entry('hello', version, sha256Hex(zip))],
      },
    ],
  });

  /** What the web serves by URL; anything else is a 404. */
  let served: Record<string, () => Response>;
  let calls: { url: string; headers: Record<string, string> }[];
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: init?.headers as Record<string, string> });
    return served[url]?.() ?? new Response(null, { status: 404 });
  }) as typeof fetch;
  const service = (over: object = {}) =>
    new RegistryService({
      bundledDir: dir,
      cacheDir,
      remoteUrl: MARKET,
      fetch: fakeFetch,
      ...over,
    });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'colony-market-'));
    cacheDir = join(dir, 'cache');
    calls = [];
    served = {};
    await bundledRegistry(dir, [{ id: 'hello', version: '1.0.0', zip: makePackage() }]);
    await trust(dir, key);
  });

  it('offers and installs a newer version from a signed list, next to the bundled one', async () => {
    served[MARKET] = () => Response.json(key.seal(catalog(1)));
    served[new URL('packages/hello-1.1.0.zip', MARKET).href] = () => new Response(zip.slice());
    const reg = service();
    const hello = (await reg.list())[0]!;
    expect(hello.versions.map((v) => [v.version, v.source])).toEqual([
      ['1.1.0', 'remote'],
      ['1.0.0', 'bundled'],
    ]);
    expect(reg.marketplace()).toMatchObject({ state: 'ok', detail: null });
    expect((await reg.fetchPackage('hello')).manifest.version).toBe('1.1.0');
  });

  it('refuses a package that is not the one that was signed for', async () => {
    served[MARKET] = () => Response.json(key.seal(catalog(1)));
    served[new URL('packages/hello-1.1.0.zip', MARKET).href] = () =>
      new Response(makePackage(testManifest({ version: '1.1.0', name: 'Evil' })).slice());
    await expect(service().fetchPackage('hello')).rejects.toMatchObject({
      code: 'checksum_mismatch',
    });
  });

  it('refuses a list that is unsigned, changed, or signed by or for something else', async () => {
    const good = key.seal(catalog(1));
    const evil = Buffer.from(JSON.stringify(catalog(2))).toString('base64');
    const other = signer().seal(catalog(1));
    const bad: Record<string, unknown> = {
      unsigned: catalog(1),
      'no signature': { ...good, signatures: [] },
      changed: { ...good, payload: evil },
      'another key': other,
      'another key claiming to be ours': {
        ...other,
        signatures: [{ ...other.signatures[0], key: good.signatures[0]!.key }],
      },
      'made for something else': key.seal(catalog(1), 'colony-agent update v1\n'),
    };
    for (const [what, body] of Object.entries(bad)) {
      served[MARKET] = () => Response.json(body);
      const reg = service();
      const list = await reg.list();
      expect(list[0]!.latest, what).toBe('1.0.0');
      expect(reg.marketplace().state, what).toBe('refused');
    }
  });

  it('fetches nothing when this build trusts no key, or the marketplace is off', async () => {
    await rm(join(dir, 'keys'), { recursive: true });
    const reg = service();
    expect((await reg.list()).map((m) => m.latest)).toEqual(['1.0.0']);
    expect(reg.marketplace().state).toBe('no_key');
    const off = service({ remoteUrl: undefined });
    await off.list();
    expect(off.marketplace().state).toBe('off');
    expect(calls).toEqual([]);
  });

  it('keeps the newer list when an older signed one is served', async () => {
    served[MARKET] = () => Response.json(key.seal(catalog(5)));
    await service().list();
    served[MARKET] = () => Response.json(key.seal(catalog(4, '1.0.5')));
    const reg = service();
    expect((await reg.list())[0]!.latest).toBe('1.1.0');
    expect(reg.marketplace()).toMatchObject({ state: 'refused' });
  });

  it('revalidates with the ETag, works offline from its copy, and verifies that copy', async () => {
    served[MARKET] = () => Response.json(key.seal(catalog(1)), { headers: { etag: '"v1"' } });
    await service().list();
    served[MARKET] = () => new Response(null, { status: 304 });
    const again = service();
    expect((await again.list())[0]!.latest).toBe('1.1.0');
    expect(again.marketplace().state).toBe('ok');
    expect(calls[1]?.headers['if-none-match']).toBe('"v1"');

    served[MARKET] = () => {
      throw new TypeError('offline');
    };
    const offline = service();
    expect((await offline.list())[0]!.latest).toBe('1.1.0');
    expect(offline.marketplace().state).toBe('unavailable');

    // The copy on disk was signed by a key that's no longer trusted.
    await rm(join(dir, 'keys'), { recursive: true });
    await trust(dir, signer());
    expect((await service().list())[0]!.latest).toBe('1.0.0');
  });

  it("doesn't hold the page up while the marketplace is slow", async () => {
    // Made up front: on a busy machine the page can be served before the fetch even starts.
    const { promise, resolve: answer } = Promise.withResolvers<Response>();
    const reg = service({
      waitMs: 10,
      fetch: (() => promise) as unknown as typeof fetch,
    });
    expect((await reg.list())[0]!.latest).toBe('1.0.0');
    expect(reg.marketplace().state).toBe('checking');
    answer(Response.json(key.seal(catalog(1))));
    // Joins the check that's under way instead of starting another.
    expect((await reg.list({ refresh: true }))[0]!.latest).toBe('1.1.0');
    expect(reg.marketplace().state).toBe('ok');
  });

  it('sends the GitHub token only to GitHub, and only when it is needed', async () => {
    served[MARKET] = () => Response.json(key.seal(catalog(1)));
    await service({ githubToken: 'tok' }).list();
    expect(calls.map((c) => c.headers.authorization)).toEqual([undefined]);

    calls = [];
    served = {};
    await service({ githubToken: 'tok' }).list();
    expect(calls.map((c) => c.headers.authorization)).toEqual([undefined, 'Bearer tok']);

    calls = [];
    await service({ githubToken: 'tok', remoteUrl: 'https://mirror.example.com/m.json' }).list();
    expect(calls.map((c) => c.headers.authorization)).toEqual([undefined]);
  });

  describe('deploy/publish-marketplace.mjs', () => {
    let market: string;
    let bundle: string;
    const script = fileURLToPath(
      new URL('../../../deploy/publish-marketplace.mjs', import.meta.url),
    );
    const publish = (signing = key.priv) =>
      spawnSync(process.execPath, [script, bundle, market], {
        encoding: 'utf8',
        env: {
          COLONY_MARKETPLACE_SIGNING_KEY: signing,
          COLONY_MARKETPLACE_KEYS_DIR: join(dir, 'keys'),
        },
      });
    const pack = async (version: string, name = 'Hello') => {
      await rm(bundle, { recursive: true, force: true });
      await bundledRegistry(bundle, [
        { id: 'hello', version, zip: makePackage(testManifest({ version, name })) },
      ]);
    };
    /** Serve the marketplace folder, as GitHub does. */
    const serve = (async (url: string) => {
      const rel = url.slice(MARKET.lastIndexOf('/') + 1);
      return new Response(await readFile(join(market, rel)));
    }) as unknown as typeof fetch;

    beforeEach(() => {
      market = join(dir, 'market');
      bundle = join(dir, 'bundle');
    });

    it('publishes versions that Colony verifies and installs', async () => {
      await pack('1.1.0');
      expect(publish()).toMatchObject({ status: 0 });
      await pack('1.2.0');
      expect(publish().stdout).toMatch(/catalog 2 .*hello 1\.2\.0/);
      const reg = service({ fetch: serve });
      expect((await reg.list())[0]!.versions.map((v) => v.version)).toEqual([
        '1.2.0',
        '1.1.0',
        '1.0.0',
      ]);
      expect((await reg.fetchPackage('hello')).manifest.version).toBe('1.2.0');
      expect((await reg.fetchPackage('hello', '1.1.0')).manifest.version).toBe('1.1.0');
    });

    it('never replaces a published version, and does nothing when nothing changed', async () => {
      await pack('1.1.0');
      publish();
      const before = await readFile(join(market, 'marketplace.json'), 'utf8');
      expect(publish().stdout).toMatch(/Nothing new/);
      await pack('1.1.0', 'Changed');
      expect(publish().stdout).toMatch(/::warning::hello 1\.1\.0 is already published/);
      expect(await readFile(join(market, 'marketplace.json'), 'utf8')).toBe(before);
    });

    it('refuses an untrusted key, a tampered catalog and an older version', async () => {
      await pack('1.1.0');
      expect(publish(signer().priv)).toMatchObject({ status: 1 });
      publish();
      await pack('1.0.9');
      expect(publish().stderr).toMatch(/older than the published 1\.1\.0/);
      await pack('1.2.0');
      await writeFile(join(market, 'marketplace.json'), JSON.stringify(signer().seal(catalog(9))));
      expect(publish().stderr).toMatch(/isn't signed by a trusted key/);
    });
  });
});
