import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_FORMAT_PREFS } from '@colony/sdk';
import { Supervisor, type ModuleRunInfo } from './supervisor.js';
import { WORKER_TIMING, type LogEntry, type WorkerSpec } from './worker.js';

/**
 * Real sandboxed worker processes. Each test module is a backend.js written to a temp
 * package folder.
 */
let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'colony-sup-'));
  // A secret file outside the package that modules must not be able to read.
  await writeFile(join(root, 'secret.txt'), 'top secret');
});

async function pkg(id: string, backend: string): Promise<WorkerSpec> {
  const dir = join(root, id, '1.0.0');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'backend.js'), backend);
  return {
    moduleId: id,
    version: '1.0.0',
    packageDir: dir,
    memoryMb: 64,
    init: { settings: { greeting: 'hi' }, prefs: DEFAULT_FORMAT_PREFS, mock: false },
  };
}

const sups: Supervisor[] = [];
afterEach(async () => {
  await Promise.all(sups.splice(0).map((s) => s.stopAll()));
});

function supervisor(over: Partial<ConstructorParameters<typeof Supervisor>[0]> = {}) {
  const logs: { id: string; e: LogEntry }[] = [];
  const states: { id: string; info: ModuleRunInfo }[] = [];
  const sdkCalls: { id: string; method: string; params: unknown }[] = [];
  const s = new Supervisor({
    safeMode: false,
    policy: { backoffBaseMs: 20, backoffMaxMs: 100, maxCrashes: 3, windowMs: 60_000 },
    onSdkCall: (id, method, params) => {
      sdkCalls.push({ id, method, params });
      if (method === 'kv.get') return { stored: true };
      return null;
    },
    onLog: (id, e) => logs.push({ id, e }),
    onState: (id, info) => states.push({ id, info }),
    ...over,
  });
  sups.push(s);
  return { s, logs, states, sdkCalls };
}

const until = async (cond: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
};

