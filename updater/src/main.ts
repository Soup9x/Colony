import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureAgentKey } from './agentKey.js';
import { realDocker } from './docker.js';
import { realGit } from './git.js';
import { createApi } from './server.js';
import { Updater } from './updater.js';

/**
 * colony-updater (docs/PLAN.md Phase 6, docs/INSTALL.md "Updating from the web UI").
 *
 *   serve    (default) the API Colony calls to update itself
 *   agent-key  create the install's agent signing key if there is none, and print its id
 *            (install.sh --build runs this in a one-off container, with the install folder)
 *   refresh  recreate the updater's own container on the image of the version Colony now
 *            runs; started by the updater after an update, as a one-off container
 */
const log = (msg: string, o: object = {}) =>
  console.log(JSON.stringify({ time: new Date().toISOString(), msg, ...o }));

const installDir = process.env.COLONY_INSTALL_DIR || '/install';
const dataDir = process.env.COLONY_UPDATER_DATA_DIR || '/colony-data';
const version = process.env.COLONY_BUILD_VERSION || '0.0.0-dev';
// Installs built from a clone: the clone, mounted at the same path as on the host.
const sourceDir = process.env.COLONY_SOURCE_DIR || null;

async function main(mode: string) {
  if (mode === 'agent-key') {
    // Only the id goes to stdout: install.sh reads it.
    console.log((await ensureAgentKey(installDir)).id);
    return;
  }
  const docker = realDocker(installDir);
  if (!(await stat(join(installDir, 'docker-compose.yml')).catch(() => null))) {
    throw new Error(`no docker-compose.yml in ${installDir}: the install folder isn't mounted`);
  }

  if (mode === 'refresh') {
    log('recreating the updater container');
    // Here the install folder is at its host path (startRefresh): the new updater gets it at
    // that same path, also on installs whose .env predates COLONY_INSTALL_DIR.
    await docker.compose(['up', '-d', '--no-deps', 'updater'], { COLONY_INSTALL_DIR: installDir });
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
  const hasClone =
    sourceDir !== null && (await stat(join(sourceDir, '.git')).catch(() => null)) !== null;
  if (sourceDir && !hasClone) log('COLONY_SOURCE_DIR is set but is not a git clone', { sourceDir });
  const updater = new Updater({
    docker,
    installDir,
    dataDir,
    git: hasClone ? realGit(sourceDir!) : null,
    sourceDir: hasClone ? sourceDir : null,
    healthTimeoutMs: healthTimeoutS * 1000,
    pollMs: 3000,
    log,
  });
  await updater.load();
  const port = Number(process.env.COLONY_UPDATER_PORT || 8090);
  const server = createApi({ updater, token, version });
  server.listen(port, '0.0.0.0', () =>
    log('colony-updater listening', {
      port,
      version,
      installDir,
      sourceDir: hasClone ? sourceDir : null,
    }),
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
