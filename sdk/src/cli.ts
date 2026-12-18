/**
 * `colony module <command>`: the module developer CLI.
 *
 *   colony module create <id> [--dir <parent>]
 *   colony module build [dir] [--out <dir>]
 *   colony module pack [dir] [--out <dir>]
 *   colony module dev [dir] [--to <dev folder>]
 */
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { build, create, DevToolsError, pack, readManifest, watch } from './devtools.ts';
import { PackageError } from './package.ts';

const HELP = `Usage: colony module <command>

Commands:
  create <id>        Scaffold a new module in ./<id> (--dir <parent> to put it elsewhere)
  build [dir]        Build into dir/dist (--out <folder> to change)
  pack [dir]         Production build, then <id>-<version>.zip and .sha256 (--out <folder>)
  dev [dir]          Rebuild on every change into the dev folder a running Colony watches:
                     --to <folder>, or COLONY_MODULE_DEV_DIR. Colony must be started with
                     the same COLONY_MODULE_DEV_DIR (and COLONY_MODULE_MOCK=1 for mock data).

[dir] defaults to the current folder.`;

const out = (s: string) => process.stdout.write(`${s}\n`);
const time = () => new Date().toLocaleTimeString();

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      dir: { type: 'string' },
      out: { type: 'string' },
      to: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [group, cmd, arg] = positionals;
  if (values.help || group !== 'module' || !cmd) {
    out(HELP);
    return values.help ? 0 : 1;
  }
  const dir = resolve(arg ?? '.');
  try {
    switch (cmd) {
      case 'create': {
        if (!arg) throw new DevToolsError('Give the new module an id: colony module create <id>');
        const r = await create({ id: arg, parentDir: resolve(values.dir ?? '.') });
        const rel = relative(process.cwd(), r.dir) || '.';
        out(`Created ${rel} (${r.files.length} files).\n\nNext:`);
        out(`  cd ${rel}\n  pnpm install\n  pnpm test        # unit tests against the fake core`);
        out(`  pnpm run pack    # ${arg}-0.1.0.zip → upload it in Admin → Modules`);
        return 0;
      }
      case 'build': {
        const r = await build({ dir, ...(values.out ? { outDir: values.out } : {}) });
        out(
          `Built ${r.manifest.id} ${r.manifest.version} → ${relative(process.cwd(), r.outDir) || '.'}`,
        );
        for (const f of r.files) out(`  ${f}`);
        return 0;
      }
      case 'pack': {
        const r = await pack({ dir, ...(values.out ? { zipDir: values.out } : {}) });
        out(`Packed ${relative(process.cwd(), r.zipPath)} (${(r.bytes / 1024).toFixed(1)} KB)`);
        out(`sha256 ${r.sha256}`);
        return 0;
      }
      case 'dev': {
        const devRoot = values.to ?? process.env.COLONY_MODULE_DEV_DIR;
        if (!devRoot) {
          throw new DevToolsError(
            'Where does Colony look for dev modules? Pass --to <folder> or set COLONY_MODULE_DEV_DIR (the same folder Colony is started with).',
          );
        }
        const m = await readManifest(dir);
        const outDir = join(resolve(devRoot), m.id);
        const w = await watch({
          dir,
          outDir,
          onBuild: (r) =>
            r.ok
              ? out(`[${time()}] built ${m.id} → ${outDir}; Colony reloads it`)
              : out(`[${time()}] build failed:\n${r.error}`),
        });
        out(`Watching ${dir} (Ctrl+C to stop).`);
        await new Promise<void>((done) => {
          process.once('SIGINT', done);
          process.once('SIGTERM', done);
        });
        await w.stop();
        return 0;
      }
      default:
        out(HELP);
        return 1;
    }
  } catch (e) {
    if (e instanceof DevToolsError || e instanceof PackageError) {
      process.stderr.write(`${e.message}\n`);
      return 1;
    }
    throw e;
  }
}
