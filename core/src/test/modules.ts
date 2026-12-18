import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_FORMAT_PREFS, type ManifestPermissions } from '@colony/sdk';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { SdkHost, type ModuleContext, type SdkHostDeps } from '../modules/sdkHost.js';
import { Supervisor } from '../modules/supervisor.js';
import type { LogEntry } from '../modules/worker.js';
import { Scheduler } from '../scheduler/scheduler.js';
import { SecretBox } from '../secrets/secretBox.js';
import { testManifest } from './packages.js';
import { createTestDatabase } from './db.js';

/**
 * A migrated test DB + scheduler + SDK host + supervisor, for running real sandboxed
 * module backends against the real core services.
 */
export async function createModuleHarness(opts: Partial<Pick<SdkHostDeps, 'resolver'>> = {}) {
  const t = await createTestDatabase();
  const root = await mkdtemp(join(tmpdir(), 'colony-mods-'));
  await runMigrations({
    databaseUrl: t.url,
    dataDir: root,
    coreVersion: '1.0.0',
    log: { info() {} },
  });
  const { db, pool } = createDb(t.url);
  const secretBox = new SecretBox(randomBytes(32));
  const scheduler = new Scheduler();
  const contexts = new Map<string, ModuleContext>();
  const logs: { id: string; e: LogEntry }[] = [];
  // eslint-disable-next-line prefer-const -- assigned after the host that references it
  let supervisor: Supervisor;
  const host = new SdkHost({
    db,
    secretBox,
    scheduler,
    getModule: (id) => contexts.get(id),
    getWorker: (id) => supervisor.worker(id),
    onScheduleError: (id, e) =>
      logs.push({ id, e: { level: 'error', msg: String(e), source: 'core' } }),
    ...opts,
  });
  supervisor = new Supervisor({
    safeMode: false,
    onSdkCall: (id, m, p) => host.handle(id, m, p),
    onLog: (id, e) => logs.push({ id, e }),
  });

  /** Write backend.js to a package folder and start it with the given approved permissions. */
  async function start(
    id: string,
    backend: string,
    permissions: ManifestPermissions = {},
    integrationHosts: string[] = [],
  ) {
    const dir = join(root, 'modules', id, '1.0.0');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'backend.js'), backend);
    contexts.set(id, {
      id,
      version: '1.0.0',
      manifest: testManifest({ id, permissions }),
      permissions,
      integrationHosts,
    });
    await supervisor.start({
      moduleId: id,
      version: '1.0.0',
      packageDir: dir,
      memoryMb: 64,
      init: { settings: {}, prefs: DEFAULT_FORMAT_PREFS, mock: false },
    });
    const w = supervisor.worker(id)!;
    /** Run a widget provider named `run` and return its result. */
    return (options: Record<string, unknown> = {}) =>
      w.call('widget', { provider: 'run', options: options as never, widgetId: 'test' });
  }

  return {
    db,
    pool,
    host,
    scheduler,
    supervisor,
    secretBox,
    logs,
    start,
    async close() {
      await supervisor.stopAll();
      await pool.end();
      await t.drop();
    },
  };
}
