import type { Json } from '@colony/sdk';
import { join } from 'node:path';
import type pg from 'pg';
import { purgeExpiredSessions } from '../auth/sessions.js';
import type { Config } from '../config.js';
import { lt, sql } from 'drizzle-orm';
import { pruneActivity } from '../activity/activity.js';
import type { Db } from '../db/client.js';
import { moduleLogs } from '../db/schema/index.js';
import { addressGuard, trustedWith } from '../modules/http.js';
import { ModuleManager } from '../modules/manager.js';
import { RegistryService } from '../modules/registry.js';
import { PackageStore } from '../modules/store.js';
import { Scheduler } from '../scheduler/scheduler.js';
import type { SecretBox } from '../secrets/secretBox.js';
import type { SettingsStore } from '../settings/settings.js';
import { CORE_VERSION } from '../version.js';
import { VideoStreams, type VideoViewer } from '../video/streams.js';
import { LiveHub, type ResolvedWidget } from '../live/hub.js';
import { BoardService, bindingTypes } from './boards.js';
import { PlaylistService } from './playlists.js';
import { ActionService } from './actions.js';
import { ContributionError, ContributionService, type Caller } from './contributions.js';
import { IconService } from '../icons/icons.js';
import { AppearanceService } from './appearance.js';
import { IntegrationService } from './integrations.js';
import { CheckService } from './checks.js';
import { DeviceService } from './devices.js';
import { EventBus } from './events.js';
import { MetricsService } from './metrics.js';
import { NotifyService } from './notify.js';
import { AlertService } from './alerts.js';
import { AttentionService } from './attention.js';
import { AUTOMATION_LIMITS, AutomationService } from './automations.js';
import { GlanceService } from './glance.js';
import { SubjectGraph } from './subjects.js';
import { SelfMonitor } from './selfmon.js';
import { BackupService } from '../backup/service.js';
import { ApiKeyService } from '../auth/apiKeys.js';
import { ConfigService } from './configio.js';
import { JobService } from './jobs.js';
import { StatusService } from './status.js';
import { AgentService } from '../agents/service.js';
import { UPDATE_TICK, UpdateService } from '../updates/service.js';
import { UpdateInstaller } from '../updates/installer.js';
import { loadBuilds, type AgentBuilds } from '../agents/builds.js';

type Log = {
  info(o: object, m?: string): void;
  warn(o: object, m?: string): void;
  error(o: object, m?: string): void;
};

/**
 * The core services behind the hub, built once. Constructors touch nothing; `start()` runs
 * after migrations (the HTTP server is already up for /healthz by then).
 */
export class Hub {
  readonly bus: EventBus;
  readonly status: StatusService;
  readonly jobs: JobService;
  readonly devices: DeviceService;
  readonly boards: BoardService;
  readonly playlists: PlaylistService;
  readonly live: LiveHub;
  readonly metrics: MetricsService;
  readonly checks: CheckService;
  readonly notify: NotifyService;
  readonly alerts: AlertService;
  readonly attention: AttentionService;
  readonly automations: AutomationService;
  readonly glance: GlanceService;
  readonly actions: ActionService;
  readonly contributions: ContributionService;
  readonly integrations: IntegrationService;
  readonly appearance: AppearanceService;
  readonly icons: IconService;
  readonly scheduler: Scheduler;
  readonly registry: RegistryService;
  readonly store: PackageStore;
  readonly modules: ModuleManager;
  readonly agents: AgentService;
  readonly updates: UpdateService;
  readonly installer: UpdateInstaller;
  readonly backups: BackupService;
  readonly selfmon: SelfMonitor;
  readonly apiKeys: ApiKeyService;
  readonly configIO: ConfigService;
  readonly video = new VideoStreams();
  #firstUpdateCheck: NodeJS.Timeout | null = null;
  /** Agent binaries bundled in the image (null in dev unless COLONY_AGENT_DIR is set). */
  agentBuilds: AgentBuilds | null = null;
  private started = false;

  /** Colony's time zone, for cron schedules. */
  private timezone = 'UTC';

