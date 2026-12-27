# Theming

Colony's look comes from CSS custom properties (tokens) named `--colony-*`. Every component,
in the shell and in modules, uses them, so changing a token restyles everything, including
inside the components' shadow DOM.

Source: `web/src/design-system/tokens.css`. The live showcase is at `/design`.

## Themes

A theme is a small set of values; Colony turns them into the tokens below.

| Value         | Token(s)                                                                         | Range                                                                                                  |
| ------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `base`        | `data-theme` on `<html>`: every token's dark or light default                    | `dark`, `light`                                                                                        |
| `accent`      | `color-accent`, `color-accent-contrast` (black or white, whichever reads best)   | hex                                                                                                    |
| `background`  | `color-bg`                                                                       | hex                                                                                                    |
| `card`        | `color-surface` (+ `color-surface-raised`, `color-border` mixed from it)         | hex                                                                                                    |
| `text`        | `color-text` (+ `color-text-muted`, `color-text-faint` mixed from it and `card`) | hex                                                                                                    |
| `cardOpacity` | `card-opacity` (`card-bg` uses it, so backgrounds show through cards)            | 0.2–1                                                                                                  |
| `radius`      | `radius` (`radius-sm`, `radius-lg` follow)                                       | 0–24 px                                                                                                |
| `density`     | `density` (scales `space-1` … `space-7`)                                         | 0.75–1.25                                                                                              |
| `gap`         | `board-gap`; also the grid's spacing between items                               | 0–32 px                                                                                                |
| `font`        | `font-sans`                                                                      | `system` (Inter, bundled), `humanist`, `geometric`, `rounded`, `serif`, `mono` (nothing is downloaded) |

