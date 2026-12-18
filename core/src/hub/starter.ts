import type { ItemInput } from './boards.js';

/**
 * The wizard's "sample layout" starter board (Phase 4.3): real Essentials and Apps widgets,
 * so a fresh install shows something useful. Only widgets that are installed are used.
 */

const WELCOME = `## Getting started

- **Edit** (top right) moves, resizes and adds widgets.
- **Add apps** in the top bar: paste a list of your services, or import a Homarr board.
- **Admin → Modules** has more widgets; **Admin → Integrations** connects services.
- Press **Ctrl K** to search everything.

This is a note: as an admin, hover it and choose Edit to change it.`;

/** "Europe/Oslo" → "Oslo", "America/Argentina/Buenos_Aires" → "Buenos Aires"; none for UTC. */
export function placeOf(timezone: string): string | null {
  if (!timezone.includes('/') || /^(Etc|SystemV)\//.test(timezone)) return null;
  return timezone.split('/').pop()!.replace(/_/g, ' ');
}

export function starterItems(opts: {
  timezone: string;
  /** Where the admin opened Colony (the tile's address). */
  origin: string;
  /** Colony's own port inside its container, for the tile's status check. */
  port: number;
  widgets: Set<string>;
}): ItemInput[] {
  const has = (k: string) => opts.widgets.has(k);
  const at = (x: number, y: number, w: number, h: number) => ({ lg: { x, y, w, h } });
  const items: ItemInput[] = [];
  const place = placeOf(opts.timezone);
  const weather = has('essentials.weather') && place !== null;

  if (has('essentials.clock'))
    items.push({
      id: 'starter-clock',
      kind: 'widget',
      widget: 'essentials.clock',
      options: {},
      layout: at(0, 0, 3, 1),
    });
  if (has('essentials.search'))
    items.push({
      id: 'starter-search',
      kind: 'widget',
      widget: 'essentials.search',
      options: {},
      layout: at(3, 0, weather ? 6 : 9, 1),
    });
  if (weather)
    items.push({
      id: 'starter-weather',
      kind: 'widget',
      widget: 'essentials.weather',
      title: 'Weather',
      options: { place },
      layout: at(9, 0, 3, 2),
    });
  if (has('apps.tile')) {
    if (has('essentials.spacer'))
      items.push({
        id: 'starter-apps-label',
        kind: 'widget',
        widget: 'essentials.spacer',
        options: { style: 'label', label: 'Apps' },
        layout: at(0, 1, 9, 1),
      });
    items.push({
      id: 'starter-colony',
      kind: 'widget',
      widget: 'apps.tile',
      options: {
        name: 'Colony',
        url: opts.origin,
        icon: `${opts.origin.replace(/\/$/, '')}/favicon.svg`,
        description: 'This dashboard',
        open: 'same',
        checkUrl: `http://127.0.0.1:${opts.port}/readyz`,
      },
      layout: at(0, 2, 2, 1),
    });
  }
  if (has('essentials.notes'))
    items.push({
      id: 'starter-welcome',
      kind: 'widget',
      widget: 'essentials.notes',
      title: 'Welcome',
      options: { text: WELCOME },
      layout: at(0, 3, 6, 3),
    });
  return items;
}
