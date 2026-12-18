import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_FORMAT_PREFS, type ManifestPermissions } from '@colony/sdk';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { ActionService } from '../hub/actions.js';
import { ContributionService } from '../hub/contributions.js';
import { DeviceService } from '../hub/devices.js';
import { EventBus } from '../hub/events.js';
import { MetricsService } from '../hub/metrics.js';
import { CheckService } from '../hub/checks.js';
import { NotifyService } from '../hub/notify.js';
import { JobService } from '../hub/jobs.js';
import { StatusService } from '../hub/status.js';
import { ModuleManager, type ModuleManagerDeps } from '../modules/manager.js';
import { SdkHost, type ModuleContext, type SdkHostDeps } from '../modules/sdkHost.js';
import { PackageStore } from '../modules/store.js';
import { SettingsStore } from '../settings/settings.js';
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
    widgetHosts: string[] = [],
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
      widgetHosts,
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

/** A full ModuleManager on a throwaway database, for lifecycle tests. */
export async function createManagerHarness(over: Partial<ModuleManagerDeps> = {}) {
  const t = await createTestDatabase();
  const dataDir = await mkdtemp(join(tmpdir(), 'colony-mgr-'));
  await runMigrations({ databaseUrl: t.url, dataDir, coreVersion: '1.0.0', log: { info() {} } });
  const { db, pool } = createDb(t.url);
  const settings = new SettingsStore(db);
  const modulesRef: { current?: ModuleManager } = {};
  const bus = new EventBus(() => modulesRef.current?.list().map((m) => m.manifest) ?? []);
  const status = new StatusService(db, bus);
  const jobs = new JobService(
    t.url,
    db,
    bus,
    { error() {}, warn() {} },
    { pollingIntervalSeconds: 0.5 },
  );
  await jobs.start();
  const devices = new DeviceService(
    db,
    bus,
    () => modulesRef.current?.list().map((m) => m.manifest) ?? [],
  );
  const metrics = new MetricsService(db, (ids) => devices.existing(ids));
  const notify = new NotifyService(db);
  const checks = new CheckService(db, bus);
  const manager = new ModuleManager({
    db,
    pool,
    databaseUrl: t.url,
    dataDir,
    coreVersion: '1.2.0',
    safeMode: false,
    defaultMemoryMb: 64,
    mock: false,
    secretBox: new SecretBox(randomBytes(32)),
    settings,
    scheduler: new Scheduler(),
    store: new PackageStore(dataDir),
    bus,
    status,
    jobs,
    devices,
    metrics,
    checks,
    notify,
    policy: { backoffBaseMs: 20, backoffMaxMs: 100, maxCrashes: 3 },
    log: { info() {}, warn() {}, error() {} },
    ...over,
  });
  modulesRef.current = manager;
  await manager.init();
  const actions = new ActionService(db, manager, devices, bus);
  const contributions = new ContributionService(manager);
  return {
    manager,
    bus,
    status,
    jobs,
    devices,
    metrics,
    checks,
    notify,
    actions,
    contributions,
    db,
    pool,
    dataDir,
    settings,
    async close() {
      for (const m of manager.list()) {
        await manager
          .uninstall(m.id, { exportData: false, actor: { actorType: 'system' } })
          .catch(() => {});
      }
      await manager.shutdown();
      await jobs.stop();
      await pool.end();
      await t.drop();
    },
  };
}
