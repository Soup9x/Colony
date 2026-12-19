import {
  get,
  iconFromSite,
  put,
  type BoardDoc,
  type BoardSummary,
  type WidgetType,
} from '../api.js';
import { placeItems, type NewItem } from './placement.js';

/**
 * What module pages get as `context.boards` (admins only): list boards and widget types,
 * and add items to a board. Runs in the browser with the admin's own session, through the
 * same board API the editor uses; modules' backends still can't touch boards.
 */
export const boardsApi = {
  async list(): Promise<BoardSummary[]> {
    return (await get<{ items: BoardSummary[] }>('/boards')).items;
  },
  async widgetTypes(): Promise<Pick<WidgetType, 'key' | 'moduleId' | 'name' | 'sizes'>[]> {
    return (await get<{ items: WidgetType[] }>('/widgets')).items.map((w) => ({
      key: w.key,
      moduleId: w.moduleId,
      name: w.name,
      sizes: w.sizes,
    }));
  },
  /** Append items (flowed below what's there). Returns the board and how many were added. */
  async addItems(
    board: number | string,
    items: NewItem[],
  ): Promise<{ boardId: number; slug: string; added: number }> {
    items = await withSiteIcons(items);
    const doc = await get<BoardDoc>(`/boards/${encodeURIComponent(String(board))}`);
    const current = doc.items.map(({ effective: _e, ...it }) => it);
    const next = placeItems(current, doc.options.columns ?? 12, items);
    await put<BoardDoc>(`/boards/${doc.id}/content`, { revision: doc.revision, items: next });
    return { boardId: doc.id, slug: doc.slug, added: next.length - current.length };
  },
};

/**
 * Items without an icon whose widget takes it from an address (`x-colony-icon-site`, e.g. app
 * tiles) get the site's icon, as in the editor. A site without a usable icon keeps none.
 */
async function withSiteIcons(items: NewItem[]): Promise<NewItem[]> {
  return (await fillSiteIcons(items)).items;
}

/**
 * Copies of `items` where each one without an icon, whose widget takes it from an address,
 * has the site's icon (or a library icon by the app's name when the site can't be read).
 * Also on a board already set up (the editor's "Find missing icons"). `filled` counts the
 * icons found, `missing` the items still without one.
 */
export async function fillSiteIcons<
  T extends { widget?: string | null; options?: Record<string, unknown> },
>(items: T[]): Promise<{ items: T[]; filled: number; missing: number }> {
  const types = (await get<{ items: WidgetType[] }>('/widgets')).items;
  const fieldsOf = new Map(
    types.map((w) => [
      w.key,
      Object.entries(w.optionsSchema?.properties ?? {}).flatMap(([name, prop]) =>
        prop.format === 'colony-icon' && prop['x-colony-icon-site']
          ? [{ name, site: prop['x-colony-icon-site'] }]
          : [],
      ),
    ]),
  );
  const out = items.map((it) => ({ ...it, options: { ...it.options } }));
  const todo = out.flatMap((it) =>
    (fieldsOf.get(it.widget ?? '') ?? []).flatMap((f) => {
      const site = it.options[f.site];
      return !it.options[f.name] && typeof site === 'string' && /^https?:\/\//i.test(site)
        ? [{ it, name: f.name, site }]
        : [];
    }),
  );
  let filled = 0;
  // A few at a time: each one is a fetch by Colony's server.
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(
      todo.slice(i, i + 4).map(async (job) => {
        job.it.options[job.name] = await iconFromSite(
          job.site,
          typeof job.it.options.name === 'string' ? job.it.options.name : undefined,
        ).catch(() => undefined);
        if (job.it.options[job.name] === undefined) delete job.it.options[job.name];
        else filled++;
      }),
    );
  }
  return { items: out, filled, missing: todo.length - filled };
}
