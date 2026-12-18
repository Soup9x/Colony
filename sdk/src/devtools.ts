/**
 * Module developer tools behind `colony module create|build|pack|dev`. Also used by the
 * contract tests, so what CI installs is built exactly the way module authors build it.
 *
 * Source layout of a module folder:
 *   manifest.json  src/backend.ts  [src/frontend.ts]  [icon.svg README.md CHANGELOG.md]
 *   [migrations/*.sql]  [assets/**]
 * Build output (`dist/` by default) is the package layout, ready to zip.
 */
import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { OPTIONAL_PACKAGE_FILES, PACKAGE_DIRS, type Manifest } from './manifest.ts';
import {
  listFiles,
  readPackage,
  sha256Hex,
  validateManifest,
  zipDir,
  type ModulePackage,
} from './package.ts';

const STATIC_FILES = OPTIONAL_PACKAGE_FILES.filter((f) => f !== 'frontend.js');

export class DevToolsError extends Error {}

/** esbuild is an optional peer: module projects install it, the Colony image doesn't ship it. */
async function loadEsbuild() {
  try {
    return await import('esbuild');
  } catch {
    throw new DevToolsError(
      'Building a module needs esbuild: run "pnpm add -D esbuild" in the module folder.',
    );
  }
}

export async function readManifest(dir: string): Promise<Manifest> {
  const file = join(dir, 'manifest.json');
  if (!existsSync(file)) {
    throw new DevToolsError(`No manifest.json in ${dir}. Run this in a module folder.`);
  }
  let json: unknown;
  try {
    json = JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    throw new DevToolsError(`manifest.json is not valid JSON: ${(e as Error).message}`);
  }
  return validateManifest(json);
}

function findEntry(dir: string, name: 'backend' | 'frontend'): string | null {
  for (const c of [`src/${name}.ts`, `src/${name}.js`, `${name}.ts`]) {
    if (existsSync(join(dir, c))) return join(dir, c);
  }
  return null;
}

export interface BuildOptions {
  /** Module folder (with manifest.json). */
  dir: string;
  /** Output folder. Default `<dir>/dist`. */
  outDir?: string;
  /** Minify and drop source maps (pack does this). */
  production?: boolean;
}

export interface BuildResult {
  manifest: Manifest;
  outDir: string;
  files: string[];
}

async function esbuildOptions(dir: string, outDir: string, production: boolean) {
  const backend = findEntry(dir, 'backend');
  if (!backend) throw new DevToolsError('No backend entry: create src/backend.ts.');
  const frontend = findEntry(dir, 'frontend');
  const common = {
    bundle: true,
    format: 'esm' as const,
    legalComments: 'none' as const,
    logLevel: 'silent' as const,
    minify: production,
    sourcemap: production ? false : ('inline' as const),
    // Inside the Colony repo, bundle the SDK from its TypeScript sources (no SDK build).
    conditions: ['colony-source'],
  };
  return [
    // The backend runs in a sandboxed Node worker: bundle everything into one file.
    {
      ...common,
      entryPoints: [backend],
      outfile: join(outDir, 'backend.js'),
      platform: 'node' as const,
      target: 'node24',
    },
    ...(frontend
      ? [
          {
            ...common,
            entryPoints: [frontend],
            outfile: join(outDir, 'frontend.js'),
            platform: 'browser' as const,
            target: 'es2023',
          },
        ]
      : []),
  ];
}

/** Copy manifest, docs, icon, migrations/ and assets/ into the output. */
async function copyStatic(dir: string, outDir: string) {
  await cp(join(dir, 'manifest.json'), join(outDir, 'manifest.json'));
  for (const f of STATIC_FILES) {
    if (existsSync(join(dir, f))) await cp(join(dir, f), join(outDir, f));
    else await rm(join(outDir, f), { force: true });
  }
  for (const d of PACKAGE_DIRS.map((p) => p.replace(/\/$/, ''))) {
    await rm(join(outDir, d), { recursive: true, force: true });
    if (existsSync(join(dir, d))) await cp(join(dir, d), join(outDir, d), { recursive: true });
  }
}

export async function build(opts: BuildOptions): Promise<BuildResult> {
  const dir = resolve(opts.dir);
  const outDir = resolve(opts.outDir ?? join(dir, 'dist'));
  const manifest = await readManifest(dir);
  const { build: esbuild } = await loadEsbuild();
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  for (const o of await esbuildOptions(dir, outDir, opts.production === true)) {
    try {
      await esbuild(o);
    } catch (e) {
      throw new DevToolsError(`Build failed:\n${(e as Error).message}`);
    }
  }
  await copyStatic(dir, outDir);
  const result = { manifest, outDir, files: await listFiles(outDir) };
  validateBuild(await zipDir(outDir));
  return result;
}

/** The same checks the core runs on install. */
export function validateBuild(zip: Uint8Array): ModulePackage {
  return readPackage(zip);
}

export interface PackResult {
  manifest: Manifest;
  zipPath: string;
  sha256: string;
  bytes: number;
}

