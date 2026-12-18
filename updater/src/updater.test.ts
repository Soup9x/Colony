import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommandError, parseInspect, type ContainerState, type Docker } from './docker.js';
import { getValue, setValue } from './envfile.js';
import { createApi } from './server.js';
import { Updater, compareVersions, type RequestError } from './updater.js';

const BACKUP = '20301231T235959Z-pre-update-abc123';
const ENV = `# Colony settings
COLONY_PORT=8080
COLONY_VERSION=1.0.0
COLONY_MASTER_KEY=c2VjcmV0
`;

type Behavior = 'healthy' | 'crash' | 'hang';

/** A Docker that runs `colony` at whatever COLONY_VERSION the .env says, per `behavior`. */
class FakeDocker implements Docker {
  calls: string[] = [];
  behavior: Record<string, Behavior> = { '1.0.0': 'healthy', '1.1.0': 'healthy' };
  pullFails = false;
  colony: ContainerState;
  refresh: unknown = null;

  constructor(private envFile: string) {
    this.colony = this.#container('1.0.0');
  }
  /** Tags that are aliases, like the published `1` (latest 1.x). */
  aliases: Record<string, string> = { '1': '1.0.0' };
  #container(tag: string): ContainerState {
    return {
      id: tag,
      image: `ghcr.io/soup9x/colony:${tag}`,
      version: this.aliases[tag] ?? tag,
      running: true,
      status: 'running',
      health: 'starting',
      restartCount: 0,
      mounts: [],
    };
  }
  async compose(args: string[], env?: Record<string, string>) {
    this.calls.push([...(env ? [`COLONY_VERSION=${env.COLONY_VERSION}`] : []), ...args].join(' '));
    if (args[0] === 'pull' && this.pullFails) {
      throw new CommandError('docker compose pull failed', 'manifest unknown');
    }
    if (args[0] === 'up') {
      const v = getValue(await readFile(this.envFile, 'utf8'), 'COLONY_VERSION')!;
      this.colony = this.#container(v);
    }
    return '';
  }
  async inspect(name: string) {
    if (name === 'colony-updater') {
      return {
        ...this.#container('1.0.0'),
        image: 'ghcr.io/soup9x/colony-updater:1.0.0',
        mounts: [{ source: '/opt/colony', destination: dirname(this.envFile) }],
      };
    }
    // Each look moves the container along: healthy on the second look, or crashing.
    const c = this.colony;
    const b = this.behavior[c.version!] ?? 'hang';
    if (b === 'healthy') c.health = c.health === 'starting' ? 'starting-2' : 'healthy';
    if (b === 'crash') c.restartCount++;
    return { ...c };
  }
  async logsTail() {
    return 'Error: migration 0042 failed';
  }
  async startRefresh(opts: unknown) {
    this.refresh = opts;
  }
}

let dir: string;
let installDir: string;
let dataDir: string;
let docker: FakeDocker;
let updater: Updater;
let clock: number;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'colony-updater-'));
  installDir = join(dir, 'install');
  dataDir = join(dir, 'data');
  await mkdir(installDir);
  await mkdir(join(dataDir, 'backups', BACKUP), { recursive: true });
  await writeFile(join(dataDir, 'backups', BACKUP, 'manifest.json'), '{}');
  await writeFile(join(installDir, '.env'), ENV, { mode: 0o600 });
  docker = new FakeDocker(join(installDir, '.env'));
  clock = Date.UTC(2031, 0, 1);
});
afterEach(() => rm(dir, { recursive: true, force: true }));

function make(overrides: Partial<ConstructorParameters<typeof Updater>[0]> = {}) {
  updater = new Updater({
    docker,
    installDir,
    dataDir,
    healthTimeoutMs: 60_000,
    pollMs: 1000,
    log: () => {},
    now: () => new Date(clock),
    sleep: async (ms) => {
      clock += ms;
    },
    ...overrides,
  });
  return updater;
}

const env = async () => readFile(join(installDir, '.env'), 'utf8');
const request = { target: '1.1.0', from: '1.0.0', backup: BACKUP };

