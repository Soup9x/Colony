import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { TEST_DB_URL, createTestDatabase } from '../test/db.js';
import {
  box,
  ensureSetupCode,
  generateSetupCode,
  markSetupComplete,
  normalizeSetupCode,
  readSetupCode,
  verifySetupCode,
} from './setupCode.js';

describe('setup code format', () => {
  it('generates XXXX-XXXX-XXXX from the Crockford alphabet', () => {
    for (let i = 0; i < 50; i++)
      expect(generateSetupCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/);
  });
  it('normalizes user input forgivingly', () => {
    expect(normalizeSetupCode(' abcd-efgh-jk0o ')).toBe('ABCDEFGHJK00');
    expect(normalizeSetupCode('il')).toBe('11');
  });
  it('draws a box around lines', () => {
    expect(box(['hi']).split('\n')).toEqual(['┌──────┐', '│  hi  │', '└──────┘']);
  });
});

describe.runIf(TEST_DB_URL)('setup code lifecycle (integration)', () => {
  let t: Awaited<ReturnType<typeof createTestDatabase>>;
  let handle: ReturnType<typeof createDb>;
  let dataDir: string;

  beforeAll(async () => {
    t = await createTestDatabase();
    dataDir = await mkdtemp(join(tmpdir(), 'colony-setup-'));
    await runMigrations({ databaseUrl: t.url, dataDir, coreVersion: '1.0.0', log: { info() {} } });
    handle = createDb(t.url);
  });
  afterAll(async () => {
    await handle?.pool.end();
    await t?.drop();
  });

  it('creates a code once, writes a 0600 file, and reuses it across restarts', async () => {
    const first = await ensureSetupCode(handle.db, dataDir);
    expect(first).toMatchObject({ status: 'pending', created: true });
    const file = join(dataDir, 'setup-code.txt');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const second = await ensureSetupCode(handle.db, dataDir);
    expect(second).toMatchObject({ status: 'pending', created: false });
    if (first.status === 'pending' && second.status === 'pending') {
      expect(second.code).toBe(first.code);
      expect((await readFile(file, 'utf8')).trim()).toBe(first.code);
    }
  });

  it('verifies the right code (forgivingly) and rejects others', async () => {
    const s = await readSetupCode(handle.db, dataDir);
    if (s?.status !== 'pending') throw new Error('expected pending');
    expect(await verifySetupCode(handle.db, s.code.toLowerCase().replace(/-/g, ' '))).toBe(true);
    expect(await verifySetupCode(handle.db, 'AAAA-AAAA-AAAA')).toBe(false);
  });

  it('expires the code and deletes the file once setup completes', async () => {
    const s = await readSetupCode(handle.db, dataDir);
    await markSetupComplete(handle.db, dataDir);
    expect(await readSetupCode(handle.db, dataDir)).toEqual({ status: 'complete' });
    expect(await ensureSetupCode(handle.db, dataDir)).toEqual({ status: 'complete' });
    await expect(stat(join(dataDir, 'setup-code.txt'))).rejects.toThrow();
    if (s?.status === 'pending') expect(await verifySetupCode(handle.db, s.code)).toBe(false);
  });
});
