import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** What the updater needs to know about a container. */
export interface ContainerState {
  id: string;
  /** e.g. ghcr.io/soup9x/colony:1.2.3 */
  image: string;
  /** COLONY_BUILD_VERSION baked into the image (deploy/Dockerfile). */
  version: string | null;
  running: boolean;
  status: string;
  health: string | null;
  restartCount: number;
  mounts: { source: string; destination: string }[];
}

/**
 * Every Docker command the updater can run. Nothing here takes a command line from outside:
 * the arguments are fixed, except service names and version tags, which the procedure checks.
 */
export interface Docker {
  /** `docker compose` on the install (its docker-compose.yml and .env). */
  compose(args: string[], env?: Record<string, string>): Promise<string>;
  inspect(container: string): Promise<ContainerState | null>;
  logsTail(container: string, lines: number): Promise<string>;
  /** Start the one-off container that recreates the updater on its new image. */
  startRefresh(opts: { image: string; installSource: string; installDir: string }): Promise<void>;
}

export class CommandError extends Error {
  constructor(
    message: string,
    readonly output: string,
  ) {
    super(message);
  }
}

// Compose reads the install's .env; nothing from the updater's own environment may override
// it (shell variables win over .env), so commands get a bare environment.
const bareEnv = () => ({
  PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
  HOME: process.env.HOME ?? '/root',
  ...(process.env.DOCKER_HOST ? { DOCKER_HOST: process.env.DOCKER_HOST } : {}),
});

async function docker(args: string[], env: Record<string, string> = {}): Promise<string> {
  try {
    const r = await exec('docker', args, {
      env: { ...bareEnv(), ...env },
      maxBuffer: 8 * 1024 * 1024,
      timeout: 30 * 60_000,
    });
    return r.stdout;
  } catch (err) {
    const e = err as { stderr?: string; stdout?: string; message: string };
    const output = `${e.stdout ?? ''}${e.stderr ?? ''}`.trim();
    throw new CommandError(`docker ${args.slice(0, 3).join(' ')} failed`, tail(output, 40));
  }
}

export const tail = (s: string, lines: number) => s.split('\n').slice(-lines).join('\n');

type Inspect = {
  Id: string;
  Config: { Image: string; Env: string[] | null };
  State: { Running: boolean; Status: string; Health?: { Status: string } };
  RestartCount: number;
  Mounts: { Source: string; Destination: string }[] | null;
};

export function parseInspect(raw: string): ContainerState | null {
  const [c] = JSON.parse(raw) as Inspect[];
  if (!c) return null;
  const env = c.Config.Env ?? [];
  const v = env.find((e) => e.startsWith('COLONY_BUILD_VERSION='));
  return {
    id: c.Id,
    image: c.Config.Image,
    version: v ? v.slice('COLONY_BUILD_VERSION='.length) : null,
    running: c.State.Running,
    status: c.State.Status,
    health: c.State.Health?.Status ?? null,
    restartCount: c.RestartCount,
    mounts: (c.Mounts ?? []).map((m) => ({ source: m.Source, destination: m.Destination })),
  };
}

export function realDocker(installDir: string): Docker {
  const project = [
    'compose',
    '--project-directory',
    installDir,
    '-f',
    join(installDir, 'docker-compose.yml'),
  ];
  return {
    compose: (args, env) => docker([...project, ...args], env),
    inspect: async (container) => {
      try {
        return parseInspect(await docker(['inspect', '--type', 'container', container]));
      } catch {
        return null;
      }
    },
    logsTail: async (container, lines) => {
      try {
        // docker logs writes the container's stderr to ours: merge them.
        const r = await exec('docker', ['logs', '--tail', String(lines), container], {
          env: bareEnv(),
          maxBuffer: 4 * 1024 * 1024,
        });
        return `${r.stdout}${r.stderr}`.trim();
      } catch {
        return '';
      }
    },
    startRefresh: async ({ image, installSource, installDir }) => {
      await docker(['rm', '-f', 'colony-updater-refresh']).catch(() => '');
      await docker([
        'run',
        '-d',
        '--rm',
        '--name',
        'colony-updater-refresh',
        '-v',
        '/var/run/docker.sock:/var/run/docker.sock',
        '-v',
        `${installSource}:${installDir}`,
        '-e',
        `COLONY_INSTALL_DIR=${installDir}`,
        image,
        'refresh',
      ]);
    },
  };
}