describe('the update procedure', () => {
  it('pulls, switches COLONY_VERSION, waits until healthy, then refreshes itself', async () => {
    const u = make();
    const job = await u.start(request);
    expect(job.state).toBe('pulling');
    await u.idle();
    expect(u.job?.state).toBe('done');
    expect(u.job?.error).toBeNull();
    expect(docker.calls).toEqual([
      'COLONY_VERSION=1.1.0 pull --quiet colony updater',
      'up -d --no-deps colony',
    ]);
    // Only the version line changed, and the file kept its mode.
    expect(await env()).toBe(ENV.replace('COLONY_VERSION=1.0.0', 'COLONY_VERSION=1.1.0'));
    expect((await stat(join(installDir, '.env'))).mode & 0o777).toBe(0o600);
    expect(docker.refresh).toEqual({
      image: 'ghcr.io/soup9x/colony-updater:1.1.0',
      installSource: '/opt/colony',
      installDir,
    });
    expect(u.job?.steps.map((s) => s.state)).toEqual(['pulling', 'switching', 'starting', 'done']);
    // Saved for after a restart.
    const saved = JSON.parse(await readFile(join(dataDir, 'updater', 'job.json'), 'utf8'));
    expect(saved.state).toBe('done');
  });

  it('changes nothing when the new version can’t be downloaded', async () => {
    docker.pullFails = true;
    const u = make();
    await u.start(request);
    await u.idle();
    expect(u.job?.state).toBe('failed');
    expect(u.job?.error).toMatch(
      /Couldn't download Colony 1\.1\.0; nothing was changed.*manifest unknown/,
    );
    expect(await env()).toBe(ENV);
    expect(docker.calls).toHaveLength(1);
  });

  it('rolls back when the new version keeps crashing, and asks for the backup back', async () => {
    docker.behavior['1.1.0'] = 'crash';
    const u = make();
    await u.start(request);
    await u.idle();
    expect(u.job?.state).toBe('rolled-back');
    expect(u.job?.error).toBe('Colony 1.1.0 keeps stopping (restarted 3 times).');
    expect(u.job?.logs).toContain('migration 0042 failed');
    expect(docker.calls.slice(1)).toEqual([
      'up -d --no-deps colony',
      'up -d --no-deps --force-recreate colony',
    ]);
    expect(await env()).toBe(ENV);
    const restore = JSON.parse(await readFile(join(dataDir, 'restore', 'pending.json'), 'utf8'));
    expect(restore.backup).toBe(BACKUP);
    expect(restore.reason).toMatch(/^Update to 1\.1\.0 failed: Colony 1\.1\.0 keeps stopping/);
    expect(docker.refresh).toBeNull();
  });

  it('rolls back when the new version never gets ready, and says so if going back fails too', async () => {
    docker.behavior['1.1.0'] = 'hang';
    docker.behavior['1.0.0'] = 'hang';
    const u = make();
    await u.start(request);
    await u.idle();
    expect(u.job?.state).toBe('failed');
    expect(u.job?.error).toMatch(
      /^Colony 1\.1\.0 wasn't ready within 1 minutes\. Going back to 1\.0\.0 didn't work either: Colony 1\.0\.0 wasn't ready within 1 minutes\..*20301231T235959Z-pre-update-abc123/,
    );
  });

  it('puts back the exact tag that was there (an alias such as "1")', async () => {
    await writeFile(
      join(installDir, '.env'),
      ENV.replace('COLONY_VERSION=1.0.0', 'COLONY_VERSION=1'),
    );
    docker.behavior['1.1.0'] = 'crash';
    const u = make();
    await u.start(request);
    await u.idle();
    expect(getValue(await env(), 'COLONY_VERSION')).toBe('1');
  });

  it('refuses requests it shouldn’t run', async () => {
    const u = make();
    const code = (p: Promise<unknown>) =>
      p.then(
        () => 'ok',
        (e: RequestError) => e.code,
      );
    expect(await code(u.start({ ...request, target: '1.1' }))).toBe('bad_request');
    expect(await code(u.start({ ...request, target: '1.1.0; rm -rf /' }))).toBe('bad_request');
    expect(await code(u.start({ ...request, target: '1.0.0' }))).toBe('not_newer');
    expect(await code(u.start({ ...request, target: '0.9.0' }))).toBe('not_newer');
    expect(await code(u.start({ ...request, backup: '../../etc' }))).toBe('bad_request');
    expect(await code(u.start({ ...request, backup: BACKUP.replace('abc123', 'def456') }))).toBe(
      'no_backup',
    );
    expect(await code(u.start({ ...request, from: '1.0.1', target: '1.1.0' }))).toBe(
      'version_mismatch',
    );
    await writeFile(
      join(installDir, '.env'),
      ENV.replace('COLONY_VERSION=1.0.0', 'COLONY_VERSION=local'),
    );
    expect(await code(u.start(request))).toBe('local_build');
    await writeFile(join(installDir, '.env'), ENV);
    docker.behavior['1.1.0'] = 'hang';
    const first = u.start(request);
    expect(await code(u.start(request))).toBe('busy');
    await first;
    await u.idle();
    expect(docker.calls.filter((c) => c.startsWith('COLONY_VERSION'))).toHaveLength(1);
  });

  it('marks a job left half-way (the updater was stopped) as failed when it starts again', async () => {
    await mkdir(join(dataDir, 'updater'), { recursive: true });
    await writeFile(
      join(dataDir, 'updater', 'job.json'),
      JSON.stringify({ id: 'x', state: 'starting', backup: BACKUP, steps: [] }),
    );
    const u = make();
    await u.load();
    expect(u.job?.state).toBe('failed');
    expect(u.job?.error).toMatch(/stopped during the update \(while starting\)/);
  });
});

