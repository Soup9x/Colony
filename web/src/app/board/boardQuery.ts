import { get, type BoardDoc, type BoardSummary } from '../api.js';

/** A whole board by slug or "default". The board page and the previews share the cache. */
export const boardQuery = (ref: string) => ({
  queryKey: ['board', ref],
  queryFn: () => get<BoardDoc>(`/boards/${ref}`),
});

type Named = Pick<BoardSummary, 'isDefault' | 'slug'>;
export const boardRef = (b: Named) => (b.isDefault ? 'default' : b.slug);
export const boardPath = (b: Named) => (b.isDefault ? '/' : `/b/${b.slug}`);
