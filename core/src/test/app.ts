import { randomBytes } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { createLimiters } from '../auth/rateLimit.js';
import { loadConfig } from '../config.js';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { Hub } from '../hub/hub.js';
import { SecretBox } from '../secrets/secretBox.js';
import { buildApp, type AppDeps } from '../server/app.js';
import { SettingsStore } from '../settings/settings.js';
import { ensureSetupCode } from '../setup/setupCode.js';
import { createTestDatabase } from './db.js';

/** A real app on a throwaway, migrated database, with a pending setup code. */
export async function createTestApp(
  env: Record<string, string> = {},
  opts: { agentCert?: AppDeps['agentCert'] } = {},
) {
  const t = await createTestDatabase();
  const dataDir = await mkdtemp(join(tmpdir(), 'colony-app-'));
  await runMigrations({ databaseUrl: t.url, dataDir, coreVersion: '1.0.0', log: { info() {} } });
  const { db, pool } = createDb(t.url);
  const masterKey = randomBytes(32);
  const config = {
    ...loadConfig({ COLONY_LOG_LEVEL: 'silent', ...env }),
    dataDir,
    databaseUrl: t.url,
  };
  const secretBox = new SecretBox(masterKey);
  const settings = new SettingsStore(db);
  const quiet = { info() {}, warn() {}, error() {} };
  const hub = new Hub({ config, db, pool, secretBox, settings, log: quiet });
  const deps: Omit<AppDeps, 'trustProxy'> = {
    config,
    pool,
    db,
    state: { ready: true },
    masterKey,
    secretBox,
    settings,
    limiters: createLimiters(),
    hub,
    agentCert: opts.agentCert ?? null,
  };
  await settings.get();
  const app = await buildApp(deps);
  // An injected socket has no address by itself, and every real one does.
  const injectWS = app.injectWS;
  app.injectWS = (path, context, options) =>
    injectWS(path, { socket: { remoteAddress: '127.0.0.1' }, ...context } as never, options);
  const setup = await ensureSetupCode(db, dataDir);
  if (setup.status !== 'pending') throw new Error('expected a pending setup code');
  return {
    app,
    deps,
    setupCode: setup.code,
    /** Start jobs and modules (most route tests don't need them). */
    startHub: () => hub.start(),
    close: async () => {
      await app.close();
      await hub.stop();
      await pool.end();
      await t.drop();
    },
  };
}

/**
 * A tiny browser: keeps the session cookie and CSRF token, and sends a same-origin
 * Origin header on writes, like the real web UI does.
 */
export class TestClient {
  cookie = '';
  csrf = '';
  constructor(private readonly app: FastifyInstance) {}

  async req(
    method: InjectOptions['method'],
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const res = await this.app.inject({
      method,
      url,
      payload: body as InjectOptions['payload'],
      headers: {
        host: 'colony.test',
        origin: 'http://colony.test',
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(this.csrf ? { 'x-colony-csrf': this.csrf } : {}),
        ...headers,
      },
    });
    const set = res.cookies.find((c) => c.name === 'colony_sid');
    if (set) this.cookie = set.value ? `colony_sid=${set.value}` : '';
    const json = res.body ? (JSON.parse(res.body) as Record<string, unknown>) : {};
    if (typeof json.csrfToken === 'string') this.csrf = json.csrfToken;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read arbitrary JSON
    return { status: res.statusCode, body: json as Record<string, any>, headers: res.headers };
  }
  get = (url: string) => this.req('GET', url);
  post = (url: string, body: unknown = {}, headers?: Record<string, string>) =>
    this.req('POST', url, body, headers);
  patch = (url: string, body: unknown) => this.req('PATCH', url, body);
}