  constructor(
    private readonly deps: {
      config: Config;
      db: Db;
      pool: pg.Pool;
      secretBox: SecretBox;
      settings: SettingsStore;
      log: Log;
    },
  ) {
    const { config, db, log } = deps;
    deps.settings.onChange((s) => {
      if (this.timezone === s.timezone) return;
      this.timezone = s.timezone;
      this.automations.reschedule();
    });
    this.scheduler = new Scheduler(() => this.timezone);
    // Late-bound: the bus needs installed manifests, the manager needs the bus.
    const manifests = () => this.modules.list().map((m) => m.manifest);
    this.bus = new EventBus(manifests, (err, e) =>
      log.warn({ err, event: e.type }, 'event subscriber failed'),
    );
    this.status = new StatusService(db, this.bus);
    // The backup service reports failures as the `backup` subject going down. Said again as an
    // event of its own, so an event alert rule can cover "a backup failed".
    this.bus.subscribe('status.changed', (e) => {
      const p = e.payload as { to?: unknown; reason?: unknown } | null;
      if (e.subject !== 'backup' || p?.to !== 'down') return;
      this.bus.publish({
        type: 'backup.failed',
        source: 'core',
        subject: 'backup',
        payload: { reason: typeof p.reason === 'string' ? p.reason : null },
      });
    });
    this.jobs = new JobService(config.databaseUrl, db, this.bus, log);
    this.devices = new DeviceService(db, this.bus, manifests);
    this.metrics = new MetricsService(db, (ids) => this.devices.existing(ids));
    // A deleted device's samples go with it; ids are never reused, so nothing would show them.
    this.bus.subscribe('device.deleted', async (e) => {
      const id = Number((e.payload as { id?: unknown } | null)?.id);
      if (Number.isInteger(id)) await this.metrics.deleteDevice(id);
    });
    this.checks = new CheckService(db, this.bus);
    this.notify = new NotifyService(db, {
      secretBox: deps.secretBox,
      log,
      address: async () => (await deps.settings.get()).linkAddress ?? config.lanUrl,
      // Agents and their containers belong to the agent's device.
      subjects: new SubjectGraph(db, async (subject) => {
        const m = /^(?:agent:([^/]+)|container:([^/]+)\/.+)$/.exec(subject);
        const id = m?.[1] ?? m?.[2];
        return id ? ((await this.agents.get(id).catch(() => null))?.deviceId ?? null) : null;
      }),
    });
    this.apiKeys = new ApiKeyService(db);
    this.alerts = new AlertService(db, this.bus, this.status, this.notify, Date.now, log);
    this.store = new PackageStore(config.dataDir);
    this.registry = new RegistryService({
      bundledDir: config.registryDir ?? null,
      remoteUrl: config.registryUrl,
      githubToken: config.githubToken,
      cacheDir: join(config.dataDir, 'cache'),
    });
    this.modules = new ModuleManager({
      db,
      pool: deps.pool,
      databaseUrl: config.databaseUrl,
      dataDir: config.dataDir,
      coreVersion: CORE_VERSION,
      safeMode: config.safeMode,
      defaultMemoryMb: config.moduleMemoryMb,
      mock: config.moduleMock,
      secretBox: deps.secretBox,
      settings: deps.settings,
      scheduler: this.scheduler,
      store: this.store,
      bus: this.bus,
      status: this.status,
      jobs: this.jobs,
      devices: this.devices,
      metrics: this.metrics,
      checks: this.checks,
      notify: this.notify,
      log,
    });
    this.actions = new ActionService(db, this.modules, this.devices, this.bus);
    this.contributions = new ContributionService(this.modules);
    this.integrations = new IntegrationService(
      db,
      this.bus,
      this.status,
      deps.secretBox,
      this.modules,
      this.contributions,
    );
    this.modules.integrationHosts = (id) => this.integrations.hostsFor(id);
    this.appearance = new AppearanceService(db, this.bus);
    this.icons = new IconService({ dataDir: config.dataDir, cdn: config.iconCdn, log });
    this.boards = new BoardService(
      db,
      this.bus,
      () => this.contributions.widgets(),
      (id) => this.appearance.themeExists(id),
    );
    this.playlists = new PlaylistService(db, this.boards);
    this.configIO = new ConfigService({
      db,
      boards: this.boards,
      playlists: this.playlists,
      devices: this.devices,
      integrations: this.integrations,
      appearance: this.appearance,
      modules: this.modules,
    });
    this.modules.widgetHosts = (id) => this.boards.widgetHostsFor(id);
    this.agents = new AgentService({
      db,
      bus: this.bus,
      status: this.status,
      devices: this.devices,
      enabledManifests: () =>
        this.modules
          .list()
          .filter((m) => m.state === 'enabled')
          .map((m) => m.manifest),
      builds: () => this.agentBuilds,
      autoUpdate: async () => (await deps.settings.get()).agentAutoUpdate,
      timezone: () => this.timezone,
      log,
    });
    this.modules.connectedCollectors = () => this.agents.connectedCollectors();
    this.modules.agentAccess = {
      list: () => this.agents.list(),
      setTargets: (moduleId, collector, targets) =>
        this.agents.setTargets(moduleId, collector, targets),
      act: (id, collector, action, params) => this.agents.act(id, collector, action, params),
    };
    this.attention = new AttentionService(
      {
        status: this.status,
        alerts: this.alerts,
        notify: this.notify,
        modules: this.modules,
        integrations: this.integrations,
        agents: this.agents,
        log,
      },
      this.bus,
    );
    this.modules.attention = () => this.attention.list();
    this.modules.integrationsOf = (id, types) => this.integrations.allForWidget(types, id);
    this.glance = new GlanceService({
      modules: this.modules,
      attention: this.attention,
      contributions: this.contributions,
      log,
    });
    this.actions.describeTarget = async (target) => {
      const container = /^container:([^/]+)\/(.+)$/.exec(target);
      if (container) {
        const agent = await this.agents.get(container[1]!).catch(() => null);
        return agent ? `${container[2]} on ${agent.name}` : null;
      }
      const device = /^device:(\d+)$/.exec(target);
      if (device) return (await this.devices.get(Number(device[1])))?.name ?? null;
      const integration = /^integration:(\d{1,9})$/.exec(target);
      if (integration) return (await this.integrations.get(Number(integration[1]))).name;
      return null;
    };
    this.actions.integrationFor = async (id, moduleId) =>
      Number.isInteger(id) && id <= 0x7fffffff ? this.integrations.forWidget(id, moduleId) : null;
    this.automations = new AutomationService({
      db,
      bus: this.bus,
      status: this.status,
      notify: this.notify,
      actions: this.actions,
      boards: this.boards,
      scheduler: this.scheduler,
      attention: this.attention,
      live: () => this.live,
      nameOf: (subject) => this.actions.describeTarget(subject),
      moduleRunning: (id) => {
        const m = this.modules.list().find((x) => x.id === id);
        return m?.state === 'enabled' ? m.run.state === 'running' : null;
      },
      log,
    });
    this.updates = new UpdateService({
      db,
      settings: deps.settings,
      secretBox: deps.secretBox,
      build: config.build,
      apiUrl: config.githubApiUrl,
      envToken: config.githubToken,
      log,
    });
    this.installer = new UpdateInstaller({
      db,
      build: config.build,
      databaseUrl: config.databaseUrl,
      dataDir: config.dataDir,
      updates: this.updates,
      updaterUrl: config.updaterUrl,
      updaterToken: config.updaterToken,
      log,
    });
    this.backups = new BackupService({
      db,
      databaseUrl: config.databaseUrl,
      dataDir: config.dataDir,
      coreVersion: config.build.version || CORE_VERSION,
      settings: deps.settings,
      jobs: this.jobs,
      status: this.status,
      scheduler: this.scheduler,
      log,
    });
    this.selfmon = new SelfMonitor({
      db,
      pool: deps.pool,
      secretBox: deps.secretBox,
      settings: deps.settings,
      writeMetrics: (samples) => this.metrics.write('core', samples),
      counters: () => ({
        events: this.bus.published,
        crashes: this.modules.crashCount,
        wsClients: this.live.stats.sockets,
        notifyQueue: this.notify.queued,
      }),
      log,
    });
    this.live = new LiveHub({
      bus: this.bus,
      log,
      resolveWidget: (boardId, itemId) => this.resolveWidget(boardId, itemId),
      widgetData: (key, options, widgetId, integrationId) =>
        this.widgetData(key, options, widgetId, integrationId),
    });
  }

