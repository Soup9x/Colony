import { describe, expect, it } from 'vitest';
import { COLONY_API, CORE_VERSION } from './version.js';

describe('version', () => {
  it('exposes a semver-ish core version and API major', () => {
    expect(CORE_VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(COLONY_API).toBe(1);
  });
});