Unset values keep the base's tokens. Admins pick a theme from the gallery in **Admin →
Appearance** (**Use** makes it the theme for dark or light mode, whichever it's made for), and
save their own there (up to 50): from scratch, or by duplicating any theme. The theme being
edited previews across the whole app until it's saved or cancelled.

### Built-in themes

- Dark: **Colony Dark** (the default), Midnight, True Black, Forest, Synthwave, Terminal, Nord,
  Dracula, Tokyo Night, Catppuccin Mocha, Gruvbox Dark, Solarized Dark.
- Light: **Colony Light** (the default), Sky, Blossom, Paper, Catppuccin Latte, Solarized Light.

They're in `core/src/hub/builtInThemes.ts`. They can't be changed or deleted, and an id is kept
forever, since settings and boards refer to it. A test checks that text, muted text and the
accent as text have a contrast of at least 4.5:1 on the cards and the background of each.

These follow color palettes made by others, slightly adapted where that contrast needs it:
[Nord](https://www.nordtheme.com), [Dracula](https://draculatheme.com),
[Tokyo Night](https://github.com/folke/tokyonight.nvim),
[Catppuccin](https://catppuccin.com), [Gruvbox](https://github.com/morhetz/gruvbox) and
[Solarized](https://ethanschoonover.com/solarized/).

### What applies, in order

1. **Global theme**: Admin → Appearance picks a theme for dark mode and one for light mode,
   and the default mode (dark, light, or follow the device). Each browser can still flip
   dark/light with the top-bar button (remembered per browser).
2. **Board override** (board settings → Appearance): another theme for this board (it then
   ignores the mode, e.g. for a wall display), and/or individual values on top.
3. **Item accent** (item settings): sets `--colony-color-accent` on that item, so the widget
   inside follows it.
4. **Custom CSS**: global (Admin → Appearance), then the board's own. Both load after
   Colony's styles, so they win at equal specificity.

Changes reach every open page at once over the live connection; nothing needs a reload.
Module widgets re-theme with the shell because tokens inherit into their shadow DOM.

### Backgrounds

Per board: none, a color, a gradient (two colors and an angle), or an image (uploaded, or an
http(s) URL) with fit (cover, contain, tile, center) and blur. Any kind can be dimmed.
Uploads are PNG, JPEG, WebP or GIF up to 10 MB, checked by content, stored under
`<data>/uploads` by SHA-256 and served from `/uploads/<hash>.<ext>`. Lower the theme's
card opacity to let a background show through cards.

## Tokens

| Group  | Tokens                                                                                                                                                                                                                                         |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Color  | `color-bg`, `color-surface`, `color-surface-raised`, `color-border`, `color-text`, `color-text-muted`, `color-text-faint`, `color-accent`, `color-accent-contrast`, `color-accent-text`, `color-meter`, `color-focus`, `overlay`, `bg-pattern` |
| Status | `color-up`, `color-degraded`, `color-down`, `color-unknown`                                                                                                                                                                                    |
| Cards  | `card-bg`, `card-border`, `card-opacity`, `shadow`                                                                                                                                                                                             |
| Space  | `space-1` … `space-7`, `density`                                                                                                                                                                                                               |
| Type   | `font-sans`, `font-display`, `font-mono`, `text-xs` … `text-2xl`, `weight-normal/medium/bold`, `line-height`                                                                                                                                   |
| Shape  | `radius-sm`, `radius`, `radius-lg`, `radius-pill`                                                                                                                                                                                              |
| Motion | `motion-fast`, `motion-normal`, `motion-slow`, `ease` (all reduced to 0 under `prefers-reduced-motion`)                                                                                                                                        |

Prefix every token with `--colony-`, e.g. `--colony-color-accent`.

- `color-accent-text`: the accent as small text (links, the current page). In light mode it's
  the accent darkened, since a bright accent on white is too faint for small text.
- `color-meter`: meter bars below their warn level (neutral, so a normal reading never looks
  like a warning).
- `font-display`: headings, the name in the top bar, card titles and big figures.
- `bg-pattern`: an image behind the whole app (`none` by default), e.g. a CSS `url(...)` tile.

### The look: Havron

Colony Dark and Colony Light follow the Havron Technology brand: Signal Orange (`#F26B1D`) on
Charcoal (`#16181D`) with Comb Line (`#2C2F37`) borders in dark mode; Charcoal text on Bone
(`#F1F1EF`) with Deep Orange (`#E0561A`) in light mode. Buttons put Charcoal text on orange
(5.8:1; white on orange is only 3:1). Text is Inter, headings Oxanium, both bundled with
Colony under the SIL Open Font License (nothing is downloaded at run time). The logo is
Colony's own three joined nodes, in charcoal, inside the brand's rounded orange hexagon (a
64-unit grid: `web/src/assets/logo.svg`, content-hashed so a new logo shows straight after
an update; `web/public/favicon.svg` is the same drawing for the manifest). Backgrounds stay plain: the
brand's honeycomb pattern was tried and dropped as distracting.

## Stable class names

Custom CSS can rely on these; they won't be renamed within v1.

| Class                           | What                                                           |
| ------------------------------- | -------------------------------------------------------------- |
| `.colony-topbar`                | The top bar                                                    |
| `.colony-tabbar`                | The pages along the bottom on phones                           |
| `.colony-board`                 | A board page (`data-board="<slug>"` names it)                  |
| `.colony-board.is-editing`      | …while edit mode is on                                         |
| `.colony-board-title`           | The board's heading                                            |
| `.colony-board-grid`            | The grid (`data-breakpoint` is `lg`, `md` or `sm`)             |
| `.colony-board-bg`              | The background layer (`.colony-board-bg-image`, `-dim` inside) |
| `.colony-item`                  | Any item; `.colony-item--widget` for widgets                   |
| `.colony-section`               | A section; `.is-collapsed` when collapsed                      |
| `.board-cell[data-item="<id>"]` | An item's cell (ids are stable; see the board's API response)  |

Inside a widget, a module's own element is `colony-<moduleId>-<name>` (e.g.
`colony-hello-greeting`); style it through tokens, since its internals are its shadow DOM.

Example: a quieter board for a wall display.

```css
.colony-board[data-board='wall'] .colony-item {
  border: 0;
  box-shadow: none;
}
.colony-board[data-board='wall'] .colony-board-title {
  display: none;
}
```

## Text inside design-system components

The few words the components show themselves (the modal's close label, "stale", the empty
table and chart texts, status names) come from a strings registry: `setStrings()` in
`web/src/design-system/components/base.ts`. The defaults are English; the shell fills them
from i18n (`web/src/app/designSystemStrings.ts`), so the design system never imports the app.