  /** A board item's widget: its type, and its options with the defaults filled in. */
  private async resolveWidget(boardId: number, itemId: string): Promise<ResolvedWidget> {
    const item = await this.boards.item(boardId, itemId);
    if (!item) return { ok: false, error: 'not_found' };
    if (item.kind !== 'widget' || !item.widget) return { ok: false, error: 'not_a_widget' };
    const type = this.contributions.widgets().find((w) => w.key === item.widget);
    if (!type) return { ok: false, error: 'module_unavailable' };
    return {
      ok: true,
      key: type.key,
      moduleId: type.moduleId,
      options: withDefaults(
        type.optionsSchema as { properties?: Record<string, unknown> } | undefined,
        item.options as Record<string, unknown>,
      ),
      hasData: Boolean(type.data),
      integrationId: item.integrationId,
      ...(type.combinesIntegrations && !item.integrationId ? { combines: true } : {}),
      ...(type.data?.intervalSec ? { intervalSec: type.data.intervalSec } : {}),
      ...(type.data?.staleAfterSec ? { staleAfterSec: type.data.staleAfterSec } : {}),
    };
  }

  private async widgetData(
    key: string,
    options: Record<string, unknown>,
    widgetId: string,
    integrationId?: number | null,
    asked: { actor?: Caller; params?: Record<string, string> } = {},
  ): Promise<unknown> {
    const moduleId = key.slice(0, key.indexOf('.'));
    const integration = integrationId
      ? await this.integrations.forWidget(integrationId, moduleId)
      : null;
    const type = this.contributions.widgets().find((w) => w.key === key);
    return this.contributions.widgetData(key, options as Record<string, Json>, {
      widgetId,
      integration,
      ...(type?.combinesIntegrations && !integrationId
        ? { integrations: await this.integrations.allForWidget(bindingTypes(type), moduleId) }
        : {}),
      ...asked,
    });
  }

