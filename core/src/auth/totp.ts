import { createHash, randomInt } from 'node:crypto';
import { generateSecret, generateURI, verify } from 'otplib';

/** Standard TOTP: SHA-1, 6 digits, 30 s (what every authenticator app supports). */
const PERIOD = 30;

export function newTotpSecret(): string {
  return generateSecret();
}

export function totpUri(secret: string, username: string, issuer = 'Colony'): string {
  return generateURI({ issuer, label: username, secret });
}

/**
 * Verify a code, allowing ±1 step of clock drift. Returns the matched time step so the
 * caller can reject replays (a step at or before the last accepted one).
 */
export async function verifyTotp(
  secret: string,
  token: string,
  lastStep: number | null,
  now = Date.now(),
): Promise<number | null> {
  const clean = token.replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  const epoch = Math.floor(now / 1000);
  const result = await verify({ secret, token: clean, epoch, epochTolerance: PERIOD });
  if (!result.valid) return null;
  const delta = 'delta' in result && typeof result.delta === 'number' ? result.delta : 0;
  const step = Math.floor(epoch / PERIOD) + delta;
  if (lastStep !== null && step <= lastStep) return null;
  return step;
}

// ---- backup codes -----------------------------------------------------------------------

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function generateBackupCodes(count = 10): string[] {
  return Array.from({ length: count }, () => {
    const s = Array.from({ length: 10 }, () => ALPHABET[randomInt(32)]).join('');
    return `${s.slice(0, 5)}-${s.slice(5)}`;
  });
}

export function hashBackupCode(code: string): string {
  const n = code
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  return createHash('sha256').update(n).digest('hex');
}
