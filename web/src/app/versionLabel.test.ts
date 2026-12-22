import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import { agentVersion, isDevVersion, versionLabel } from './updates.js';

const t = ((key: string, o?: Record<string, unknown>) =>
  o?.date ? `${key}:${String(o.date)}` : key) as unknown as TFunction;
const date = (d: string) => d.slice(0, 10);

describe('version labels', () => {
  it('shows release numbers as they are', () => {
    expect(isDevVersion('1.2.0')).toBe(false);
    expect(versionLabel({ version: '1.2.0', commitDate: '2026-12-19T10:00:00Z' }, t, date)).toBe(
      '1.2.0',
    );
    expect(agentVersion('1.2.0', t)).toBe('1.2.0');
  });

  it('calls a build from a clone by its commit date', () => {
    expect(isDevVersion('0.0.0-dev')).toBe(true);
    expect(
      versionLabel({ version: '0.0.0-dev', commitDate: '2026-12-19T10:00:00Z' }, t, date),
    ).toBe('about.buildOf:2026-12-19');
    expect(versionLabel({ version: '0.0.0-dev', commitDate: null }, t, date)).toBe(
      'about.devBuild',
    );
    expect(agentVersion('0.0.0-dev', t)).toBe('agents.devBuild');
    expect(agentVersion(null, t)).toBe('—');
  });

  it('calls a numbered agent build from a clone by its number', () => {
    const named = ((key: string, o?: Record<string, unknown>) =>
      o?.number ? `${key}:${String(o.number)}` : key) as unknown as TFunction;
    expect(agentVersion('0.0.0-dev.12', named)).toBe('agents.build:12');
    expect(agentVersion('0.0.0-dev', named)).toBe('agents.devBuild');
    expect(agentVersion('1.2.0-dev.3', named)).toBe('1.2.0-dev.3');
  });
});
