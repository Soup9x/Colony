import { useSyncExternalStore } from 'react';

/**
 * Themes in the browser. The server keeps named themes and the global appearance
 * (`GET /appearance`); this module resolves what applies right now and writes it as
 * `--colony-*` custom properties on <html>, which reach every component and every module
 * widget's shadow DOM. Order: global theme for the mode → board theme override → editor
 * preview; item accents are set on the item; custom CSS (global, then board) comes last.
 * docs/THEMING.md documents the tokens and stable class names.
 */

export type ThemeName = 'dark' | 'light';
export const FONTS = ['system', 'humanist', 'geometric', 'rounded', 'serif', 'mono'] as const;
export type Font = (typeof FONTS)[number];

export interface ThemeTokens {
  base: ThemeName;
  accent?: string | null;
  background?: string | null;
  card?: string | null;
  text?: string | null;
  cardOpacity?: number;
  radius?: number;
  density?: number;
  gap?: number;
  font?: Font;
}

export interface Theme {
  id: string;
  name: string;
  builtIn: boolean;
  tokens: ThemeTokens;
}

export interface Appearance {
  mode: ThemeName | 'auto';
  dark: string;
  light: string;
  customCss: string;
  themes: Theme[];
}

export interface BoardTheme {
  use?: string | null;
  tokens?: Partial<ThemeTokens>;
}

export interface Background {
  kind: 'none' | 'color' | 'gradient' | 'image';
  color?: string | null;
  from?: string | null;
  to?: string | null;
  angle?: number;
  image?: string | null;
  blur?: number;
  dim?: number;
  fit?: 'cover' | 'contain' | 'tile' | 'center';
}

/** Font stacks: Colony's own (Inter, shipped with it) or the device's; nothing is fetched. */
export const FONT_STACKS: Record<Font, string> = {
  system:
    "'Inter Variable', 'Inter', 'Segoe UI Variable', system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
  humanist:
    "Seravek, 'Gill Sans Nova', Ubuntu, Calibri, 'DejaVu Sans', source-sans-pro, sans-serif",
  geometric: "Avenir, Montserrat, Corbel, 'URW Gothic', source-sans-pro, sans-serif",
  rounded:
    "ui-rounded, 'Hiragino Maru Gothic ProN', Quicksand, Comfortaa, Manjari, 'Arial Rounded MT', 'Arial Rounded MT Bold', Calibri, source-sans-pro, sans-serif",
  serif: "Charter, 'Bitstream Charter', 'Sitka Text', Cambria, Georgia, serif",
  mono: "ui-monospace, 'SF Mono', 'Cascadia Code', 'Source Code Pro', Menlo, Consolas, 'DejaVu Sans Mono', monospace",
};

export const DEFAULT_GAP = 12;

/** Used until the server's list of built-in themes (core/src/hub/builtInThemes.ts) is here. */
export const BUILT_IN: Theme[] = [
  { id: 'colony-dark', name: 'Colony Dark', builtIn: true, tokens: { base: 'dark' } },
  { id: 'colony-light', name: 'Colony Light', builtIn: true, tokens: { base: 'light' } },
];
const FALLBACK: Appearance = {
  mode: 'dark',
  dark: 'colony-dark',
  light: 'colony-light',
  customCss: '',
  themes: BUILT_IN,
};

// ---- pure helpers (tested) ---------------------------------------------------------------

function rgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join('') : m[1]!;
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** Text color for content on `hex`: near-black or white, whichever contrasts more (WCAG). */
export function contrastOn(hex: string): string {
  const c = rgb(hex);
  if (!c) return '#ffffff';
  const l = luminance(c);
  return (l + 0.05) / 0.05 > 1.05 / (l + 0.05) ? '#0b1220' : '#ffffff';
}

/**
 * `share` of a color over another. Hex when both are known, since charts paint text colors on
 * a canvas; without the other color, the card's token stands in.
 */
