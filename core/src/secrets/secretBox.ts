import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, scryptSync } from 'node:crypto';

const NONCE = 12;
const TAG = 16;

/**
 * Authenticated encryption for secrets at rest (AES-256-GCM).
 * The data key is derived from the master key with HKDF so the master key itself is never
 * used directly. `aad` binds a ciphertext to its owner (e.g. "user:<id>:totp") so a sealed
 * value can't be copied into another row and still decrypt.
 * Format: "v1:" + base64(nonce ‖ ciphertext ‖ tag). The version prefix allows key rotation.
 */
export class SecretBox {
  readonly #key: Buffer;

  constructor(masterKey: Buffer) {
    this.#key = Buffer.from(
      hkdfSync('sha256', masterKey, Buffer.alloc(0), 'colony-secrets-v1', 32),
    );
  }

  seal(plaintext: string, aad: string): string {
    const nonce = randomBytes(NONCE);
    const c = createCipheriv('aes-256-gcm', this.#key, nonce);
    c.setAAD(Buffer.from(aad));
    const body = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
    return 'v1:' + Buffer.concat([nonce, body, c.getAuthTag()]).toString('base64');
  }

  open(sealed: string, aad: string): string {
    if (!sealed.startsWith('v1:')) throw new Error('unknown secret format');
    const raw = Buffer.from(sealed.slice(3), 'base64');
    const d = createDecipheriv('aes-256-gcm', this.#key, raw.subarray(0, NONCE));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(raw.subarray(raw.length - TAG));
    return Buffer.concat([d.update(raw.subarray(NONCE, raw.length - TAG)), d.final()]).toString(
      'utf8',
    );
  }
}

// ---- recovery code: a second key that can unlock the master key --------------------------

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 25 Crockford base32 chars (125 bits), shown as five groups of five. */
export function generateRecoveryCode(): string {
  const bytes = randomBytes(25);
  const chars = Array.from(bytes, (b) => ALPHABET[b & 31]).join('');
  return chars.match(/.{5}/g)!.join('-');
}

function recoveryKey(code: string, salt: Buffer): Buffer {
  const normalized = code
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  // scrypt: memory-hard, built into Node, fine for a one-off unlock.
  return scryptSync(normalized, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

/** Encrypt the master key under the recovery code. Stored in core.meta. */
export function wrapMasterKey(masterKey: Buffer, code: string): string {
  const salt = randomBytes(16);
  const nonce = randomBytes(NONCE);
  const c = createCipheriv('aes-256-gcm', recoveryKey(code, salt), nonce);
  const body = Buffer.concat([c.update(masterKey), c.final()]);
  return 'r1:' + Buffer.concat([salt, nonce, body, c.getAuthTag()]).toString('base64');
}

/** Recover the master key with the recovery code (used by restore, Phase 7). */
export function unwrapMasterKey(wrapped: string, code: string): Buffer {
  if (!wrapped.startsWith('r1:')) throw new Error('unknown wrapped key format');
  const raw = Buffer.from(wrapped.slice(3), 'base64');
  const salt = raw.subarray(0, 16);
  const nonce = raw.subarray(16, 16 + NONCE);
  const d = createDecipheriv('aes-256-gcm', recoveryKey(code, salt), nonce);
  d.setAuthTag(raw.subarray(raw.length - TAG));
  return Buffer.concat([d.update(raw.subarray(16 + NONCE, raw.length - TAG)), d.final()]);
}