  /** What a widget's element asks its provider for itself (`context.load`), for one user. */
  async widgetItemData(
    boardId: number,
    itemId: string,
    asked: { actor: Caller; params: Record<string, string> },
  ): Promise<unknown> {
    const w = await this.resolveWidget(boardId, itemId);
    if (!w.ok) throw new ContributionError('not_found', "That widget isn't on this board.");
    return this.widgetData(w.key, w.options, itemId, w.integrationId, asked);
  }

  /**
   * What an item's live video depends on: a viewer is cut off when it changes (another camera
   * chosen, the widget or its integration removed). Null: no such widget.
   */
  async videoKey(boardId: number, itemId: string): Promise<string | null> {
    const w = await this.resolveWidget(boardId, itemId);
    return w.ok ? JSON.stringify([w.key, w.options, w.integrationId ?? null]) : null;
  }

  /** Show a widget's live video to one viewer (no `actor`: signed out). Returns "stop". */
  async watchVideo(
    boardId: number,
    itemId: string,
    actor: Caller | undefined,
    viewer: VideoViewer,
  ): Promise<() => void> {
    const w = await this.resolveWidget(boardId, itemId);
    if (!w.ok) throw new ContributionError('not_found', "That widget isn't on this board.");
    const integration = w.integrationId
      ? await this.integrations.forWidget(w.integrationId, w.moduleId)
      : null;
    const { url, caCert, allow, ...how } = await this.contributions.widgetVideo(
      w.key,
      w.options as Record<string, Json>,
      { widgetId: itemId, integration, ...(actor ? { actor } : {}) },
    );
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const guard = addressGuard(host, allow);
    if (guard.denied) throw new ContributionError('failed', `Connecting to ${host} isn't allowed.`);
    return this.video.watch(
      {
        ...how,
        url,
        lookup: guard.lookup as never,
        ...(caCert ? { ca: trustedWith(caCert) } : {}),
      },
      viewer,
    );
  }

  /**
   * Official modules shipped in the image (Apps, Essentials, Needs attention) are installed and enabled once,
   * with their permissions approved: they come with Colony itself. Each is installed only
   * the first time it's seen, so one an admin uninstalls stays uninstalled.
   */
  async installBundled(): Promise<void> {
    const { log, settings } = this.deps;
    const wanted = await this.registry.autoInstall().catch((err: unknown) => {
      log.warn({ err }, 'bundled registry unreadable; skipping bundled modules');
      return [];
    });
    if (!wanted.length) return;
    const done = new Set((await settings.get()).bundledInstalled);
    let changed = false;
    for (const { id, version } of wanted) {
      if (done.has(id)) continue;
      if (!this.modules.get(id)) {
        try {
          const pkg = await this.registry.fetchBundled(id, version);
          await this.modules.install(pkg, {
            source: 'registry',
            approve: true,
            actor: { actorType: 'system', actorId: null },
          });
          log.info({ module: id, version }, 'installed bundled module');
        } catch (err) {
          log.warn(
            { err, module: id },
            'installing a bundled module failed; will retry next start',
          );
          continue;
        }
      }
      done.add(id);
      changed = true;
    }
    if (changed) await settings.update({ bundledInstalled: [...done] });
  }

