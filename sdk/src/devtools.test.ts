import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { main } from './cli.ts';
import { build, create, DevToolsError, pack } from './devtools.ts';
import type { ModuleDefinition } from './module.ts';
import { readPackage } from './package.ts';
import { createFakeCore } from './testing.ts';

const sdkDir = join(dirname(fileURLToPath(import.meta.url)), '..');
let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'colony-devtools-'));
  // What `pnpm install` gives a new module: @colony/sdk in its node_modules.
  await mkdir(join(root, 'node_modules', '@colony'), { recursive: true });
  await symlink(sdkDir, join(root, 'node_modules', '@colony', 'sdk'));
});
afterAll(() => rm(root, { recursive: true, force: true }));

describe('colony module create → build → pack', () => {
  it('scaffolds a module that builds, passes the core checks and works', async () => {
    const { dir, files } = await create({ id: 'my-nas', parentDir: root });
    expect(files).toEqual(
      expect.arrayContaining(['manifest.json', 'src/backend.ts', 'src/frontend.ts', '.gitignore']),
    );
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({ id: 'my-nas', name: 'My Nas' });
    expect(manifest.widgets[0].element).toBe('colony-my-nas-greeting');
    // Outside the Colony repo, the SDK comes from the registry, not the workspace.
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    expect(pkg.devDependencies['@colony/sdk']).toMatch(/^\^\d/);

    const built = await build({ dir });
    expect(built.files).toEqual(
      expect.arrayContaining(['manifest.json', 'backend.js', 'frontend.js', 'icon.svg']),
    );
    const backend = (await import(pathToFileURL(join(built.outDir, 'backend.js')).href)) as {
      default: ModuleDefinition;
    };
    const core = createFakeCore(backend.default, { manifest, settings: { greeting: 'Hi' } });
    await core.start();
    expect(core.statuses.at(-1)).toMatchObject({ state: 'up' });
    expect(await core.widget('greeting')).toMatchObject({ text: 'Hi' });

    const a = await pack({ dir });
    const b = await pack({ dir });
    expect(a.zipPath).toBe(join(dir, 'my-nas-0.1.0.zip'));
    expect(b.sha256).toBe(a.sha256); // reproducible
    expect(await readFile(`${a.zipPath}.sha256`, 'utf8')).toBe(`${a.sha256}  my-nas-0.1.0.zip\n`);
    const read = readPackage(new Uint8Array(await readFile(a.zipPath)));
    expect(read.manifest.id).toBe('my-nas');
    expect([...read.files.keys()].sort()).toEqual(
      [
        'CHANGELOG.md',
        'README.md',
        'backend.js',
        'frontend.js',
        'icon.svg',
        'manifest.json',
      ].sort(),
    );
  });

  it('rejects bad ids and non-empty folders', async () => {
    await expect(create({ id: 'My_NAS', parentDir: root })).rejects.toThrow(DevToolsError);
    await mkdir(join(root, 'taken'));
    await writeFile(join(root, 'taken', 'x'), '');
    await expect(create({ id: 'taken', parentDir: root })).rejects.toThrow(/not empty/);
  });

  it('reports manifest problems the way the core would', async () => {
    const { dir } = await create({ id: 'broken', parentDir: root });
    const m = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    m.widgets[0].element = 'colony-other-greeting';
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(m));
    await expect(build({ dir })).rejects.toThrow(/element/);
  });

  it('copies migrations and reports build errors', async () => {
    const { dir } = await create({ id: 'with-db', parentDir: root });
    await mkdir(join(dir, 'migrations'));
    await writeFile(join(dir, 'migrations', '001_init.sql'), 'CREATE TABLE t (id int);');
    const r = await build({ dir });
    expect(r.files).toContain('migrations/001_init.sql');
    await writeFile(join(dir, 'src', 'backend.ts'), 'export default {{');
    await expect(build({ dir })).rejects.toThrow(/Build failed/);
  });

  it('CLI: usage, create and errors as exit codes', async () => {
    expect(await main(['--help'])).toBe(0);
    expect(await main(['module', 'create', 'cli-made', '--dir', root])).toBe(0);
    expect(existsSync(join(root, 'cli-made', 'manifest.json'))).toBe(true);
    expect(await main(['module', 'create', 'cli-made', '--dir', root])).toBe(1);
    expect(await main(['module', 'dev', join(root, 'cli-made')])).toBe(1); // no --to
  });
});
