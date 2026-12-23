import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useReducer, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import type { FormatPrefs } from '@colony/sdk/format';
import { ApiError, get, type BoardDoc, type BoardItem, type WidgetType } from '../api.js';
import { AppearanceBridge } from '../components/AppearanceBridge.js';
import { BoardBackground } from '../board/BoardBackground.js';
import { BoardClock, useBoardTab } from '../board/BoardChrome.js';
import { BoardGrid } from '../board/BoardGrid.js';
import { initialState, reduce } from '../board/editor.js';
import { frontendRunning } from '../board/modules.js';
import { docOf } from '../board/useBoardEditor.js';
import { live, useLive } from '../live.js';
import { setBoardLayer, useThemeTokens } from '../theme.js';
import { FormatPrefsContext } from '../useFormat.js';
import './dashboard.css';

interface Kiosk {
  board: BoardDoc;
  format: FormatPrefs;
  widgets: WidgetType[];
}

/**
 * `/k/:slug`: a public board for a wall display, signed out (SPEC: Access). Read-only:
 * no editing, no actions, no app chrome. Follows changes over the live socket, and shows a
 * plain message if the board stops being public.
 */
export function KioskPage() {
  const { t } = useTranslation();
  const { slug = '' } = useParams();
  const queryKey = useMemo(() => ['kiosk', slug], [slug]);
  const kiosk = useQuery({
    queryKey,
    queryFn: () => get<Kiosk>(`/kiosk/${encodeURIComponent(slug)}`),
    // A wall display keeps trying after an outage.
    retry: (n, err) => !(err instanceof ApiError && err.status === 404) && n < 1000,
    retryDelay: (n) => Math.min(30_000, 1000 * 2 ** n),
  });
  const qc = useQueryClient();

  useEffect(() => {
    // Opened in a browser that is signed in: when that session times out, the display goes on
    // as a signed-out one.
    live.onSignedOut = () => live.resume();
    const offAppearance = live.on('appearance', () => {
      void qc.invalidateQueries({ queryKey: ['appearance'] });
    });
    const offModules = live.on('modules', (m) => {
      const id = (m.data as { id?: string } | undefined)?.id ?? '';
      // Custom elements can't be redefined: new module code needs a fresh page.
      if (frontendRunning(id)) window.location.reload();
      else void qc.invalidateQueries({ queryKey });
    });
    return () => {
      live.onSignedOut = () => {};
      offAppearance();
      offModules();
    };
  }, [qc, queryKey]);

  const notFound = kiosk.error instanceof ApiError && kiosk.error.status === 404;
  return (
    <>
      <AppearanceBridge />
      {/* A 404 after the board went private wins over the board still cached. */}
      {kiosk.data && !notFound ? (
        <FormatPrefsContext.Provider value={kiosk.data.format}>
          <KioskBoard
            key={`${kiosk.data.board.id}:${kiosk.data.board.revision}`}
            kiosk={kiosk.data}
            queryKey={queryKey}
          />
        </FormatPrefsContext.Provider>
      ) : (
        <main className="kiosk-message" role={kiosk.error ? 'alert' : 'status'}>
          {notFound ? (
            <>
              <colony-icon name="lock" size={28}></colony-icon>
              <h1>{t('kiosk.notFoundTitle')}</h1>
              <p className="colony-muted">{t('kiosk.notFound')}</p>
            </>
          ) : kiosk.error ? (
            <p>{t('kiosk.offline')}</p>
          ) : (
            <p className="colony-muted">{t('kiosk.loading')}</p>
          )}
        </main>
      )}
    </>
  );
}

function KioskBoard({ kiosk, queryKey }: { kiosk: Kiosk; queryKey: unknown[] }) {
  const { board } = kiosk;
  const qc = useQueryClient();
  useThemeTokens();
  useBoardTab(board, '');
  const [state, dispatch] = useReducer(reduce, board, (b) =>
    initialState(docOf(b), b.options.columns ?? 12),
  );
  const widgets = useMemo(() => new Map(kiosk.widgets.map((w) => [w.key, w])), [kiosk.widgets]);
  // Sections can be opened and closed on the display itself, not saved.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const isCollapsed = (it: BoardItem) => collapsed[it.id] ?? it.collapsed;

  useEffect(() => {
    setBoardLayer({ theme: board.theme, customCss: board.customCss });
    return () => setBoardLayer(null);
  }, [board.theme, board.customCss]);

  // Saved: load the new revision. No longer public: the server says forbidden.
  const boardLive = useLive<{ revision?: number; deleted?: boolean }>(`board:${board.id}`);
  useEffect(() => {
    const rev = boardLive?.data?.revision;
    if ((rev && rev > board.revision) || boardLive?.data?.deleted || boardLive?.error) {
      void qc.invalidateQueries({ queryKey });
    }
  }, [boardLive, board.revision, qc, queryKey]);

  return (
    <main className="board colony-board kiosk" data-board={board.slug} data-kiosk="">
      <BoardBackground background={board.background} />
      {board.options.header !== false || board.options.clock ? (
        <div className="board-header">
          {board.options.header !== false ? (
            <h1 className="colony-board-title">{board.name}</h1>
          ) : (
            <h1 className="colony-visually-hidden">{board.name}</h1>
          )}
          {board.options.clock ? <BoardClock /> : null}
        </div>
      ) : (
        <h1 className="colony-visually-hidden">{board.name}</h1>
      )}
      <div className="board-area">
        <BoardGrid
          state={state}
          dispatch={dispatch}
          editing={false}
          readOnly
          signedOut
          widgets={widgets}
          isCollapsed={isCollapsed}
          toggleCollapsed={(it) => setCollapsed((c) => ({ ...c, [it.id]: !isCollapsed(it) }))}
          onCopy={() => {}}
          onSettings={() => {}}
          boardId={board.id}
        />
      </div>
    </main>
  );
}
