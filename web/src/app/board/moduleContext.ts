import { get, put, type BoardDoc, type BoardSummary, type WidgetType } from '../api.js';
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
    const doc = await get<BoardDoc>(`/boards/${encodeURIComponent(String(board))}`);
    const current = doc.items.map(({ effective: _e, ...it }) => it);
    const next = placeItems(current, doc.options.columns ?? 12, items);
    await put<BoardDoc>(`/boards/${doc.id}/content`, { revision: doc.revision, items: next });
    return { boardId: doc.id, slug: doc.slug, added: next.length - current.length };
  },
};
