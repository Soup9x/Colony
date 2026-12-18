import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type MasterKey = { key: Buffer; source: 'env' | 'file' | 'generated' };

const KEY_BYTES = 32;

function decode(value: string, origin: string): Buffer {
  const key = Buffer.from(value.trim(), 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `${origin} must be ${KEY_BYTES} bytes, base64-encoded (got ${key.length} bytes)`,
    );
  }
  return key;
}

/**
 * Resolve the secrets master key. COLONY_MASTER_KEY always wins; otherwise the key in
 * <dataDir>/secrets/master.key is used, and generated on first start if missing.
 * The secrets/ folder is excluded from backups; the recovery kit covers it.
 */
export async function resolveMasterKey(
  envValue: string | undefined,
  dataDir: string,
): Promise<MasterKey> {
  if (envValue) return { key: decode(envValue, 'COLONY_MASTER_KEY'), source: 'env' };

  const dir = join(dataDir, 'secrets');
  const file = join(dir, 'master.key');
  try {
    return { key: decode(await readFile(file, 'utf8'), file), source: 'file' };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  const key = randomBytes(KEY_BYTES);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(file, key.toString('base64') + '\n', { mode: 0o600, flag: 'wx' });
  await chmod(file, 0o600);
  return { key, source: 'generated' };
}
