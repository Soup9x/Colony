import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { AGENT_KEY_FILE } from './agentKey.js';

const exec = promisify(execFile);

/** What the updater needs to know about a container. */
export interface ContainerState {
  id: string;
  /** e.g. ghcr.io/soup9x/colony:1.2.3 */
  image: string;
  /** The image's id (sha256:…), whatever tags point at it now. */
  imageId: string;
  /** COLONY_BUILD_VERSION baked into the image (deploy/Dockerfile). */
  version: string | null;
  /** COLONY_BUILD_SHA: the commit a build from a clone was made from. */
  sha: string | null;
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
  /** `docker build` of the clone (builds from a clone only). */
  build(opts: BuildOptions): Promise<void>;
  /** `docker tag`: an image id or name gets another name. */
  tag(source: string, name: string): Promise<void>;
  /** The id (sha256:…) of the image a name points at, or null when there is none. */
  imageId(name: string): Promise<string | null>;
  /**
   * `docker image rm`, never forced: a name, or an id that no name points at (one that still
   * has a name is left alone). True when the image is gone or was left on purpose, false when
   * Docker wouldn't remove it yet (a container still uses it).
   */
  removeImage(image: string): Promise<boolean>;
}

export interface BuildOptions {
  /** The clone (the build context), and its Dockerfile relative to it. */
  context: string;
  dockerfile: string;
  target?: string;
  tag: string;
  args: Record<string, string>;
  /**
   * The install's agent signing key (agentKey.ts), passed as the BuildKit secret
   * `agent_signing_key`: the build reads it, no image layer keeps it.
   */
  agentKey?: string;
}

/** Image names and build arguments the updater passes on: nothing that reads as an option. */
const IMAGE = /^[a-z0-9][a-z0-9._/:-]{0,250}$/;
const IMAGE_ID = /^sha256:[0-9a-f]{64}$/;
const BUILD_ARG = /^[A-Z][A-Z0-9_]{0,60}$/;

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

const noSuchImage = (err: unknown) =>
  err instanceof CommandError && /no such image/i.test(err.output);

export const tail = (s: string, lines: number) => s.split('\n').slice(-lines).join('\n');

type Inspect = {
  Id: string;
  Image: string;
  Config: { Image: string; Env: string[] | null };
  State: { Running: boolean; Status: string; Health?: { Status: string } };
  RestartCount: number;
  Mounts: { Source: string; Destination: string }[] | null;
};

export function parseInspect(raw: string): ContainerState | null {
  const [c] = JSON.parse(raw) as Inspect[];
  if (!c) return null;
  const env = c.Config.Env ?? [];
  const val = (k: string) => {
    const e = env.find((x) => x.startsWith(`${k}=`));
    return e ? e.slice(k.length + 1) : null;
  };
  return {
    id: c.Id,
    image: c.Config.Image,
    imageId: c.Image,
    version: val('COLONY_BUILD_VERSION'),
    sha: val('COLONY_BUILD_SHA') || null,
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
    // The install folder goes in at its path on the host, whatever path this container uses:
    // `docker compose` there resolves the updater's `.` mount from the folder it runs in, and
    // a path that only exists in here (an install without COLONY_INSTALL_DIR in .env mounts
    // it at /install) would give the new updater an empty folder from the host.
    startRefresh: async ({ image, installSource }) => {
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
        `${installSource}:${installSource}`,
        '-e',
        `COLONY_INSTALL_DIR=${installSource}`,
        image,
        'refresh',
      ]);
    },
    build: async (o) => {
      if (!IMAGE.test(o.tag)) throw new Error(`bad image name: ${o.tag}`);
      const args = Object.entries(o.args).flatMap(([k, v]) => {
        if (!BUILD_ARG.test(k) || /[\n\r\0]/.test(v)) throw new Error(`bad build argument: ${k}`);
        return ['--build-arg', `${k}=${v}`];
      });
      if (o.agentKey !== undefined && o.agentKey !== join(installDir, AGENT_KEY_FILE)) {
        throw new Error('bad agent key path');
      }
      await docker([
        'build',
        '--quiet',
        '-f',
        join(o.context, o.dockerfile),
        ...(o.target ? ['--target', o.target] : []),
        ...args,
        ...(o.agentKey ? ['--secret', `id=agent_signing_key,src=${o.agentKey}`] : []),
        '-t',
        o.tag,
        o.context,
      ]);
    },
    tag: async (source, name) => {
      if (!(IMAGE.test(source) || IMAGE_ID.test(source)) || !IMAGE.test(name)) {
        throw new Error(`bad image name: ${source} → ${name}`);
      }
      await docker(['tag', source, name]);
    },
    imageId: async (name) => {
      if (!IMAGE.test(name)) throw new Error(`bad image name: ${name}`);
      try {
        const id = (await docker(['image', 'inspect', '--format', '{{.Id}}', name])).trim();
        return IMAGE_ID.test(id) ? id : null;
      } catch {
        return null;
      }
    },
    removeImage: async (image) => {
      if (IMAGE_ID.test(image)) {
        // By id only what has no name left: `rm <id>` would also take an image's last name.
        let names: string;
        try {
          names = (
            await docker(['image', 'inspect', '--format', '{{len .RepoTags}}', image])
          ).trim();
        } catch (err) {
          return noSuchImage(err);
        }
        if (names !== '0') return true;
      } else if (!IMAGE.test(image)) {
        throw new Error(`bad image name: ${image}`);
      }
      try {
        await docker(['image', 'rm', image]);
        return true;
      } catch (err) {
        return noSuchImage(err);
      }
    },
  };
}
