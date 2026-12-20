import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type BoardDoc, type BoardItem } from '../api.js';
import type * as Api from '../api.js';
import { SAVE_DELAY_MS, useBoardEditor } from './useBoardEditor.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item = (id: string): BoardDoc['items'][number] => {
  const pos = { x: 0, y: 0, w: 4, h: 2 };
  return {
    id,
    parentId: null,
    kind: 'widget',
    widget: 'm.w',
    options: {},
    appearance: {},
    collapsed: false,
    layout: { lg: pos },
    effective: { lg: pos, md: pos, sm: pos },
  };
};
const doc = (revision: number, extra: Partial<BoardDoc> = {}): BoardDoc =>
  ({
    id: 1,
    slug: 'home',
    name: 'Home',
    revision,
    options: { columns: 12 },
    items: [item('a')],
    ...extra,
  }) as BoardDoc;

/** A tiny server: the board, its revision, and the same checks the core makes. */
let server: BoardDoc;
const puts: { revision: number; items: BoardItem[] }[] = [];
const put = vi.fn(async (_path: string, body: { revision: number; items: BoardItem[] }) => {
  puts.push(body);
  if (body.revision !== server.revision) {
    throw new ApiError(409, 'board_conflict', 'changed elsewhere', undefined, {
      revision: server.revision,
    });
  }
  server = {
    ...server,
    revision: server.revision + 1,
    items: body.items.map((it) => ({ ...it, effective: item('x').effective })),
  };
  return server;
});
/** PATCH /boards/:id as the settings dialog sends it: bumps the revision. */
const patchSettings = (change: Partial<BoardDoc>) =>
  (server = { ...server, ...change, revision: server.revision + 1 });

vi.mock('../api.js', async (original) => ({
  ...(await original<typeof Api>()),
  put: (path: string, body: never) => put(path, body),
  get: () => Promise.resolve(server),
}));

const KEY = ['board', 'home'];
let editor: ReturnType<typeof useBoardEditor>;
let root: Root;
let qc: QueryClient;

function Harness() {
  // Like BoardPage: the board comes from the query cache.
  const board = qc.getQueryData<BoardDoc>(KEY)!;
  editor = useBoardEditor(board, KEY);
  return null;
}
const render = () =>
  act(() =>
    root.render(
      <QueryClientProvider client={qc}>
        <Harness />
      </QueryClientProvider>,
    ),
  );
const rename = (title: string) =>
  act(() => editor.dispatch({ type: 'update', id: 'a', patch: { title } }));

describe('useBoardEditor', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    puts.length = 0;
    put.mockClear();
    server = doc(5);
    qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    qc.setQueryData(KEY, server);
    root = createRoot(document.createElement('div'));
    render();
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  it('saves edits after the delay, on the revision it loaded', async () => {
    rename('One');
    expect(editor.state.dirty).toBe(true);
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    expect(puts).toHaveLength(1);
    expect(puts[0]!.revision).toBe(5);
    expect(editor.status).toBe('saved');
    expect(editor.state.dirty).toBe(false);
  });

  it('our own settings change with edits pending is not a conflict', async () => {
    // What the settings dialog does: flush, PATCH, adopt the answer.
    rename('One');
    await act(() => editor.flush());
    expect(puts.map((p) => p.revision)).toEqual([5]);
    const changed = patchSettings({ name: 'Renamed' }); // revision 7
    act(() => editor.adopt(changed));
    render();

    rename('Two');
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    expect(puts.map((p) => p.revision)).toEqual([5, 7]);
    expect(editor.status).toBe('saved');
    expect(server.items[0]!.title).toBe('Two');
  });

  it('adopts the new revision even while edits are still unsaved', async () => {
    rename('One'); // dirty, the save hasn't gone out yet
    const changed = patchSettings({ name: 'Renamed' }); // revision 6
    act(() => editor.adopt(changed));
    render();
    // The unsaved edit is kept, not replaced by the server's copy.
    expect(editor.state.dirty).toBe(true);
    expect(editor.state.doc.items[0]!.title).toBe('One');

    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    expect(puts.map((p) => p.revision)).toEqual([6]);
    expect(editor.status).toBe('saved');
  });

  it('picks up changed columns once the pending edit is saved', async () => {
    rename('One');
    const changed = patchSettings({ options: { columns: 8 } } as Partial<BoardDoc>);
    act(() => editor.adopt(changed));
    render();
    expect(editor.state.columns).toBe(12);
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    render();
    expect(editor.status).toBe('saved');
    expect(editor.state.columns).toBe(8);
  });

  it("someone else's change is still a conflict", async () => {
    rename('One');
    patchSettings({ name: 'Theirs' }); // not ours: nothing adopted
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS));
    expect(editor.status).toBe('conflict');
    // Saving stops until the user reloads.
    rename('Two');
    await act(() => vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 3));
    expect(puts).toHaveLength(1);
    await act(() => editor.reload());
    expect(editor.status).toBe('idle');
    expect(editor.state.dirty).toBe(false);
  });
});
