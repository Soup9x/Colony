import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { Db, DbOrTx } from '../db/client.js';
import { setupState } from '../db/schema/index.js';

/** Crockford base32: no I, L, O or U, so codes are easy to read aloud and type. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const GROUPS = 3;
const GROUP_LEN = 4; // 12 chars × 5 bits = 60 bits of entropy

export const setupCodeFile = (dataDir: string) => join(dataDir, 'setup-code.txt');

export function generateSetupCode(): string {
  const groups = Array.from({ length: GROUPS }, () =>
    Array.from({ length: GROUP_LEN }, () => ALPHABET[randomInt(ALPHABET.length)]).join(''),
  );
  return groups.join('-');
}

/** Accept lowercase, spaces, missing dashes and the usual look-alikes (O→0, I/L→1). */
export function normalizeSetupCode(input: string): string {
  return input
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

export function hashSetupCode(code: string): string {
  return createHash('sha256').update(normalizeSetupCode(code)).digest('hex');
}

export type SetupStatus =
  { status: 'complete' } | { status: 'pending'; code: string; created: boolean };

/**
 * Called on every start. If setup is not finished, make sure a valid code exists in both
 * the DB (hashed) and <data>/setup-code.txt, reusing the existing one across restarts.
 */
export async function ensureSetupCode(db: Db, dataDir: string): Promise<SetupStatus> {
  const [row] = await db.select().from(setupState).where(eq(setupState.id, 1));
  const file = setupCodeFile(dataDir);
  if (row?.completedAt) {
    await rm(file, { force: true });
    return { status: 'complete' };
  }
  const existing = await readFile(file, 'utf8').then(
    (s) => s.trim(),
    () => null,
  );
  if (existing && row?.codeHash && hashSetupCode(existing) === row.codeHash) {
    return { status: 'pending', code: existing, created: false };
  }
  const code = generateSetupCode();
  await db
    .insert(setupState)
    .values({ id: 1, codeHash: hashSetupCode(code) })
    .onConflictDoUpdate({ target: setupState.id, set: { codeHash: hashSetupCode(code) } });
  await writeFile(file, code + '\n', { mode: 0o600 });
  return { status: 'pending', code, created: true };
}

/** Read-only status for the CLI: never creates a code. */
export async function readSetupCode(db: Db, dataDir: string): Promise<SetupStatus | null> {
  const [row] = await db.select().from(setupState).where(eq(setupState.id, 1));
  if (row?.completedAt) return { status: 'complete' };
  const code = await readFile(setupCodeFile(dataDir), 'utf8').then(
    (s) => s.trim(),
    () => null,
  );
  if (!code || !row?.codeHash || hashSetupCode(code) !== row.codeHash) return null;
  return { status: 'pending', code, created: false };
}

export async function verifySetupCode(db: Db, input: string): Promise<boolean> {
  const [row] = await db.select().from(setupState).where(eq(setupState.id, 1));
  if (!row?.codeHash || row.completedAt) return false;
  const a = Buffer.from(hashSetupCode(input), 'hex');
  const b = Buffer.from(row.codeHash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Expire the code in the DB. Call inside the transaction that creates the admin. */
export async function expireSetupCode(db: DbOrTx): Promise<void> {
  await db
    .update(setupState)
    .set({ completedAt: new Date(), codeHash: null })
    .where(eq(setupState.id, 1));
}

/** Delete the plaintext file. Call only after the expiring transaction committed. */
export async function removeSetupCodeFile(dataDir: string): Promise<void> {
  await rm(setupCodeFile(dataDir), { force: true });
}

export async function markSetupComplete(db: Db, dataDir: string): Promise<void> {
  await expireSetupCode(db);
  await removeSetupCodeFile(dataDir);
}

/** A box that is easy to spot and copy in `docker logs` and the installer output. */
export function box(lines: string[]): string {
  const width = Math.max(...lines.map((l) => l.length)) + 4;
  const bar = '─'.repeat(width);
  const body = lines.map((l) => `│  ${l.padEnd(width - 4)}  │`);
  return [`┌${bar}┐`, ...body, `└${bar}┘`].join('\n');
}