function mix(color: string, over: string | null | undefined, share: number): string {
  const a = rgb(color);
  const b = over ? rgb(over) : null;
  if (!a || !b)
    return `color-mix(in srgb, ${color} ${share * 100}%, ${over ?? 'var(--colony-color-surface)'})`;
  const hex = a.map((c, i) => Math.round(c * share + b[i]! * (1 - share)));
  return `#${hex.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

/** How much of the text color is left in muted and faint text. */
const MUTED = { dark: 0.68, light: 0.86 };
const FAINT = { dark: 0.45, light: 0.55 };

/** Custom properties for a set of theme values; unset values keep the base's tokens. */
export function themeVars(t: Partial<ThemeTokens>): Record<string, string> {
  const v: Record<string, string> = {};
  if (t.accent) {
    v['--colony-color-accent'] = t.accent;
    v['--colony-color-accent-contrast'] = contrastOn(t.accent);
  }
  if (t.background) v['--colony-color-bg'] = t.background;
  if (t.card) {
    v['--colony-color-surface'] = t.card;
    v['--colony-color-surface-raised'] =
      `color-mix(in srgb, ${t.card} 92%, var(--colony-color-text))`;
    v['--colony-color-border'] = `color-mix(in srgb, ${t.card} 84%, var(--colony-color-text))`;
  }
  if (t.text) {
    const base = t.base ?? 'dark';
    v['--colony-color-text'] = t.text;
    v['--colony-color-text-muted'] = mix(t.text, t.card, MUTED[base]);
    v['--colony-color-text-faint'] = mix(t.text, t.card, FAINT[base]);
  }
  if (t.cardOpacity !== undefined) v['--colony-card-opacity'] = String(t.cardOpacity);
  if (t.radius !== undefined) v['--colony-radius'] = `${t.radius}px`;
  if (t.density !== undefined) v['--colony-density'] = String(t.density);
  if (t.gap !== undefined) v['--colony-board-gap'] = `${t.gap}px`;
  if (t.font) v['--colony-font-sans'] = FONT_STACKS[t.font];
  return v;
}

/** Drop nulls so a later layer's "unset" doesn't erase an earlier layer's value. */
const defined = (t: Partial<ThemeTokens> | undefined) =>
  Object.fromEntries(Object.entries(t ?? {}).filter(([, x]) => x !== null && x !== undefined));

export function resolveTokens(
  a: Appearance,
  mode: ThemeName,
  board?: BoardTheme | null,
  preview?: Partial<ThemeTokens> | null,
): ThemeTokens {
  const byId = (id: string | null | undefined) =>
    id ? a.themes.find((x) => x.id === id) : undefined;
  const global = byId(mode === 'dark' ? a.dark : a.light) ?? BUILT_IN[mode === 'dark' ? 0 : 1]!;
  // A preview with its own base is a whole theme being edited: show it as it will look.
  if (preview?.base) return defined(preview) as unknown as ThemeTokens;
  const base = byId(board?.use) ?? global;
  return {
    ...base.tokens,
    ...defined(board?.tokens),
    ...defined(preview ?? undefined),
  } as ThemeTokens;
}

/** CSS for a board background layer (the element is fixed behind the board). */
export function backgroundStyle(b: Background | null | undefined): Record<string, string> | null {
  if (!b || b.kind === 'none') return null;
  if (b.kind === 'color' && b.color) return { background: b.color };
  if (b.kind === 'gradient') {
    return {
      background: `linear-gradient(${b.angle ?? 135}deg, ${b.from ?? 'transparent'}, ${b.to ?? 'transparent'})`,
    };
  }
  if (b.kind === 'image' && b.image) {
    const fit = b.fit ?? 'cover';
    return {
      backgroundImage: `url(${JSON.stringify(b.image)})`,
      backgroundSize: fit === 'tile' ? 'auto' : fit === 'center' ? 'auto' : fit,
      backgroundRepeat: fit === 'tile' ? 'repeat' : 'no-repeat',
      backgroundPosition: 'center',
    };
  }
  return null;
}

// ---- the live state ----------------------------------------------------------------------

const MODE_KEY = 'colony.theme';
const CACHE_KEY = 'colony.appearance';

interface State {
  appearance: Appearance;
  board: { theme: BoardTheme | null; customCss: string } | null;
  preview: { tokens: Partial<ThemeTokens> | null; customCss?: string | null } | null;
}

const state: State = { appearance: loadCached(), board: null, preview: null };
let tokens: ThemeTokens = { base: 'dark' };
const listeners = new Set<() => void>();
let applied: string[] = [];

function loadCached(): Appearance {
  try {
    const a = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as Appearance | null;
    return a && Array.isArray(a.themes) ? a : FALLBACK;
  } catch {
    return FALLBACK;
  }
}

const prefersDark = () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;

/** This browser's choice from the top-bar toggle, if any. */
function browserMode(): ThemeName | null {
  const m = localStorage.getItem(MODE_KEY);
  return m === 'dark' || m === 'light' ? m : null;
}

/** The mode in effect: this browser's toggle, else the global mode (auto = the device). */
export function getTheme(): ThemeName {
  const a = state.appearance.mode;
  return browserMode() ?? (a === 'auto' ? (prefersDark() ? 'dark' : 'light') : a);
}

/** The top-bar toggle: remembered per browser. */
export function setTheme(theme: ThemeName) {
  localStorage.setItem(MODE_KEY, theme);
  applyTheme();
}

function styleTag(id: string, css: string) {
  let el = document.getElementById(id) as HTMLStyleElement | null;
  if (!css) {
    el?.remove();
    return;
  }
  if (!el) {
    el = document.createElement('style');
    el.id = id;
  }
  // Always last in <head>, global before board, so they win over the app's own styles.
  document.head.appendChild(el);
  if (el.textContent !== css) el.textContent = css;
}

/** Recompute and write everything. Cheap; called on every change. */
export function applyTheme() {
  const root = document.documentElement;
  tokens = resolveTokens(state.appearance, getTheme(), state.board?.theme, state.preview?.tokens);
  root.dataset.theme = tokens.base;
  for (const name of applied) root.style.removeProperty(name);
  const vars = themeVars(tokens);
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(k, v);
  applied = Object.keys(vars);

  const preview = state.preview?.customCss;
  styleTag('colony-css-global', preview ?? state.appearance.customCss);
  styleTag('colony-css-board', state.board?.customCss ?? '');

  const color = getComputedStyle(root).getPropertyValue('--colony-color-bg').trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
  // Charts read token colors at draw time.
  document
    .querySelectorAll<HTMLElement & { refreshTheme?: () => void }>('colony-chart')
    .forEach((c) => c.refreshTheme?.());
  for (const fn of listeners) fn();
}

export function setAppearance(a: Appearance) {
  state.appearance = a;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(a));
  } catch {
    // private mode: no first-paint cache, that's all
  }
  applyTheme();
}

/** The board being shown sets its override; null when leaving it. */
export function setBoardLayer(layer: State['board']) {
  state.board = layer;
  applyTheme();
}

/** The theme editor previews unsaved values (null to stop). */
export function setPreview(p: State['preview']) {
  state.preview = p;
  applyTheme();
}

export function getAppearance(): Appearance {
  return state.appearance;
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** The tokens in effect (re-renders when they change). */
export function useThemeTokens(): ThemeTokens {
  return useSyncExternalStore(subscribe, () => tokens);
}

if (typeof window !== 'undefined') {
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (state.appearance.mode === 'auto' && !browserMode()) applyTheme();
  });
}
