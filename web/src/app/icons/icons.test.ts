import { describe, expect, it } from 'vitest';
import { iconSrc } from './icons.js';

describe('iconSrc', () => {
  it('maps references to URLs and refuses anything else', () => {
    expect(iconSrc('di:plex.svg')).toBe('/icons/di/plex.svg');
    expect(iconSrc(`/uploads/${'a'.repeat(64)}.png`)).toBe(`/uploads/${'a'.repeat(64)}.png`);
    expect(iconSrc('https://example.com/x.png')).toBe('https://example.com/x.png');
    expect(iconSrc('javascript:alert(1)')).toBeNull();
    expect(iconSrc('di:../../x.svg')).toBeNull();
    expect(iconSrc(null)).toBeNull();
  });
});
