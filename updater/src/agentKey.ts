import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { chmod, chown, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * The key an install built from a clone signs its agent builds with (docs/AGENT.md
 * "Updates"), so its agents update themselves to the next build. It lives in the install
 * folder on the host, next to .env: the updater and install.sh see it, the Colony container
 * never does. A build gets it as a BuildKit secret; its public half is compiled into the
 * agents (deploy/build-agents.sh).
 */
export const AGENT_KEY_FILE = 'agent-signing.key';

export interface AgentKey {
  /** The private key (PKCS#8 PEM), readable only by the install folder's owner. */
  path: string;
  /** Which key this is: the start of the SHA-256 of its public half. Not a secret. */
  id: string;
}

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';

/** Read the install's signing key, creating it the first time. Never replaces a key. */
export async function ensureAgentKey(installDir: string): Promise<AgentKey> {
  const path = join(installDir, AGENT_KEY_FILE);
  let pem: string;
  try {
    pem = await readFile(path, 'utf8');
  } catch (err) {
    if (!isMissing(err)) throw err;
    pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
    // wx: if something created it meanwhile, fail rather than replace a key agents trust.
    await writeFile(path, pem, { mode: 0o600, flag: 'wx' });
    // install.sh reads it as whoever owns the folder (the updater runs as root).
    const dir = await stat(installDir);
    await chown(path, dir.uid, dir.gid).catch(() => {});
  }
  let key;
  try {
    key = createPrivateKey(pem);
  } catch {
    throw new Error(`${path} isn't a private key`);
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error(`${path} isn't an Ed25519 key`);
  await chmod(path, 0o600).catch(() => {});
  const pub = createPublicKey(key).export({ type: 'spki', format: 'der' });
  return { path, id: createHash('sha256').update(pub).digest('hex').slice(0, 16) };
}
