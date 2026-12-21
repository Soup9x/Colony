import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CommandError,
  parseInspect,
  type BuildOptions,
  type ContainerState,
  type Docker,
} from './docker.js';
import type { Git } from './git.js';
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
      imageId: `sha256:${tag}`,
      version: this.aliases[tag] ?? tag,
      sha: null,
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
  async build() {
    throw new Error('release installs never build');
  }
  async tag() {
    throw new Error('release installs never tag');
  }
  /** name → image id, for the names a test cares about. */
  images: Record<string, string> = {};
  async imageId(name: string) {
    return this.images[name] ?? null;
  }
  /** Images a container still runs on: Docker won't remove those. */
  inUse = new Set<string>(['ghcr.io/soup9x/colony-updater:1.0.0']);
  removed: string[] = [];
  async removeImage(image: string) {
    if (this.inUse.has(image)) return false;
    this.removed.push(image);
    return true;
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

  it('removes the previous version’s images after the update, its own once it has moved', async () => {
    const u = make();
    await u.start(request);
    await u.idle();
    // Colony's previous image goes; the updater still runs on its own.
    expect(docker.removed).toEqual(['ghcr.io/soup9x/colony:1.0.0']);
    expect(u.job?.superseded).toEqual(['ghcr.io/soup9x/colony-updater:1.0.0']);
    // The refreshed updater starts, on the new image: now the old one can go.
    docker.inUse.clear();
    const next = make();
    await next.load();
    expect(docker.removed).toEqual([
      'ghcr.io/soup9x/colony:1.0.0',
      'ghcr.io/soup9x/colony-updater:1.0.0',
    ]);
    expect(next.job?.superseded).toEqual([]);
    // And nothing is tried twice.
    await make().load();
    expect(docker.removed).toHaveLength(2);
  });

  it('removes the alias the installer pulled (“1”) while it still means the old version', async () => {
    docker.inUse.clear();
    docker.images = {
      'ghcr.io/soup9x/colony:1.0.0': 'sha256:old',
      'ghcr.io/soup9x/colony:1': 'sha256:old',
      'ghcr.io/soup9x/colony:1.0': 'sha256:other',
      'ghcr.io/soup9x/colony-updater:1.0.0': 'sha256:u-old',
      'ghcr.io/soup9x/colony-updater:1': 'sha256:u-newer',
    };
    const u = make();
    await u.start(request);
    await u.idle();
    expect(docker.removed).toEqual([
      'ghcr.io/soup9x/colony:1',
      'ghcr.io/soup9x/colony:1.0.0',
      'ghcr.io/soup9x/colony-updater:1.0.0',
    ]);
  });

  it('removes an alias and the version it stood for, and the mirror’s names', async () => {
    await writeFile(
      join(installDir, '.env'),
      `${ENV.replace('COLONY_VERSION=1.0.0', 'COLONY_VERSION=1')}COLONY_IMAGE=mirror/colony\n`,
    );
    docker.inUse.clear();
    const u = make();
    await u.start(request);
    await u.idle();
    expect(docker.removed).toEqual([
      'mirror/colony:1',
      'mirror/colony:1.0.0',
      'ghcr.io/soup9x/colony-updater:1',
      'ghcr.io/soup9x/colony-updater:1.0.0',
    ]);
  });

  it('keeps the previous version’s images when the update is rolled back or fails', async () => {
    docker.behavior['1.1.0'] = 'crash';
    docker.inUse.clear();
    const u = make();
    await u.start(request);
    await u.idle();
    expect(u.job?.state).toBe('rolled-back');
    // Only what didn't start goes.
    expect(docker.removed).toEqual([
      'ghcr.io/soup9x/colony:1.1.0',
      'ghcr.io/soup9x/colony-updater:1.1.0',
    ]);

    docker.removed = [];
    docker.behavior['1.0.0'] = 'hang';
    const v = make();
    await v.start(request);
    await v.idle();
    expect(v.job?.state).toBe('failed');
    expect(docker.removed).toEqual([]);
    docker.pullFails = true;
    docker.colony = { ...docker.colony, version: '1.0.0' };
    const w = make();
    await w.start(request);
    await w.idle();
    expect(w.job?.error).toMatch(/nothing was changed/);
    expect(docker.removed).toEqual([]);
  });

  it('checks a request without starting it: the same refusals, no backup needed', async () => {
    const u = make();
    const code = (p: Promise<unknown>) =>
      p.then(
        () => 'ok',
        (e: RequestError) => e.code,
      );
    const { backup: _backup, ...ask } = request;
    expect(await code(u.check(ask))).toBe('ok');
    expect(await code(u.check({ ...ask, target: '1.1.0; reboot' }))).toBe('bad_request');
    expect(await code(u.check({ ...ask, target: '0.9.0' }))).toBe('not_newer');
    expect(await code(u.check({ ...ask, from: '1.0.1' }))).toBe('version_mismatch');
    await writeFile(
      join(installDir, '.env'),
      ENV.replace('COLONY_VERSION=1.0.0', 'COLONY_VERSION=local'),
    );
    expect(await code(u.check(ask))).toBe('local_build');
    await writeFile(join(installDir, '.env'), ENV);
    // Nothing happened: no job, no Docker command, .env as it was.
    expect(u.job).toBeNull();
    expect(u.busy).toBe(false);
    expect(docker.calls).toEqual([]);
    expect(await env()).toBe(ENV);
    // While an update runs, the answer is "busy".
    docker.behavior['1.1.0'] = 'hang';
    await u.start(request);
    expect(await code(u.check(ask))).toBe('busy');
    await u.idle();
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
      // The check before the backup: yes or the refusal, and nothing starts.
      const check = (body: object, headers: Record<string, string> = auth) =>
        fetch(`${base}/v1/check`, { method: 'POST', headers, body: JSON.stringify(body) });
      expect((await check({ target: '1.1.0', from: '1.0.0' }, {})).status).toBe(401);
      const yes = await check({ target: '1.1.0', from: '1.0.0' });
      expect([yes.status, await yes.json()]).toEqual([200, { ok: true }]);
      const no = await check({ target: '1.1.0', from: '0.9.0' });
      expect([no.status, ((await no.json()) as { error: string }).error]).toEqual([
        409,
        'version_mismatch',
      ]);
      expect(updater.job).toBeNull();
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

// ---- builds from a clone ----------------------------------------------------------------

const C = (n: number) =>
  String(n)
    .repeat(40)
    .slice(0, 40)
    .replace(/[^0-9a-f]/g, 'a');
const [A, B, D] = [C(1), C(2), C(3)];
const LOCAL_ENV = ENV.replace('COLONY_VERSION=1.0.0', 'COLONY_VERSION=local');
const TOKEN = 'github_pat_' + 'x'.repeat(30);

/** The clone: a straight line of commits on main; `head` moves with fast-forward/reset. */
class FakeGit implements Git {
  line = [A, B, D];
  head_ = A;
  tip = B;
  branch_: string | null = 'main';
  dirty_ = false;
  fetchFails = false;
  fetched: (string | null)[] = [];
  async head() {
    return this.head_;
  }
  async branch() {
    return this.branch_;
  }
  async dirty() {
    return this.dirty_;
  }
  async fetchMain(token: string | null) {
    this.fetched.push(token);
    if (this.fetchFails) throw new CommandError('git fetch failed', 'Authentication failed');
  }
  async originMain() {
    return this.tip;
  }
  async isAncestor(a: string, b: string) {
    return this.line.indexOf(a) >= 0 && this.line.indexOf(a) <= this.line.indexOf(b);
  }
  async fastForward(sha: string) {
    this.head_ = sha;
  }
  async resetTo(sha: string) {
    this.head_ = sha;
  }
  async commitDate() {
    return '2031-01-01T00:00:00Z';
  }
  agentBuilds: number | null = 41;
  async agentBuildNumber() {
    if (this.agentBuilds === null) throw new CommandError('git rev-list failed', 'shallow');
    return this.agentBuilds;
  }
  async githubRepo() {
    return 'Soup9x/Colony';
  }
  ssh = false;
  async sshOrigin() {
    return this.ssh;
  }
}

/** Docker for a local build: images by id, tags pointing at them, `colony` runs `:local`. */
class FakeBuildDocker implements Docker {
  calls: string[] = [];
  tags = new Map<string, string>([['ghcr.io/soup9x/colony:local', `sha256:${A}`]]);
  /** image id → commit it was built from */
  shaOf = new Map<string, string>([[`sha256:${A}`, A]]);
  behavior: Record<string, Behavior> = { [A]: 'healthy', [B]: 'healthy' };
  buildFails = false;
  built: { tag: string; args: Record<string, string>; agentKey?: string }[] = [];
  refresh: unknown = null;
  colony = this.#run();
  #run(): ContainerState {
    const imageId = this.tags.get('ghcr.io/soup9x/colony:local')!;
    return {
      id: imageId,
      image: 'ghcr.io/soup9x/colony:local',
      imageId,
      version: '0.0.0-dev',
      sha: this.shaOf.get(imageId) ?? null,
      running: true,
      status: 'running',
      health: 'starting',
      restartCount: 0,
      mounts: [],
    };
  }
  async compose(args: string[]) {
    this.calls.push(args.join(' '));
    if (args[0] === 'up') this.colony = this.#run();
    return '';
  }
  async inspect(name: string) {
    if (name === 'colony-updater') {
      return {
        ...this.#run(),
        image: 'ghcr.io/soup9x/colony-updater:local',
        mounts: [{ source: '/opt/colony', destination: installDir }],
      };
    }
    const c = this.colony;
    const b = this.behavior[c.sha ?? ''] ?? 'hang';
    if (b === 'healthy') c.health = c.health === 'starting' ? 'starting-2' : 'healthy';
    if (b === 'crash') c.restartCount++;
    return { ...c };
  }
  async logsTail() {
    return 'Error: broken on purpose';
  }
  async startRefresh(opts: unknown) {
    this.refresh = opts;
  }
  async build(o: BuildOptions) {
    this.calls.push(`build ${o.tag}`);
    if (this.buildFails && o.tag.endsWith('colony:local')) {
      throw new CommandError('docker build failed', 'ERROR: failed to solve');
    }
    this.built.push({ tag: o.tag, args: o.args, agentKey: o.agentKey });
    const sha = o.args.COLONY_BUILD_SHA;
    if (sha) {
      this.tags.set(o.tag, `sha256:${sha}`);
      this.shaOf.set(`sha256:${sha}`, sha);
    }
  }
  async tag(source: string, name: string) {
    this.calls.push(`tag ${source.slice(0, 14)} ${name}`);
    this.tags.set(name, this.tags.get(source) ?? source);
  }
  async imageId(name: string) {
    return this.tags.get(name) ?? null;
  }
  inUse = new Set<string>();
  removed: string[] = [];
  /** Like the real one: by id, and only an image no name points at. */
  async removeImage(image: string) {
    if ([...this.tags.values()].includes(image)) return true;
    if (this.inUse.has(image)) return false;
    this.removed.push(image);
    return true;
  }
}

describe('updating a build from a clone', () => {
  it('still builds, unsigned, when the agent build number or the key is not to be had', async () => {
    git.agentBuilds = null;
    const u = makeSource();
    await u.start(req);
    await u.idle();
    expect(u.job?.state).toBe('done');
    expect(bd.built[0]!.agentKey).toBeUndefined();
    expect(bd.built[0]!.args).not.toHaveProperty('COLONY_AGENT_VERSION');
    expect(bd.built[0]!.args).not.toHaveProperty('COLONY_AGENT_KEY_ID');
  });

  let git: FakeGit;
  let bd: FakeBuildDocker;
  const src = '/home/me/colony-src';
  const req = { kind: 'source', target: B, from: A, backup: BACKUP, token: TOKEN };

  beforeEach(async () => {
    await writeFile(join(installDir, '.env'), LOCAL_ENV, { mode: 0o600 });
    git = new FakeGit();
    bd = new FakeBuildDocker();
  });
  const makeSource = (over: Partial<ConstructorParameters<typeof Updater>[0]> = {}) =>
    make({ docker: bd, git, sourceDir: src, ...over });

  it('fetches main, fast-forwards the clone, builds, switches and refreshes itself', async () => {
    const u = makeSource();
    const job = await u.start(req);
    expect(job).toMatchObject({ kind: 'source', state: 'fetching', from: A, target: B });
    await u.idle();
    expect(u.job?.state).toBe('done');
    expect(u.job?.steps.map((s) => s.state)).toEqual([
      'fetching',
      'building',
      'switching',
      'starting',
      'done',
    ]);
    expect(u.job?.steps.at(-1)?.message).toBe(`Updated to ${B.slice(0, 7)}.`);
    expect(git.fetched).toEqual([TOKEN]);
    expect(git.head_).toBe(B);
    expect(bd.calls).toEqual([
      `tag sha256:${A.slice(0, 7)} ghcr.io/soup9x/colony:local-previous`,
      'build ghcr.io/soup9x/colony:local',
      'build ghcr.io/soup9x/colony-updater:local',
      'build ghcr.io/soup9x/colony-agent:local',
      'up -d --no-deps --force-recreate colony',
    ]);
    expect(bd.built[0]!.args).toMatchObject({
      COLONY_LOCAL_BUILD: '1',
      COLONY_BUILD_SHA: B,
      COLONY_BUILD_BRANCH: 'main',
      COLONY_BUILD_REPO: 'Soup9x/Colony',
      COLONY_BUILD_SOURCE_DIR: src,
      COLONY_BUILD_INSTALL_DIR: installDir,
    });
    // The agents of this build are signed with the install's own key, made on first use;
    // only the Colony image gets it.
    const key = join(installDir, 'agent-signing.key');
    expect(bd.built[0]).toMatchObject({
      agentKey: key,
      args: { COLONY_AGENT_VERSION: '0.0.0-dev.41' },
    });
    expect(bd.built[0]!.args.COLONY_AGENT_KEY_ID).toMatch(/^[0-9a-f]{16}$/);
    expect(await readFile(key, 'utf8')).toContain('BEGIN PRIVATE KEY');
    expect(bd.built.slice(1).some((b) => b.agentKey)).toBe(false);
    expect(bd.refresh).toMatchObject({ image: 'ghcr.io/soup9x/colony-updater:local' });
    // .env isn't touched, and the token was never written anywhere.
    expect(await env()).toBe(LOCAL_ENV);
    expect(await readFile(join(dataDir, 'updater', 'job.json'), 'utf8')).not.toContain(TOKEN);
  });

  it('uses the image names from .env (a mirror, or the CI test)', async () => {
    await writeFile(join(installDir, '.env'), `${LOCAL_ENV}COLONY_IMAGE=test/colony\n`);
    bd.tags.set('test/colony:local', `sha256:${A}`);
    const u = makeSource();
    await u.start(req);
    await u.idle();
    expect(bd.calls[1]).toBe('build test/colony:local');
  });

  it('refuses before changing anything when the clone or Colony is not where they should be', async () => {
    const refusal = async (setup: () => void | Promise<void>, code: string) => {
      git = new FakeGit();
      bd = new FakeBuildDocker();
      await writeFile(join(installDir, '.env'), LOCAL_ENV, { mode: 0o600 });
      await setup();
      const u = makeSource();
      await expect(u.start(req)).rejects.toMatchObject({ code });
      expect(u.busy).toBe(false);
      expect(bd.calls).toEqual([]);
      expect(git.fetched).toEqual([]);
    };
    await refusal(() => {
      git.dirty_ = true;
    }, 'dirty');
    await refusal(() => {
      git.branch_ = 'feature';
    }, 'not_main');
    await refusal(() => {
      git.head_ = B;
    }, 'clone_moved');
    await refusal(() => {
      bd.tags.set('ghcr.io/soup9x/colony:local', 'sha256:other');
      bd.colony = { ...bd.colony, sha: D };
    }, 'version_mismatch');
    await refusal(() => {
      git.ssh = true;
    }, 'ssh_origin');
    await refusal(() => writeFile(join(installDir, '.env'), ENV), 'not_local');
    await expect(make({ docker: bd }).start(req)).rejects.toMatchObject({ code: 'no_source' });
    await expect(makeSource().start({ ...req, token: 'x; rm -rf /' })).rejects.toMatchObject({
      code: 'bad_request',
    });
    await expect(makeSource().start({ ...req, target: 'main' })).rejects.toMatchObject({
      code: 'bad_request',
    });
  });

  it('says the same before the backup is made (the check), and how to fix an SSH origin', async () => {
    const ask = { kind: 'source', target: B, from: A };
    const u = makeSource();
    await expect(u.check(ask)).resolves.toBeUndefined();
    git.dirty_ = true;
    await expect(u.check(ask)).rejects.toMatchObject({ code: 'dirty', status: 409 });
    git.dirty_ = false;
    git.head_ = B;
    await expect(u.check(ask)).rejects.toMatchObject({ code: 'clone_moved' });
    git.head_ = A;
    git.branch_ = null;
    await expect(u.check(ask)).rejects.toMatchObject({ code: 'not_main' });
    git.branch_ = 'main';
    git.ssh = true;
    await expect(u.check(ask)).rejects.toMatchObject({
      code: 'ssh_origin',
      message: expect.stringContaining(
        `git -C ${src} remote set-url origin https://github.com/Soup9x/Colony.git`,
      ),
    });
    await expect(make({ docker: bd }).check(ask)).rejects.toMatchObject({ code: 'no_source' });
    await expect(u.check({ ...ask, target: 'main' })).rejects.toMatchObject({
      code: 'bad_request',
    });
    // Nothing was touched, and nothing started.
    expect(u.job).toBeNull();
    expect(bd.calls).toEqual([]);
    expect(git.fetched).toEqual([]);
  });

  it('removes the images an update leaves without a name, and no others', async () => {
    // Left by the update before this one, and by this one: the image before the previous
    // (`:local-previous`), and the updater's and the agent's previous builds.
    bd.tags.set('ghcr.io/soup9x/colony:local-previous', 'sha256:before');
    bd.tags.set('ghcr.io/soup9x/colony-updater:local', 'sha256:updater-a');
    bd.tags.set('ghcr.io/soup9x/colony-agent:local', 'sha256:agent-a');
    bd.tags.set('someone/else:latest', 'sha256:theirs');
    bd.inUse.add('sha256:updater-a'); // this updater runs on it
    const build = bd.build.bind(bd);
    bd.build = async (o) => {
      await build(o);
      if (!o.args.COLONY_BUILD_SHA) bd.tags.set(o.tag, `${bd.tags.get(o.tag)}-new`);
    };
    const u = makeSource();
    await u.start(req);
    await u.idle();
    expect(u.job?.state).toBe('done');
    expect(bd.removed.sort()).toEqual(['sha256:agent-a', 'sha256:before']);
    expect(u.job?.superseded).toEqual(['sha256:updater-a']);
    // What ran before stays, for going back by hand.
    expect(bd.tags.get('ghcr.io/soup9x/colony:local-previous')).toBe(`sha256:${A}`);
    bd.inUse.clear();
    const next = makeSource();
    await next.load();
    expect(bd.removed).toContain('sha256:updater-a');
    expect(next.job?.superseded).toEqual([]);
  });

  it('leaves an image alone that still has a name (nothing was rebuilt)', async () => {
    bd.tags.set('ghcr.io/soup9x/colony-updater:local', 'sha256:updater-a');
    const u = makeSource();
    await u.start(req);
    await u.idle();
    expect(u.job?.state).toBe('done');
    expect(bd.removed).toEqual([]);
  });

  it('changes nothing when the commit is not on main or the fetch fails', async () => {
    git.tip = A; // main hasn't got B
    const u = makeSource();
    await u.start(req);
    await u.idle();
    expect(u.job?.state).toBe('failed');
    expect(u.job?.error).toMatch(/nothing was changed.*isn't on main/);
    expect(git.head_).toBe(A);
    expect(bd.calls).toEqual([]);

    git = new FakeGit();
    git.fetchFails = true;
    const v = makeSource();
    await v.start(req);
    await v.idle();
    expect(v.job?.error).toMatch(
      /Couldn't get the new code; nothing was changed.*Authentication failed/,
    );
  });

  it('puts the clone back when the new version does not build', async () => {
    bd.buildFails = true;
    const u = makeSource();
    await u.start(req);
    await u.idle();
    expect(u.job?.state).toBe('failed');
    expect(u.job?.error).toMatch(/didn't build; nothing was changed.*failed to solve/);
    expect(git.head_).toBe(A);
    expect(bd.calls.some((c) => c.startsWith('up'))).toBe(false);
    expect(bd.colony.sha).toBe(A);
  });

  it('rolls back to the previous image and commit, and asks for the backup back', async () => {
    bd.behavior[B] = 'crash';
    const u = makeSource();
    await u.start(req);
    await u.idle();
    expect(u.job?.state).toBe('rolled-back');
    expect(u.job?.error).toBe(`Colony ${B.slice(0, 7)} keeps stopping (restarted 3 times).`);
    expect(u.job?.logs).toContain('broken on purpose');
    expect(bd.tags.get('ghcr.io/soup9x/colony:local')).toBe(`sha256:${A}`);
    expect(bd.colony.sha).toBe(A);
    expect(git.head_).toBe(A);
    const restore = JSON.parse(await readFile(join(dataDir, 'restore', 'pending.json'), 'utf8'));
    expect(restore.backup).toBe(BACKUP);
    expect(bd.refresh).toBeNull();
    // The image that didn't start isn't kept; the one that runs again is.
    expect(bd.removed).toEqual([`sha256:${B}`]);
  });
});
