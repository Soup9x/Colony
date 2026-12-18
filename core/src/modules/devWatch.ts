import { existsSync, watch, type FSWatcher } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { readPackage, zipDir } from '@colony/sdk/package';
import type { ActorRef, ModuleManager } from './manager.js';

/**
 * Module development (`COLONY_MODULE_DEV_DIR`): every subfolder of the dev folder is a built
 * module (`colony module dev` writes `<dir>/<id>/`). On start and whenever a folder changes,
 * it is zipped and installed, or reinstalled, as a `dev` module. The permissions it asks for
 * are approved automatically: the folder belongs to whoever runs this instance, and the
 * setting is off unless they turn it on. A module installed from the registry or an upload
 * is never replaced.
 */
export class DevModuleWatcher {
  private watcher: FSWatcher | null = null;
  private timers = new Map<string, NodeJS.Timeout>();
  private running = new Map<string, Promise<void>>();
  private static readonly actor: ActorRef = { actorType: 'system', actorId: 'module-dev' };

  constructor(
    private readonly deps: {
      dir: string;
      modules: ModuleManager;
      log: FastifyBaseLogger;
      debounceMs?: number;
    },
  ) {}

  async start() {
    const { dir, log } = this.deps;
    if (!existsSync(dir)) {
      log.warn({ dir }, 'COLONY_MODULE_DEV_DIR does not exist; module dev mode is off');
      return;
    }
    log.warn(
      { dir },
      'module dev mode: modules in this folder are installed with their permissions approved',
    );
    for (const e of await readdir(dir, { withFileTypes: true })) {
      if (e.isDirectory() && !e.name.startsWith('.')) await this.load(e.name);
    }
    this.watcher = watch(dir, { recursive: true }, (_event, name) => {
      const folder = name?.split(/[\\/]/)[0];
      if (folder && !folder.startsWith('.')) this.schedule(folder);
    });
  }

  stop() {
    this.watcher?.close();
    this.watcher = null;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    return Promise.allSettled(this.running.values());
  }

  /** Builds write several files: wait for a quiet moment, then reload once. */
  private schedule(folder: string) {
    clearTimeout(this.timers.get(folder));
    this.timers.set(
      folder,
      setTimeout(() => {
        this.timers.delete(folder);
        void this.load(folder);
      }, this.deps.debounceMs ?? 400),
    );
  }

  /** Install or reinstall one folder. Loads of the same folder run one after another. */
  load(folder: string): Promise<void> {
    const prev = this.running.get(folder) ?? Promise.resolve();
    const next = prev.then(() => this.loadNow(folder));
    this.running.set(folder, next);
    return next.finally(() => {
      if (this.running.get(folder) === next) this.running.delete(folder);
    });
  }

  private async loadNow(folder: string) {
    const { modules, log } = this.deps;
    const path = join(this.deps.dir, folder);
    if (!existsSync(join(path, 'manifest.json')) || !existsSync(join(path, 'backend.js'))) return;
    try {
      const pkg = readPackage(await zipDir(path));
      const id = pkg.manifest.id;
      if (id !== folder) {
        log.error({ folder, id }, `dev module folder "${folder}" holds module "${id}"; rename it`);
        return;
      }
      const row = modules.get(id);
      const opts = { source: 'dev' as const, approve: true, actor: DevModuleWatcher.actor };
      if (!row) {
        await modules.install(pkg, opts);
        log.info({ module: id, version: pkg.manifest.version }, 'dev module installed');
      } else if (row.source !== 'dev') {
        log.warn(
          { module: id, source: row.source },
          `"${id}" is already installed from ${row.source}; uninstall it to develop it here`,
        );
      } else if (row.sha256 !== pkg.sha256) {
        await modules.upgrade(pkg, opts);
        log.info({ module: id, version: pkg.manifest.version }, 'dev module reloaded');
      }
    } catch (err) {
      log.error({ folder, err: (err as Error).message }, 'dev module failed to load');
    }
  }
}
