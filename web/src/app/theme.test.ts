import { describe, expect, it } from 'vitest';
import {
  backgroundStyle,
  BUILT_IN,
  contrastOn,
  resolveTokens,
  themeVars,
  type Appearance,
} from './theme.js';

const appearance: Appearance = {
  mode: 'dark',
  dark: 't-neon',
  light: 'colony-light',
  customCss: '',
  themes: [
    ...BUILT_IN,
    {
      id: 't-neon',
      name: 'Neon',
      builtIn: false,
      tokens: { base: 'dark', accent: '#ff00aa', radius: 14 },
    },
    { id: 't-paper', name: 'Paper', builtIn: false, tokens: { base: 'light', font: 'serif' } },
  ],
};

describe('theme', () => {
  it('picks readable text for an accent', () => {
    expect(contrastOn('#ffffff')).toBe('#0b1220');
    expect(contrastOn('#ffd400')).toBe('#0b1220');
    expect(contrastOn('#1a237e')).toBe('#ffffff');
    expect(contrastOn('#f0a')).toBe(contrastOn('#ff00aa'));
  });

  it('turns theme values into tokens, leaving unset ones to the base', () => {
    expect(themeVars({ base: 'dark' })).toEqual({});
    expect(
      themeVars({ accent: '#ffd400', radius: 0, cardOpacity: 0.6, gap: 4, font: 'mono' }),
    ).toMatchObject({
      '--colony-color-accent': '#ffd400',
      '--colony-color-accent-contrast': '#0b1220',
      '--colony-radius': '0px',
      '--colony-card-opacity': '0.6',
      '--colony-board-gap': '4px',
      '--colony-font-sans': expect.stringContaining('monospace'),
    });
    expect(themeVars({ card: '#202020' })['--colony-color-border']).toContain('#202020');
  });

  it('mixes muted and faint text from the text color and the card', () => {
    expect(themeVars({ base: 'dark', text: '#ffffff', card: '#000000' })).toMatchObject({
      '--colony-color-text': '#ffffff',
      '--colony-color-text-muted': '#adadad',
      '--colony-color-text-faint': '#737373',
    });
    // Without a card color of its own, the base's card token stands in.
    expect(themeVars({ base: 'light', text: '#102030' })['--colony-color-text-muted']).toContain(
      'var(--colony-color-surface)',
    );
  });

  it('resolves global theme → board override → preview', () => {
    expect(resolveTokens(appearance, 'dark')).toMatchObject({ accent: '#ff00aa', radius: 14 });
    expect(resolveTokens(appearance, 'light')).toEqual({ base: 'light' });
    const board = {
      use: 't-paper',
      tokens: { accent: '#00aa88', radius: null as unknown as number },
    };
    expect(resolveTokens(appearance, 'dark', board)).toEqual({
      base: 'light',
      font: 'serif',
      accent: '#00aa88',
    });
    // Board values on top of the global theme; the editor preview wins over both.
    expect(resolveTokens(appearance, 'dark', { tokens: { gap: 4 } }, { radius: 2 })).toMatchObject({
      accent: '#ff00aa',
      gap: 4,
      radius: 2,
    });
    // A theme that no longer exists falls back.
    expect(resolveTokens({ ...appearance, dark: 'gone' }, 'dark')).toEqual({ base: 'dark' });
    expect(resolveTokens(appearance, 'dark', { use: 'gone' })).toMatchObject({ accent: '#ff00aa' });
  });

  it('builds board backgrounds', () => {
    expect(backgroundStyle(null)).toBeNull();
    expect(
      backgroundStyle({ kind: 'gradient', from: '#000000', to: '#ffffff', angle: 90 }),
    ).toEqual({
      background: 'linear-gradient(90deg, #000000, #ffffff)',
    });
    expect(backgroundStyle({ kind: 'image', image: '/uploads/a.png', fit: 'tile' })).toMatchObject({
      backgroundImage: 'url("/uploads/a.png")',
      backgroundRepeat: 'repeat',
    });
  });
});
