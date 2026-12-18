import { generate } from 'otplib';
import { describe, expect, it } from 'vitest';
import { generateBackupCodes, hashBackupCode, newTotpSecret, totpUri, verifyTotp } from './totp.js';

describe('TOTP', () => {
  const secret = newTotpSecret();
  const now = 1_800_000_000_000;
  const code = (ms: number) => generate({ secret, epoch: Math.floor(ms / 1000) });

  it('accepts the current code and returns its step', async () => {
    const step = await verifyTotp(secret, await code(now), null, now);
    expect(step).toBe(Math.floor(now / 1000 / 30));
  });

  it('tolerates one step of drift but not two', async () => {
    expect(await verifyTotp(secret, await code(now - 30_000), null, now)).not.toBeNull();
    expect(await verifyTotp(secret, await code(now - 90_000), null, now)).toBeNull();
  });

  it('rejects a replay of an already used step', async () => {
    const c = await code(now);
    const step = await verifyTotp(secret, c, null, now);
    expect(await verifyTotp(secret, c, step, now)).toBeNull();
  });

  it('rejects malformed input', async () => {
    expect(await verifyTotp(secret, 'abcdef', null, now)).toBeNull();
    expect(await verifyTotp(secret, '12345', null, now)).toBeNull();
  });

  it('builds an otpauth URI', () => {
    expect(totpUri(secret, 'admin')).toMatch(/^otpauth:\/\/totp\/Colony:admin\?.*secret=/);
  });
});

describe('backup codes', () => {
  it('are unique, readable, and hash forgivingly', () => {
    const codes = generateBackupCodes();
    expect(new Set(codes).size).toBe(10);
    expect(codes[0]).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
    expect(hashBackupCode(codes[0]!.toLowerCase())).toBe(hashBackupCode(codes[0]!));
  });
});
