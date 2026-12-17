import { loadConfig } from './config.js';
import { createDb, waitForDb } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { resolveMasterKey } from './secrets/masterKey.js';
import { box, ensureSetupCode } from './setup/setupCode.js';
import { buildApp, type AppState } from './server/app.js';
import { CORE_VERSION } from './version.js';

/**
 * Startup order (ARCHITECTURE §4.3): config → master key → wait for DB → backup + migrate
 * → services → HTTP. HTTP starts listening early so /healthz answers while we migrate;
 * /readyz only turns green at the end.
 */
async function main() {
  const config = loadConfig();
  const state: AppState = { ready: false };
  const { pool, db } = createDb(config.databaseUrl);
  const app = await buildApp({ config, pool, state });
  const log = app.log;

  log.info({ version: CORE_VERSION, safeMode: config.safeMode }, 'colony starting');
  const masterKey = await resolveMasterKey(config.masterKeyEnv, config.dataDir);
  if (masterKey.source === 'generated') {
    log.warn('generated a new secrets master key in the data volume; download the recovery kit');
  }

  await app.listen({ port: config.listenPort, host: config.listenHost });

  await waitForDb(config.databaseUrl, {
    onRetry: (err, n) => log.warn({ attempt: n, err: err.message }, 'waiting for database'),
  });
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

  state.ready = true;
  log.info('colony ready');

  const shutdown = async (signal: string) => {
    log.info({ signal }, 'shutting down');
    state.ready = false;
    await app.close();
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
