import { describe, expect, it } from 'vitest';
import { bangUrl, matches, parseBang } from './palette.js';

const bangs = [
  { key: 'g', name: 'Google', url: 'https://www.google.com/search?q=%s' },
  { key: 'gh', name: 'GitHub', url: 'https://github.com/search?q=%s&type=code' },
];

describe('palette', () => {
  it('recognises bang shortcuts and builds their URL', () => {
    expect(parseBang('!g colony dashboard', bangs)).toMatchObject({
      bang: { key: 'g' },
      words: 'colony dashboard',
    });
    expect(parseBang('!GH', bangs)).toMatchObject({ bang: { key: 'gh' }, words: '' });
    expect(parseBang('!nope x', bangs)).toBeNull();
    expect(parseBang('g colony', bangs)).toBeNull();
    expect(bangUrl(bangs[1]!, 'a&b c')).toBe('https://github.com/search?q=a%26b%20c&type=code');
  });

  it('matches every word anywhere', () => {
    expect(matches('adm int', 'Admin', 'Integrations')).toBe(true);
    expect(matches('admin jobs', 'Admin', 'Integrations')).toBe(false);
    expect(matches('', 'x')).toBe(true);
  });
});
