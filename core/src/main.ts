import { createLimiters } from './auth/rateLimit.js';
import { loadConfig } from './config.js';
import { createDb, waitForDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { restorePending, takeRestoreRecords } from './backup/backups.js';
import { recordActivity } from './activity/activity.js';
import { Hub } from './hub/hub.js';
import { DevModuleWatcher } from './modules/devWatch.js';
import { resolveMasterKey } from './secrets/masterKey.js';
import { SecretBox } from './secrets/secretBox.js';
import { SettingsStore } from './settings/settings.js';
import { box, ensureSetupCode } from './setup/setupCode.js';
import { buildApp, type AppState } from './server/app.js';
import { CORE_VERSION } from './version.js';
import { loadOrCreateCert } from './agents/cert.js';
import { createSniffingServer } from './agents/sniff.js';

/**
 * Startup order (ARCHITECTURE §4.3): config → master key → wait for DB → restore a backup if
 * one was requested (updater rollback) → backup + migrate → services → HTTP. HTTP starts listening early so /healthz answers while we migrate;
 * /readyz only turns green at the end.
 */
async function main() {
  const config = loadConfig();
  const state: AppState = { ready: false };
  const { pool, db } = createDb(config.databaseUrl);
  const masterKey = await resolveMasterKey(config.masterKeyEnv, config.dataDir);
  const secretBox = new SecretBox(masterKey.key);
  const settings = new SettingsStore(db);
  // Colony's own certificate for agents (and HTTPS on the same port). Without it Colony
  // still serves plain HTTP; agents then need a reverse proxy with a real certificate.
  const agentCert = await loadOrCreateCert(config.dataDir).catch((err: unknown) => {
    console.error(
      'agent certificate (Colony serves plain HTTP only until this is fixed):',
      err instanceof Error ? err.message : err,
    );
    return null;
  });
  type HubLog = ConstructorParameters<typeof Hub>[0]['log'];
  const hubLog: { current: HubLog | null } = { current: null };
  const hub = new Hub({
    config,
    db,
    pool,
    secretBox,
    settings,
    log: {
      info: (o, m) => hubLog.current?.info(o, m),
      warn: (o, m) => hubLog.current?.warn(o, m),
      error: (o, m) => hubLog.current?.error(o, m),
    },
  });
  const app = await buildApp({
    config,
    pool,
    db,
    state,
    masterKey: masterKey.key,
    secretBox,
    settings,
    limiters: createLimiters(),
    hub,
    agentCert,
  });
  const log = app.log;
  hubLog.current = log.child({ component: 'hub' });

  log.info({ version: CORE_VERSION, safeMode: config.safeMode }, 'colony starting');
  if (masterKey.source === 'generated') {
    log.warn('generated a new secrets master key in the data volume; download the recovery kit');
  }

  // One port for everything (ARCHITECTURE §8.1): a TLS ClientHello goes to the TLS server
  // with Colony's certificate, anything else is plain HTTP; both reach the same app.
  await app.ready();
  const front = createSniffingServer({
    http: app.server,
    tls: agentCert,
    onTlsError: (err) => log.debug({ err: err.message }, 'TLS handshake failed'),
  });
  await new Promise<void>((resolve, reject) => {
    front.once('error', reject);
    front.listen(config.listenPort, config.listenHost, () => resolve());
  });
  log.info(
    { port: config.listenPort, host: config.listenHost, agentTls: Boolean(agentCert) },
    'listening (HTTP, and TLS for agents on the same port)',
  );

  await waitForDb(config.databaseUrl, {
    onRetry: (err, n) => log.warn({ attempt: n, err: err.message }, 'waiting for database'),
  });
  // Before anything uses the database: a rollback asks for its backup back this way.
  await restorePending({ databaseUrl: config.databaseUrl, dataDir: config.dataDir, log });
  const migration = await runMigrations({
    databaseUrl: config.databaseUrl,
    dataDir: config.dataDir,
    coreVersion: CORE_VERSION,
    log,
  });
  if (migration.previousVersion && migration.previousVersion !== CORE_VERSION) {
    log.info({ from: migration.previousVersion, to: CORE_VERSION }, 'colony upgraded');
  }

  const setup = await ensureSetupCode(db, config.dataDir);
  if (setup.status === 'pending') {
    // Plain stdout (not JSON) so it is readable in `docker logs colony`.
    console.log(
      '\n' +
        box([
          'Colony is ready for first-run setup.',
          '',
          `Setup code:  ${setup.code}`,
          '',
          'Open Colony in your browser and enter this code.',
          'Show it again: docker exec colony colony setup-code',
        ]) +
        '\n',
    );
  }

  for (const r of await takeRestoreRecords(config.dataDir)) {
    await recordActivity(
      db,
      {
        actorType: 'system',
        action: 'backup.restore',
        subject: r.backup,
        result: 'ok',
        details: { reason: r.reason, label: r.manifest.label, restoredAt: r.restoredAt },
      },
      log,
    );
  }
  await hub.start();
  // Any change of version (or, for builds from a clone, of commit) since the last start.
  void hub.installer
    .noteStart(
      migration.previousVersion && migration.previousVersion !== CORE_VERSION
        ? migration.previousVersion
        : null,
    )
    .catch((err: unknown) => log.warn({ err }, 'could not record the upgrade'));
  if (config.safeMode) log.warn('safe mode: modules are not started');
  const devWatcher =
    config.moduleDevDir && !config.safeMode
      ? new DevModuleWatcher({
          dir: config.moduleDevDir,
          modules: hub.modules,
          log: log.child({ component: 'module-dev' }),
        })
      : null;
  await devWatcher?.start();

  await settings.get(); // cached from here on: which proxies are trusted is asked per request
  state.ready = true;
  log.info('colony ready');

  const shutdown = async (signal: string) => {
    log.info({ signal }, 'shutting down');
    state.ready = false;
    hub.agents.stop();
    front.close();
    app.server.closeAllConnections();
    await app.close().catch(() => {});
    await devWatcher?.stop();
    await hub.stop().catch((err: unknown) => log.error({ err }, 'hub shutdown failed'));
    await pool.end();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('colony failed to start:', err instanceof Error ? err.message : err);
  process.exit(1);
});
