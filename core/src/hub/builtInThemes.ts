import type { Theme } from './appearance.js';

/**
 * The themes that ship with Colony, in the order the gallery shows them: dark, then light.
 * They're served, never stored, so a new version of Colony can add or tune them. An id is
 * kept forever: settings and boards refer to it. `builtInThemes.test.ts` checks that text
 * reads well on each. Palettes made by others are credited in docs/THEMING.md.
 */
export const BUILT_IN_THEMES: Theme[] = (
  [
    { id: 'colony-dark', name: 'Colony Dark', tokens: { base: 'dark' } },
    {
      id: 'midnight',
      name: 'Midnight',
      tokens: {
        base: 'dark',
        accent: '#5b9dff',
        background: '#0b1020',
        card: '#131a2e',
        text: '#e6ecff',
        radius: 12,
      },
    },
    {
      id: 'true-black',
      name: 'True Black',
      tokens: {
        base: 'dark',
        accent: '#2dd4bf',
        background: '#000000',
        card: '#0c0c0e',
        text: '#f2f2f2',
      },
    },
    {
      id: 'forest',
      name: 'Forest',
      tokens: {
        base: 'dark',
        accent: '#e2b55a',
        background: '#0f1a15',
        card: '#17261f',
        text: '#e6f0e8',
        radius: 10,
      },
    },
    {
      id: 'synthwave',
      name: 'Synthwave',
      tokens: {
        base: 'dark',
        accent: '#ff5fc4',
        background: '#160d2b',
        card: '#241645',
        text: '#f4eaff',
        radius: 14,
      },
    },
    {
      id: 'terminal',
      name: 'Terminal',
      tokens: {
        base: 'dark',
        accent: '#39ff88',
        background: '#040805',
        card: '#0a120c',
        text: '#b8f5c6',
        radius: 0,
        font: 'mono',
      },
    },
    {
      id: 'nord',
      name: 'Nord',
      tokens: {
        base: 'dark',
        accent: '#88c0d0',
        background: '#2e3440',
        card: '#3b4252',
        text: '#eceff4',
      },
    },
    {
      id: 'dracula',
      name: 'Dracula',
      tokens: {
        base: 'dark',
        accent: '#bd93f9',
        background: '#21222c',
        card: '#282a36',
        text: '#f8f8f2',
      },
    },
    {
      id: 'tokyo-night',
      name: 'Tokyo Night',
      tokens: {
        base: 'dark',
        accent: '#7aa2f7',
        background: '#1a1b26',
        card: '#24283b',
        text: '#c0caf5',
      },
    },
    {
      id: 'catppuccin-mocha',
      name: 'Catppuccin Mocha',
      tokens: {
        base: 'dark',
        accent: '#cba6f7',
        background: '#11111b',
        card: '#1e1e2e',
        text: '#cdd6f4',
        radius: 12,
      },
    },
    {
      id: 'gruvbox-dark',
      name: 'Gruvbox Dark',
      tokens: {
        base: 'dark',
        accent: '#fe8019',
        background: '#1d2021',
        card: '#282828',
        text: '#ebdbb2',
        radius: 4,
      },
    },
    {
      id: 'solarized-dark',
      name: 'Solarized Dark',
      tokens: {
        base: 'dark',
        accent: '#35b5ab',
        background: '#002b36',
        card: '#073642',
        text: '#eee8d5',
      },
    },
    { id: 'colony-light', name: 'Colony Light', tokens: { base: 'light' } },
    {
      id: 'sky',
      name: 'Sky',
      tokens: {
        base: 'light',
        accent: '#1f6feb',
        background: '#e6eff9',
        card: '#ffffff',
        text: '#14233a',
        radius: 12,
      },
    },
    {
      id: 'blossom',
      name: 'Blossom',
      tokens: {
        base: 'light',
        accent: '#d6336c',
        background: '#fae9ef',
        card: '#fffafc',
        text: '#3a1f2b',
        radius: 16,
        font: 'rounded',
      },
    },
    {
      id: 'paper',
      name: 'Paper',
      tokens: {
        base: 'light',
        accent: '#a4482a',
        background: '#f1e8d6',
        card: '#fbf6ea',
        text: '#3b2f25',
        radius: 4,
        font: 'serif',
      },
    },
    {
      id: 'catppuccin-latte',
      name: 'Catppuccin Latte',
      tokens: {
        base: 'light',
        accent: '#8839ef',
        background: '#e6e9ef',
        card: '#eff1f5',
        text: '#4c4f69',
        radius: 12,
      },
    },
    {
      id: 'solarized-light',
      name: 'Solarized Light',
      tokens: {
        base: 'light',
        accent: '#268bd2',
        background: '#eee8d5',
        card: '#fdf6e3',
        text: '#073642',
      },
    },
  ] satisfies Omit<Theme, 'builtIn'>[]
).map((t) => ({ ...t, builtIn: true }));
