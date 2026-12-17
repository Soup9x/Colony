import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveMasterKey } from './masterKey.js';

describe('resolveMasterKey', () => {
  it('uses the env value when set', async () => {
    const k = randomBytes(32);
    const r = await resolveMasterKey(k.toString('base64'), '/nonexistent');
    expect(r.source).toBe('env');
    expect(r.key.equals(k)).toBe(true);
  });

  it('rejects a key of the wrong length', async () => {
    await expect(resolveMasterKey('c2hvcnQ=', '/x')).rejects.toThrow(/32 bytes/);
  });

  it('generates a 0600 key file once and reuses it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'colony-'));
    const first = await resolveMasterKey(undefined, dir);
    expect(first.source).toBe('generated');
    const file = join(dir, 'secrets', 'master.key');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    const second = await resolveMasterKey(undefined, dir);
    expect(second.source).toBe('file');
    expect(second.key.equals(first.key)).toBe(true);
    expect((await readFile(file, 'utf8')).trim()).toBe(first.key.toString('base64'));
  });
});
