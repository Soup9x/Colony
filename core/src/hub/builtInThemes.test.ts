import { describe, expect, it } from 'vitest';
import { ThemeTokens } from './appearance.js';
import { BUILT_IN_THEMES } from './builtInThemes.js';

/** WCAG contrast ratio of two #rrggbb colors. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const s = parseInt(hex.slice(i, i + 2), 16) / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** `share` of a over b, as the web mixes muted text and the light base's accent text. */
const mix = (a: string, b: string, share: number) =>
  `#${[1, 3, 5]
    .map(
      (i) =>
        parseInt(a.slice(i, i + 2), 16) * share + parseInt(b.slice(i, i + 2), 16) * (1 - share),
    )
    .map((c) => Math.round(c).toString(16).padStart(2, '0'))
    .join('')}`;

describe('built-in themes', () => {
  it('have unique ids and names, and values the theme editor accepts', () => {
    expect(new Set(BUILT_IN_THEMES.map((t) => t.id)).size).toBe(BUILT_IN_THEMES.length);
    expect(new Set(BUILT_IN_THEMES.map((t) => t.name)).size).toBe(BUILT_IN_THEMES.length);
    for (const t of BUILT_IN_THEMES) {
      expect(t.builtIn).toBe(true);
      expect(t.id.length).toBeLessThanOrEqual(40);
      expect(ThemeTokens.parse(t.tokens)).toEqual(t.tokens);
    }
  });

  // Colony Dark and Light set no colors: theirs are in web/src/design-system/tokens.css.
  it.each(BUILT_IN_THEMES.filter((t) => t.tokens.card))('$name reads well', ({ tokens }) => {
    const { base, accent, background, card, text } = tokens;
    const muted = mix(text!, card!, base === 'dark' ? 0.68 : 0.86);
    const accentText = base === 'dark' ? accent! : mix(accent!, '#000000', 0.78);
    for (const under of [card!, background!]) {
      expect(contrast(text!, under)).toBeGreaterThanOrEqual(6);
      expect(contrast(muted, under)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(accentText, under)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