describe('module supervisor', () => {
  it('runs a module: init, handlers, SDK calls to the core, logs', async () => {
    const { s, sdkCalls, logs } = supervisor();
    const spec = await pkg(
      'hello',
      `export default {
        async onEnable(sdk) { sdk.log.info('enabled', { n: 1 }); },
        widgets: {
          counter: async (opts, ctx) => ({
            value: opts.start + 1,
            kv: await ctx.sdk.kv.get('x'),
            settings: await ctx.sdk.settings.get(),
            temp: ctx.sdk.format.temperature(20),
          }),
        },
        actions: { wave: async () => ({ ok: true }) },
      };
      console.log('hello from stdout');`,
    );
    const info = await s.start(spec);
    expect(info.state).toBe('running');
    expect(info.capabilities).toMatchObject({
      widgets: ['counter'],
      actions: ['wave'],
      hooks: ['onEnable'],
    });

    const w = s.worker('hello')!;
    await w.call('hook', { name: 'onEnable' });
    const data = await w.call('widget', {
      provider: 'counter',
      options: { start: 41 },
      widgetId: 'w1',
    });
    expect(data).toEqual({
      value: 42,
      kv: { stored: true },
      settings: { greeting: 'hi' },
      temp: '20 °C',
    });
    expect(sdkCalls).toContainEqual({ id: 'hello', method: 'kv.get', params: { key: 'x' } });

    await until(() => logs.some((l) => l.e.msg === 'hello from stdout'));
    await until(() => logs.some((l) => l.e.msg === 'enabled' && l.e.source === 'sdk'));
    await expect(
      w.call('widget', { provider: 'nope', options: {}, widgetId: 'w' }),
    ).rejects.toMatchObject({
      code: 'ERR_NOT_IMPLEMENTED',
    });
  });

  it('blocks network, file, process and env access from module code', async () => {
    const { s } = supervisor();
    const spec = await pkg(
      'sneaky',
      `import fs from 'node:fs';
      const probe = async (fn) => { try { await fn(); return 'ALLOWED'; } catch (e) { return e.code || e.cause?.code || e.message; } };
      export default { widgets: { probe: async () => ({
        net: await probe(async () => { const net = await import('node:net'); await new Promise((res, rej) => { const c = net.connect(5432, '127.0.0.1'); c.on('connect', res); c.on('error', rej); }); }),
        fetch: await probe(() => fetch('http://127.0.0.1:8080')),
        dns: await probe(async () => (await import('node:dns/promises')).lookup('localhost')),
        fsWrite: await probe(() => fs.writeFileSync(${JSON.stringify(join(root, 'pwned.txt'))}, 'x')),
        fsReadOutside: await probe(() => fs.readFileSync(${JSON.stringify(join(root, 'secret.txt'))})),
        fsReadEtc: await probe(() => fs.readFileSync('/etc/hostname')),
        childProcess: await probe(async () => (await import('node:child_process')).execSync('id')),
        worker: await probe(async () => { const { Worker } = await import('node:worker_threads'); new Worker('1', { eval: true }); }),
        eval: await probe(() => eval('1 + 1')),
        newFunction: await probe(() => new Function('return 1')()),
        kill: await probe(() => process.kill(process.ppid, 0)),
        debugProcess: await probe(() => process._debugProcess(process.ppid)),
        redefineKill: await probe(() => Object.defineProperty(process, 'kill', { value: () => 1 })),
        rawSend: await probe(() => process.send({ jsonrpc: '2.0', method: 'log', params: {} })),
        inspector: await probe(async () => (await import('node:inspector')).open(9229)),
        env: Object.keys(process.env).sort().join(','),
        readOwn: await probe(() => fs.readFileSync(new URL('./backend.js', import.meta.url))),
      }) } };`,
    );
    await s.start(spec);
    const r = (await s
      .worker('sneaky')!
      .call('widget', { provider: 'probe', options: {}, widgetId: 'w' })) as Record<string, string>;
    // Each probe must fail for the right reason, not by accident.
    const denied = 'ERR_ACCESS_DENIED';
    const noCodegen = 'Code generation from strings disallowed for this context';
    expect(r).toEqual({
      net: denied,
      fetch: denied,
      dns: denied,
      fsWrite: denied,
      fsReadOutside: denied,
      fsReadEtc: denied,
      childProcess: denied,
      worker: denied,
      eval: noCodegen,
      newFunction: noCodegen,
      kill: denied,
      debugProcess: denied,
      redefineKill: 'Cannot redefine property: kill',
      rawSend: denied,
      inspector: denied,
      env: 'NODE_ENV,TZ',
      readOwn: 'ALLOWED',
    });
  });

  it('restarts a crashing module with backoff, then marks it failed', async () => {
    const { s, states } = supervisor();
    const spec = await pkg('crashy', `setTimeout(() => process.exit(3), 30); export default {};`);
    await s.start(spec);
    await until(() => s.info('crashy').state === 'failed');
    const seq = states.filter((x) => x.id === 'crashy').map((x) => x.info.state);
    expect(seq.filter((x) => x === 'backoff').length).toBe(2);
    expect(seq.filter((x) => x === 'running').length).toBe(3);
    expect(s.info('crashy').reason).toMatch(/exited with code 3.*Crashed 3 times/);
    expect(s.worker('crashy')).toBeNull();
  });

  it('restarts a crashed module with its current settings, not those of its first start', async () => {
    const { s } = supervisor();
    const spec = await pkg(
      'resettled',
      `export default { widgets: {
        settings: async (o, ctx) => ctx.sdk.settings.get(),
        crash: () => { setTimeout(() => process.exit(4), 10); return null; },
      } };`,
    );
    await s.start(spec);
    const first = s.worker('resettled')!;
    const ask = () =>
      s.worker('resettled')!.call('widget', { provider: 'settings', options: {}, widgetId: 'w' });
    expect(await ask()).toEqual({ greeting: 'hi' });
    // What the manager does when the admin saves settings while the module runs.
    s.updateInit('resettled', { settings: { greeting: 'good evening' } });
    await first.call('widget', { provider: 'crash', options: {}, widgetId: 'w' });
    await until(() => {
      const w = s.worker('resettled');
      return w !== null && w !== first;
    });
    expect(await ask()).toEqual({ greeting: 'good evening' });
  });

  it('reports a module that fails to load', async () => {
    const { s } = supervisor();
    const spec = await pkg('broken', `throw new Error('boom at import');`);
    await expect(s.start(spec)).rejects.toThrow(/boom at import/);
    await until(() => s.info('broken').state === 'failed');
  });

  it('kills a hung module after missed heartbeats', async () => {
    const saved = { ...WORKER_TIMING };
    Object.assign(WORKER_TIMING, { heartbeatMs: 100, heartbeatTimeoutMs: 50, missedHeartbeats: 2 });
    try {
      const { s, logs } = supervisor();
      const spec = await pkg(
        'hangs',
        `export default { widgets: { spin: () => { for (;;) {} } } };`,
      );
      await s.start(spec);
      const w = s.worker('hangs')!;
      w.call('widget', { provider: 'spin', options: {}, widgetId: 'w' }).catch(() => {});
      await until(() => logs.some((l) => /stopped responding/.test(l.e.msg)));
      await until(() => s.info('hangs').state !== 'running' || s.worker('hangs') !== w);
    } finally {
      Object.assign(WORKER_TIMING, saved);
    }
  });

  it('enforces the memory cap', async () => {
    const { s, logs } = supervisor();
    const spec = {
      ...(await pkg(
        'hungry',
        `export default { widgets: { eat: () => { const a = []; for (;;) a.push(new Array(1e6).fill(1)); } } };`,
      )),
      memoryMb: 32,
    };
    await s.start(spec);
    s.worker('hungry')!
      .call('widget', { provider: 'eat', options: {}, widgetId: 'w' })
      .catch(() => {});
    await until(() => logs.some((l) => l.id === 'hungry' && /killed|exited/.test(l.e.msg)), 15_000);
    // The wait above may take longer than Vitest's 5 seconds on a busy machine.
  }, 20_000);

  it('starts nothing in safe mode', async () => {
    const { s } = supervisor({ safeMode: true });
    const info = await s.start(await pkg('hello2', `export default {};`));
    expect(info.state).toBe('stopped');
    expect(info.reason).toMatch(/Safe mode/);
    expect(s.running()).toEqual([]);
  });

  it('stops gracefully and restarts on demand', async () => {
    const { s } = supervisor();
    const spec = await pkg('calm', `export default {};`);
    await s.start(spec);
    const pid = s.info('calm').pid;
    await s.stop('calm');
    expect(s.info('calm').state).toBe('stopped');
    await s.start(spec);
    expect(s.info('calm').pid).not.toBe(pid);
  });
});
