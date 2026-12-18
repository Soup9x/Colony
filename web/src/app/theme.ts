export type ThemeName = 'dark' | 'light';
const KEY = 'colony.theme';

/** Phase 1: dark/light per browser. Phase 3 replaces this with saved themes from the server. */
export function getTheme(): ThemeName {
  return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark';
}

export function setTheme(theme: ThemeName) {
  localStorage.setItem(KEY, theme);
  applyTheme(theme);
}

export function applyTheme(theme: ThemeName = getTheme()) {
  document.documentElement.dataset.theme = theme;
  const color = getComputedStyle(document.documentElement)
    .getPropertyValue('--colony-color-bg')
    .trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
  // Charts read token colors at draw time.
  document
    .querySelectorAll<HTMLElement & { refreshTheme?: () => void }>('colony-chart')
    .forEach((c) => c.refreshTheme?.());
}
