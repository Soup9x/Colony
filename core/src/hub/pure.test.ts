import { describe, expect, it } from 'vitest';
import type { Db } from '../db/client.js';
import { DEFAULT_SETTINGS, getSettings } from '../settings/settings.js';
import { payloadMatches } from './alerts.js';
import { ambiguousSlug, publicOptions, slugify } from './boards.js';

/** Small rules that need no database. */
describe('event rule filters', () => {
  it('compares as text, so a typed 1 matches the number 1', () => {
    expect(payloadMatches({ exitCode: '1', ok: 'false' }, { exitCode: 1, ok: false })).toBe(true);
    expect(payloadMatches({ exitCode: 1 }, { exitCode: '1' })).toBe(true);
    expect(payloadMatches({ exitCode: '1' }, { exitCode: 2 })).toBe(false);
    expect(payloadMatches({ a: 'null' }, { a: null })).toBe(false);
    expect(payloadMatches({ a: '[object Object]' }, { a: {} })).toBe(false);
    expect(payloadMatches({ a: 'x' }, {})).toBe(false);
    expect(payloadMatches({}, null)).toBe(true);
  });
});

describe('board addresses', () => {
  it('never makes one the API would read as an id or the default board', () => {
    expect(slugify('2026')).toBe('board-2026');
    expect(slugify('Default')).toBe('board-default');
    expect(slugify('Home 2')).toBe('home-2');
    expect(slugify('!!!')).toBe('board');
    expect(ambiguousSlug('42')).toBe(true);
    expect(ambiguousSlug('default')).toBe(true);
    expect(ambiguousSlug('4k')).toBe(false);
  });
});

describe('options on a public board', () => {
  const schema = {
    type: 'object',
    properties: { url: { type: 'string', 'x-colony-private': true }, days: { type: 'integer' } },
  };
  it('leaves out the fields marked private', () => {
    expect(publicOptions({ url: 'https://example.com/secret.ics', days: 7 }, schema)).toEqual({
      days: 7,
    });
  });
  it('keeps everything else as it is', () => {
    const o = { days: 7 };
    expect(publicOptions(o, schema)).toBe(o);
    expect(publicOptions({ url: 'x' }, undefined)).toEqual({ url: 'x' });
    expect(publicOptions({ url: 'x' }, { properties: { url: { type: 'string' } } })).toEqual({
      url: 'x',
    });
  });
});

describe('stored settings', () => {
  const dbWith = (rows: { key: string; value: unknown }[]) =>
    ({ select: () => ({ from: () => Promise.resolve(rows) }) }) as unknown as Db;

  it('drops only the value that no longer validates', async () => {
    const s = await getSettings(
      dbWith([
        { key: 'require2fa', value: true },
        { key: 'wizardComplete', value: true },
        { key: 'heartbeatIntervalSec', value: 'often' },
      ]),
    );
    expect(s.require2fa).toBe(true);
    expect(s.wizardComplete).toBe(true);
    expect(s.heartbeatIntervalSec).toBe(DEFAULT_SETTINGS.heartbeatIntervalSec);
  });
});
