import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { realDocker } from './docker.js';
import { createApi } from './server.js';
import { Updater } from './updater.js';

/**
 * colony-updater (docs/PLAN.md Phase 6, docs/INSTALL.md "Updating from the web UI").
 *
 *   serve    (default) the API Colony calls to update itself
 *   refresh  recreate the updater's own container on the image of the version Colony now
 *            runs; started by the updater after an update, as a one-off container
 */
const log = (msg: string, o: object = {}) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), msg, ...o }));

const installDir = process.env.COLONY_INSTALL_DIR || '/install';
const dataDir = process.env.COLONY_UPDATER_DATA_DIR || '/colony-data';
const version = process.env.COLONY_BUILD_VERSION || '0.0.0-dev';

async function main(mode: string) {
  const docker = realDocker(installDir);
  if (!(await stat(join(installDir, 'docker-compose.yml')).catch(() => null))) {
    throw new Error(`no docker-compose.yml in ${installDir}: the install folder isn't mounted`);
  }

  if (mode === 'refresh') {
    log('recreating the updater container');
    await docker.compose(['up', '-d', '--no-deps', 'updater']);
    log('updater recreated');
    return;
  }

  const token = process.env.COLONY_UPDATER_TOKEN ?? '';
  if (token.length < 32) {
    throw new Error(
      'COLONY_UPDATER_TOKEN is missing or too short (install.sh generates it in .env)',
    );
  }
  const healthTimeoutS = Number(process.env.COLONY_UPDATER_HEALTH_TIMEOUT || 900);
  const updater = new Updater({
    docker,
    installDir,
    dataDir,
    healthTimeoutMs: healthTimeoutS * 1000,
    pollMs: 3000,
    log,
  });
  await updater.load();
  const port = Number(process.env.COLONY_UPDATER_PORT || 8090);
  const server = createApi({ updater, token, version });
  server.listen(port, '0.0.0.0', () =>
    log('colony-updater listening', { port, version, installDir }),
  );

  const stop = () => {
    log('stopping');
    server.close();
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

main(process.argv[2] ?? 'serve').catch((err: unknown) => {
  log('colony-updater failed', { err: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
