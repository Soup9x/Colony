# Theming

Colony's look comes from CSS custom properties (tokens) named `--colony-*`. Every component,
in the shell and in modules, uses them, so changing a token restyles everything, including
inside the components' shadow DOM.

Source: `web/src/design-system/tokens.css`. The live showcase is at `/design`.

## Themes

`<html data-theme="dark">` (default) or `"light"`. The toggle in the top bar remembers the
choice per browser.

## Tokens

| Group  | Tokens                                                                                                                                                                                       |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Color  | `color-bg`, `color-surface`, `color-surface-raised`, `color-border`, `color-text`, `color-text-muted`, `color-text-faint`, `color-accent`, `color-accent-contrast`, `color-focus`, `overlay` |
| Status | `color-up`, `color-degraded`, `color-down`, `color-unknown`                                                                                                                                  |
| Cards  | `card-bg`, `card-border`, `card-opacity`, `shadow`                                                                                                                                           |
| Space  | `space-1` … `space-7`, `density`                                                                                                                                                             |
| Type   | `font-sans`, `font-mono`, `text-xs` … `text-2xl`, `weight-normal/medium/bold`, `line-height`                                                                                                 |
| Shape  | `radius-sm`, `radius`, `radius-lg`, `radius-pill`                                                                                                                                            |
| Motion | `motion-fast`, `motion-normal`, `motion-slow`, `ease` (all reduced to 0 under `prefers-reduced-motion`)                                                                                      |

Prefix every token with `--colony-`, e.g. `--colony-color-accent`.

## Stable class names

Custom CSS can target these (more arrive with boards and widgets in Phase 3):

- `.colony-board`: the dashboard; `.colony-board-title`: its heading
- `.colony-board.is-editing`: while edit mode is on

Per-board and per-item custom CSS, accent colors and backgrounds arrive in Phase 3.
