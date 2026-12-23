import type { AttentionEntry } from '@colony/sdk';

/** What admins hid, by the line's key. */
export type HideFor = 'day' | 'fixed' | 'always';

export interface Hidden {
  for: HideFor;
  /** When it was hidden (ms). */
  at: number;
  /** What it said, to name it while it isn't a problem. */
  title: string;
  /** `fixed`: when the problem was first seen gone (ms). */
  goneAt?: number;
}
export type HiddenMap = Record<string, Hidden>;

export const DAY_MS = 86_400_000;
/** Shorter than this and the problem isn't fixed: a restart of Colony or an agent looks so too. */
export const FIXED_MS = 10 * 60_000;
export const MAX_HIDDEN = 300;

/**
 * What is still hidden now. `keys`: the problems there are, or null when that isn't known for
 * certain (a module didn't answer). The same object when nothing changed.
 */
export function prune(hidden: HiddenMap, keys: Set<string> | null, now: number): HiddenMap {
  let changed = false;
  const out: HiddenMap = {};
  for (const [key, h] of Object.entries(hidden)) {
    if (h.for === 'day' && now - h.at >= DAY_MS) {
      changed = true;
      continue;
    }
    if (h.for !== 'fixed' || !keys) {
      out[key] = h;
      continue;
    }
    if (keys.has(key)) {
      const { goneAt, ...still } = h;
      if (goneAt !== undefined) changed = true;
      out[key] = still;
    } else if (h.goneAt === undefined) {
      changed = true;
      out[key] = { ...h, goneAt: now };
    } else if (now - h.goneAt >= FIXED_MS) changed = true;
    else out[key] = h;
  }
  return changed ? out : hidden;
}

export interface ListData {
  items: AttentionEntry[];
  more: number;
  unchecked: string[];
  watching: number;
  /** Hidden lines, those that are a problem now first. */
  hidden: { key: string; title: string; for: HideFor; until: string | null; now: boolean }[];
}

export function split(
  items: AttentionEntry[],
  hidden: HiddenMap,
): Pick<ListData, 'items' | 'hidden'> {
  const now = new Map(items.map((i) => [i.key, i]));
  return {
    items: items.filter((i) => !Object.hasOwn(hidden, i.key)),
    hidden: Object.entries(hidden)
      .map(([key, h]) => ({
        key,
        title: now.get(key)?.title ?? h.title,
        for: h.for,
        until: h.for === 'day' ? new Date(h.at + DAY_MS).toISOString() : null,
        now: now.has(key),
      }))
      .sort((a, b) => Number(b.now) - Number(a.now) || a.title.localeCompare(b.title)),
  };
}
