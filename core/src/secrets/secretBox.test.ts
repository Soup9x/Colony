import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SecretBox, generateRecoveryCode, unwrapMasterKey, wrapMasterKey } from './secretBox.js';

describe('SecretBox', () => {
  const box = new SecretBox(randomBytes(32));

  it('round-trips and never repeats ciphertext', () => {
    const a = box.seal('hunter2', 'user:1:totp');
    expect(a).toMatch(/^v1:/);
    expect(a).not.toContain('hunter2');
    expect(box.seal('hunter2', 'user:1:totp')).not.toBe(a);
    expect(box.open(a, 'user:1:totp')).toBe('hunter2');
  });

  it('rejects a ciphertext moved to another owner (AAD)', () => {
    const a = box.seal('x', 'user:1:totp');
    expect(() => box.open(a, 'user:2:totp')).toThrow();
  });

  it('rejects tampering and the wrong key', () => {
    const a = box.seal('x', 'k');
    const raw = Buffer.from(a.slice(3), 'base64');
    raw[raw.length - 20]! ^= 1;
    expect(() => box.open('v1:' + raw.toString('base64'), 'k')).toThrow();
    expect(() => new SecretBox(randomBytes(32)).open(a, 'k')).toThrow();
  });
});

describe('recovery code', () => {
  it('has five groups of five unambiguous characters', () => {
    expect(generateRecoveryCode()).toMatch(/^([0-9A-HJKMNP-TV-Z]{5}-){4}[0-9A-HJKMNP-TV-Z]{5}$/);
  });

  it('wraps and unwraps the master key, forgiving case and dashes', () => {
    const key = randomBytes(32);
    const code = generateRecoveryCode();
    const wrapped = wrapMasterKey(key, code);
    expect(unwrapMasterKey(wrapped, code.toLowerCase().replace(/-/g, '')).equals(key)).toBe(true);
    expect(() => unwrapMasterKey(wrapped, generateRecoveryCode())).toThrow();
  });
});