describe('the API', () => {
  it('needs the token for everything but /healthz, and starts updates', async () => {
    const token = 'x'.repeat(40);
    const server = createApi({ updater: make(), token, version: '1.0.0' });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const auth = { authorization: `Bearer ${token}` };
    try {
      expect((await fetch(`${base}/healthz`)).status).toBe(200);
      expect((await fetch(`${base}/v1/status`)).status).toBe(401);
      expect(
        (await fetch(`${base}/v1/status`, { headers: { authorization: 'Bearer nope' } })).status,
      ).toBe(401);
      const s = await (await fetch(`${base}/v1/status`, { headers: auth })).json();
      expect(s).toEqual({ version: '1.0.0', busy: false, job: null });
      const bad = await fetch(`${base}/v1/update`, { method: 'POST', headers: auth, body: '[]' });
      expect(bad.status).toBe(400);
      const r = await fetch(`${base}/v1/update`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify(request),
      });
      expect(r.status).toBe(202);
      expect(((await r.json()) as { job: { target: string } }).job.target).toBe('1.1.0');
      await updater.idle();
      const after = (await (await fetch(`${base}/v1/status`, { headers: auth })).json()) as {
        job: { state: string };
      };
      expect(after.job.state).toBe('done');
    } finally {
      server.close();
    }
  });
});

describe('helpers', () => {
  it('edits one .env line and nothing else, and refuses odd values', () => {
    expect(setValue(ENV, 'COLONY_VERSION', '2.0.0')).toBe(ENV.replace('1.0.0', '2.0.0'));
    expect(setValue('A=1\n', 'B', '2')).toBe('A=1\nB=2\n');
    expect(() => setValue(ENV, 'COLONY_VERSION', '1\nCOLONY_MASTER_KEY=x')).toThrow();
    expect(getValue('X="quoted"\n', 'X')).toBe('quoted');
  });

  it('compares versions numerically', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0);
  });

  it('reads what it needs from docker inspect', () => {
    const c = parseInspect(
      JSON.stringify([
        {
          Id: 'abc',
          Config: {
            Image: 'ghcr.io/soup9x/colony:1.2.3',
            Env: ['A=1', 'COLONY_BUILD_VERSION=1.2.3'],
          },
          State: { Running: true, Status: 'running', Health: { Status: 'healthy' } },
          RestartCount: 1,
          Mounts: [{ Source: '/opt/colony', Destination: '/opt/colony' }],
        },
      ]),
    );
    expect(c).toMatchObject({ version: '1.2.3', health: 'healthy', restartCount: 1 });
  });
});
