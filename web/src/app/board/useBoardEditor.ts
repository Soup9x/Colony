import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { ApiError, get, put, type BoardDoc } from '../api.js';
import { initialState, reduce, type EditorDoc } from './editor.js';

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error' | 'conflict';
export const SAVE_DELAY_MS = 700;

export const docOf = (b: BoardDoc): EditorDoc => ({
  items: b.items.map(({ effective: _e, ...it }) => it),
  customLayouts: b.options.customLayouts ?? [],
});

/**
 * Editor state for one board, saved automatically: a debounced PUT with the revision it is
 * based on. One save at a time; edits made while saving go out right after. A conflict (the
 * board changed elsewhere) stops saving until the user reloads.
 */
export function useBoardEditor(board: BoardDoc, queryKey: unknown[]) {
  const qc = useQueryClient();
  const [state, dispatch] = useReducer(reduce, board, (b) =>
    initialState(docOf(b), b.options.columns ?? 12),
  );
  const [status, setStatus] = useState<SaveStatus>('idle');
  const [error, setError] = useState<unknown>(null);
  const revision = useRef(board.revision);
  const loaded = useRef(`${board.id}:${board.revision}`);
  const inFlight = useRef<Promise<void> | null>(null);
  const latest = useRef(state);
  latest.current = state;

  // A different board, or a newer version from the server while nothing is unsaved.
  useEffect(() => {
    const key = `${board.id}:${board.revision}`;
    if (key === loaded.current) return;
    if (latest.current.dirty && board.id === Number(loaded.current.split(':')[0])) return;
    loaded.current = key;
    revision.current = board.revision;
    dispatch({ type: 'load', doc: docOf(board), columns: board.options.columns ?? 12 });
    setStatus('idle');
  }, [board]);

  const saveNow = useCallback(async (): Promise<void> => {
    if (inFlight.current) {
      await inFlight.current;
      return saveNow();
    }
    const s = latest.current;
    if (!s.dirty || status === 'conflict') return;
    const sent = s.doc;
    setStatus('saving');
    const run = (async () => {
      try {
        const saved = await put<BoardDoc>(`/boards/${board.id}/content`, {
          revision: revision.current,
          items: sent.items,
          customLayouts: sent.customLayouts,
        });
        revision.current = saved.revision;
        loaded.current = `${saved.id}:${saved.revision}`;
        qc.setQueryData(queryKey, saved);
        void qc.invalidateQueries({ queryKey: ['boards'] });
        if (latest.current.doc === sent) dispatch({ type: 'saved' });
        setStatus('saved');
        setError(null);
      } catch (e) {
        setError(e);
        setStatus(e instanceof ApiError && e.code === 'board_conflict' ? 'conflict' : 'error');
      }
    })();
    inFlight.current = run;
    await run;
    inFlight.current = null;
    // Changes made while saving.
    if (latest.current.dirty && latest.current.doc !== sent) await saveNow();
  }, [board.id, qc, queryKey, status]);

  useEffect(() => {
    if (!state.dirty || status === 'conflict') return;
    const t = setTimeout(() => void saveNow(), SAVE_DELAY_MS);
    return () => clearTimeout(t);
  }, [state.doc, state.dirty, status, saveNow]);

  /** Drop local changes and take the server's version. */
  const reload = useCallback(async () => {
    const fresh = await qc.fetchQuery({
      queryKey,
      queryFn: () => get<BoardDoc>(`/boards/${board.id}`),
      staleTime: 0,
    });
    revision.current = fresh.revision;
    loaded.current = `${fresh.id}:${fresh.revision}`;
    dispatch({ type: 'load', doc: docOf(fresh), columns: fresh.options.columns ?? 12 });
    setStatus('idle');
    setError(null);
  }, [board.id, qc, queryKey]);

  return { state, dispatch, status, error, flush: saveNow, reload };
}