/** Production build, then `<id>-<version>.zip` and `.sha256` next to the module. */
export async function pack(opts: BuildOptions & { zipDir?: string }): Promise<PackResult> {
  const { manifest, outDir } = await build({ ...opts, production: true });
  const zip = await zipDir(outDir);
  validateBuild(zip);
  const target = resolve(opts.zipDir ?? opts.dir, `${manifest.id}-${manifest.version}.zip`);
  const sha256 = sha256Hex(zip);
  await writeFile(target, zip);
  await writeFile(`${target}.sha256`, `${sha256}  ${basename(target)}\n`);
  return { manifest, zipPath: target, sha256, bytes: zip.byteLength };
}

/**
 * Watch mode for `colony module dev`: rebuilds on every change into `outDir` (normally
 * `<COLONY_MODULE_DEV_DIR>/<id>`), where a core started with that folder reloads it.
 */
export async function watch(
  opts: BuildOptions & {
    onBuild: (r: { ok: true; files: string[] } | { ok: false; error: string }) => void;
  },
): Promise<{ stop(): Promise<void> }> {
  const dir = resolve(opts.dir);
  const outDir = resolve(opts.outDir ?? join(dir, 'dist'));
  await readManifest(dir);
  const esbuild = await loadEsbuild();
  await mkdir(outDir, { recursive: true });

  // esbuild rebuilds the bundles; the static files are copied after each bundle finishes.
  // A change to a static file (manifest, migrations, ...) triggers the same step.
  let timer: NodeJS.Timeout | undefined;
  const finish = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      (async () => {
        await readManifest(dir);
        await copyStatic(dir, outDir);
        validateBuild(await zipDir(outDir));
        opts.onBuild({ ok: true, files: await listFiles(outDir) });
      })().catch((e: Error) => opts.onBuild({ ok: false, error: e.message }));
    }, 150);
  };
  const contexts = await Promise.all(
    (await esbuildOptions(dir, outDir, false)).map((o) =>
      esbuild.context({
        ...o,
        plugins: [
          {
            name: 'colony-dev',
            setup(b) {
              b.onEnd((r) => {
                if (r.errors.length) {
                  opts.onBuild({
                    ok: false,
                    error: r.errors
                      .map(
                        (e) =>
                          `${e.location ? `${e.location.file}:${e.location.line}: ` : ''}${e.text}`,
                      )
                      .join('\n'),
                  });
                } else finish();
              });
            },
          },
        ],
      }),
    ),
  );
  await Promise.all(contexts.map((c) => c.watch()));

  const { watch: fsWatch } = await import('node:fs');
  const staticNames = new Set(['manifest.json', ...STATIC_FILES]);
  const watcher = fsWatch(dir, { recursive: true }, (_event, name) => {
    if (!name) return;
    const top = name.split(sep)[0] ?? '';
    if (staticNames.has(name) || top === 'migrations' || top === 'assets') finish();
  });
  return {
    async stop() {
      clearTimeout(timer);
      watcher.close();
      await Promise.all(contexts.map((c) => c.dispose()));
    },
  };
}

// ---- create ------------------------------------------------------------------------------

export const MODULE_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

const templateDir = () =>
  join(dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'module');

/** Is `dir` inside the Colony repo (so the SDK comes from the workspace)? */
function insideColonyWorkspace(dir: string): boolean {
  for (let d = resolve(dir); ; d = dirname(d)) {
    const ws = join(d, 'pnpm-workspace.yaml');
    if (existsSync(ws) && existsSync(join(d, 'sdk', 'package.json'))) {
      return relative(d, resolve(dir)).startsWith(`modules${sep}`);
    }
    if (dirname(d) === d) return false;
  }
}

function titleCase(id: string) {
  return id
    .split('-')
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ');
}

export interface CreateResult {
  dir: string;
  files: string[];
}

/** Scaffold a working module (widget, setting, mock fixture, test) from the template. */
export async function create(opts: { id: string; parentDir: string }): Promise<CreateResult> {
  const id = opts.id;
  if (!MODULE_ID.test(id) || id.length < 2 || id.length > 32) {
    throw new DevToolsError(
      `"${id}" is not a valid module id: use 2–32 lowercase letters, digits and single dashes, starting with a letter (e.g. "my-nas").`,
    );
  }
  const dir = resolve(opts.parentDir, id);
  if (existsSync(dir) && (await readdir(dir)).length > 0) {
    throw new DevToolsError(`${dir} already exists and is not empty.`);
  }
  const sdkPkg = JSON.parse(
    await readFile(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'),
  ) as { version: string };
  const vars: Record<string, string> = {
    id,
    name: titleCase(id),
    sdkVersion: insideColonyWorkspace(dir) ? 'workspace:*' : `^${sdkPkg.version}`,
  };
  const src = templateDir();
  const files = await listFiles(src);
  for (const rel of files) {
    let text = await readFile(join(src, rel), 'utf8');
    text = text.replace(/\{\{(\w+)\}\}/g, (m, k: string) => vars[k] ?? m);
    // npm drops files named .gitignore from published packages, so the template has "gitignore".
    const target = join(dir, rel === 'gitignore' ? '.gitignore' : rel);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, text);
  }
  return { dir, files: files.map((f) => (f === 'gitignore' ? '.gitignore' : f)) };
}
