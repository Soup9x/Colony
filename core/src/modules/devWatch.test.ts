import { readFileSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '@colony/sdk/devtools';
import { readPackage } from '@colony/sdk/package';
import type { FastifyBaseLogger } from 'fastify';
import { unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TEST_DB_URL } from '../test/db.js';
import { createManagerHarness } from '../test/modules.js';
import { makePackage, testManifest } from '../test/packages.js';
import { DevModuleWatcher } from './devWatch.js';

vi.setConfig({ testTimeout: 30_000 });
const helloDir = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'modules',
  'hello',
);
const helloManifest = JSON.parse(readFileSync(join(helloDir, 'manifest.json'), 'utf8')) as {
  version: string;
  permissions: { network: string[] };
};

async function until(fn: () => boolean | Promise<boolean>, what: string) {
  const end = Date.now() + 15_000;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe.runIf(TEST_DB_URL)('module dev folder (COLONY_MODULE_DEV_DIR)', () => {
  let h: Awaited<ReturnType<typeof createManagerHarness>>;
  let dir: string;
  let watcher: DevModuleWatcher;
  const messages: string[] = [];
  const log = {
    info: (_o: unknown, m: string) => void messages.push(`info ${m}`),
    warn: (_o: unknown, m: string) => void messages.push(`warn ${m}`),
    error: (_o: unknown, m: string) => void messages.push(`error ${m}`),
  } as unknown as FastifyBaseLogger;

  beforeAll(async () => {
    h = await createManagerHarness();
    dir = await mkdtemp(join(tmpdir(), 'colony-devdir-'));
    await build({ dir: helloDir, outDir: join(dir, 'hello') });
    watcher = new DevModuleWatcher({ dir, modules: h.manager, log, debounceMs: 50 });
    await watcher.start();
  }, 60_000);
  afterAll(async () => {
    await watcher?.stop();
    await h?.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('installs what is already there as an approved dev module', async () => {
    const row = h.manager.get('hello');
    expect(row).toMatchObject({ source: 'dev', state: 'enabled' });
    expect(row?.approvedPermissions).toMatchObject({
      network: helloManifest.permissions.network,
      secrets: true,
    });
    expect(messages).toContain('info dev module installed');
  });

  it('reloads on a rebuild with the same version', async () => {
    const before = h.manager.get('hello')!.sha256;
    await appendFile(join(dir, 'hello', 'backend.js'), '\n// rebuilt\n');
    await until(() => h.manager.get('hello')?.sha256 !== before, 'reload');
    await until(() => h.manager.view('hello').run.state === 'running', 'running');
    expect(h.manager.get('hello')).toMatchObject({
      version: helloManifest.version,
      state: 'enabled',
    });
    // Logged after the row changes; wait for it rather than racing it.
    await until(() => messages.includes('info dev module reloaded'), 'reload logged');
  });

  it('never replaces a module installed another way, and checks folder names', async () => {
    await h.manager.install(readPackage(makePackage(testManifest({ id: 'real', name: 'Real' }))), {
      source: 'upload',
      approve: true,
      actor: { actorType: 'user', actorId: 'u' },
    });
    await build({ dir: helloDir, outDir: join(dir, 'tmp-build') });
    await mkdir(join(dir, 'real'));
    // A folder called "real" that holds hello, then a real "real" package.
    await watcher.load('tmp-build');
    expect(messages.some((m) => m.includes('holds module "hello"'))).toBe(true);
    const fake = makePackage(testManifest({ id: 'real', name: 'Real', version: '2.0.0' }));
    for (const [name, data] of Object.entries(unzipSync(fake))) {
      await writeFile(join(dir, 'real', name), data);
    }
    await watcher.load('real');
    expect(h.manager.get('real')).toMatchObject({ source: 'upload', version: '1.0.0' });
    expect(messages.some((m) => m.includes('uninstall it to develop it here'))).toBe(true);
  });
});