  async start(): Promise<void> {
    const { db, log } = this.deps;
    // Before anything is scheduled: cron jobs take the zone when they are created.
    this.timezone = (await this.deps.settings.get()).timezone;
    await this.jobs.start();
    this.agentBuilds = await loadBuilds(this.deps.config.agentDir);
    await this.agents.init();
    await this.integrations.init();
    await this.boards.refreshWidgetHosts();
    await this.modules.init();
    await this.installBundled();
    this.checks.start();
    await this.alerts.start();
    await this.automations.start();
    await this.backups.start();
    this.selfmon.start();
    const housekeeping = (name: string, fn: () => Promise<unknown>) => () =>
      fn().catch((err: unknown) => log.warn({ err, task: name }, 'housekeeping failed'));
    this.scheduler.every(
      '1h',
      housekeeping('sessions', () => purgeExpiredSessions(db)),
      {
        owner: 'core',
        name: 'purge-sessions',
      },
    );
    this.scheduler.every(
      '1h',
      housekeeping('backup-status', () => this.backups.reportStatus()),
      { owner: 'core', name: 'backup-status' },
    );
    this.scheduler.every(
      '30s',
      housekeeping('alerts', () => this.alerts.evaluate()),
      { owner: 'core', name: 'alert-rules' },
    );
    this.scheduler.every(
      AUTOMATION_LIMITS.evalEveryMs,
      housekeeping('automations', () => this.automations.evaluate()),
      { owner: 'core', name: 'automations' },
    );
    this.scheduler.every(
      '5m',
      housekeeping('integrations', () => this.integrations.checkAll()),
      { owner: 'core', name: 'integration-health' },
    );
    // Update checks: the tick only checks once the configured interval has passed, so a new
    // interval applies without rescheduling. The first look comes a minute after start.
    const updates = housekeeping('updates', () => this.updates.tick());
    this.scheduler.every(UPDATE_TICK, updates, { owner: 'core', name: 'update-check' });
    this.#firstUpdateCheck = setTimeout(updates, 60_000);
    this.#firstUpdateCheck.unref();
    // An update the previous container handed to the updater: record how it ended. In the
    // background: after a rollback the updater waits for this core to be ready first.
    void this.installer
      .resume()
      .catch((err: unknown) => log.warn({ err }, 'update follow-up failed'));
    this.scheduler.cron(
      '17 3 * * *',
      async () => {
        // Each on its own: one that fails doesn't keep the others from running.
        await housekeeping('jobs', () => this.jobs.prune())();
        await housekeeping('actions', () => this.actions.prune())();
        await housekeeping('automations', () => this.automations.prune())();
        await housekeeping('notifications', () => this.notify.prune())();
        await housekeeping('module-logs', () => pruneModuleLogs(db))();
        await housekeeping('activity', () => pruneActivity(db))();
      },
      {
        owner: 'core',
        name: 'prune-jobs',
      },
    );
    this.started = true;
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    if (this.#firstUpdateCheck) clearTimeout(this.#firstUpdateCheck);
    this.installer.stop();
    this.live.stop();
    this.video.stop();
    this.agents.stop();
    this.checks.stop();
    this.alerts.stop();
    this.automations.stop();
    this.notify.stop();
    this.backups.stop();
    this.selfmon.stop();
    this.scheduler.cancelAll('core');
    await this.modules.shutdown();
    await this.jobs.stop();
  }
}

export const MODULE_LOG_LIMITS = {
  retentionDays: 7,
  /** Lines kept per module, whatever their age (a module that logs in a loop). */
  perModule: 50_000,
};

/** Drop module log lines past their retention, and the oldest beyond each module's limit. */
export async function pruneModuleLogs(db: Db, now = new Date()): Promise<void> {
  await db
    .delete(moduleLogs)
    .where(
      lt(moduleLogs.time, new Date(now.getTime() - MODULE_LOG_LIMITS.retentionDays * 86_400_000)),
    );
  const ids = await db.selectDistinct({ id: moduleLogs.moduleId }).from(moduleLogs);
  for (const { id } of ids) {
    await db.delete(moduleLogs).where(
      sql`${moduleLogs.moduleId} = ${id} AND ${moduleLogs.id} <= (
        SELECT l.id FROM ${moduleLogs} l WHERE l.module_id = ${id}
        ORDER BY l.id DESC OFFSET ${MODULE_LOG_LIMITS.perModule} LIMIT 1
      )`,
    );
  }
}

/** Top-level `default`s of an options schema under the stored options. */
function withDefaults(
  schema: { properties?: Record<string, unknown> } | undefined,
  options: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, p] of Object.entries(schema?.properties ?? {})) {
    const d = (p as { default?: unknown } | null)?.default;
    if (d !== undefined) out[k] = d;
  }
  return { ...out, ...options };
}
