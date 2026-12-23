import { type Algorithm, hash, verify } from '@node-rs/argon2';

/**
 * Argon2id with OWASP's recommended minimum (19 MiB, t=2, p=1). Parameters are stored
 * in the PHC string, so they can be raised later without breaking old hashes.
 */
const OPTIONS = {
  algorithm: 2 as Algorithm, // Argon2id (const enum; numeric value for isolatedModules)
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
};

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 256;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(phc: string, password: string): Promise<boolean> {
  if (!phc) {
    // No Colony password (the account signs in another way): never right, and just as slow.
    await burnPasswordCheck(password);
    return false;
  }
  try {
    return await verify(phc, password);
  } catch {
    return false;
  }
}

/** Hash of a random string: verifying against it equalizes timing for unknown usernames. */
let dummy: Promise<string> | undefined;
export async function burnPasswordCheck(password: string): Promise<void> {
  dummy ??= hashPassword('colony-timing-equalizer');
  await verifyPassword(await dummy, password);
}

/** Readable reason, or null when acceptable. Length is what matters most (NIST 800-63B). */
export function passwordProblem(password: string, username?: string): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters.`;
  if (username && password.toLowerCase() === username.toLowerCase())
    return 'The password must not be the same as the username.';
  return null;
}
