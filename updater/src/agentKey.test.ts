import { createPrivateKey } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AGENT_KEY_FILE, ensureAgentKey } from './agentKey.js';

describe('the agent signing key of an install built from a clone', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'colony-agent-key-'));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it('is created once, private to its owner, and kept after that', async () => {
    const first = await ensureAgentKey(dir);
    expect(first.path).toBe(join(dir, AGENT_KEY_FILE));
    expect(first.id).toMatch(/^[0-9a-f]{16}$/);
    const pem = await readFile(first.path, 'utf8');
    // What the agent's signer reads: PKCS#8 PEM, Ed25519.
    expect(pem).toMatch(/^-----BEGIN PRIVATE KEY-----\n/);
    expect(createPrivateKey(pem).asymmetricKeyType).toBe('ed25519');
    expect((await stat(first.path)).mode & 0o777).toBe(0o600);

    expect(await ensureAgentKey(dir)).toEqual(first);
    expect(await readFile(first.path, 'utf8')).toBe(pem);
  });

  it('gives another key another id', async () => {
    const other = await mkdtemp(join(tmpdir(), 'colony-agent-key-'));
    try {
      expect((await ensureAgentKey(other)).id).not.toBe((await ensureAgentKey(dir)).id);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  it('never replaces a file it cannot use', async () => {
    const path = join(dir, AGENT_KEY_FILE);
    await writeFile(path, 'not a key');
    await expect(ensureAgentKey(dir)).rejects.toThrow("isn't a private key");
    expect(await readFile(path, 'utf8')).toBe('not a key');
  });
});
