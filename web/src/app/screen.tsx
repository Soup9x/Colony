import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { get, type BoardSummary, type Screen } from './api.js';
import { boardPath } from './board/boardQuery.js';
import { playlistsQuery } from './board/playlist.js';
import { browserName } from './browserName.js';
import { useFullScreen } from './fullScreen.js';
import { live } from './live.js';
import { getPlayer, usePlayer } from './player.js';

/**
 * This tab as a screen (ARCHITECTURE §5.8b): while a board is in full screen, the tab tells
 * Colony what it shows, and does what the remote on a phone (`/remote`) asks.
 */
export type ScreenCommand =
  | { type: 'show'; boardId: number }
  | { type: 'play'; playlistId: number }
  | { type: 'pause' | 'resume' | 'next' | 'previous' }
  | { type: 'rename'; name: string };
/** `new-id`: another tab has this one's id, because one is a copy of the other. */
type Told = ScreenCommand | { type: 'new-id' };

const ID_KEY = 'colony-screen-id';
const NAMES_KEY = 'colony-screen-names';

const newId = () => {
  // Not crypto.randomUUID: that needs https.
  const id = [...crypto.getRandomValues(new Uint8Array(12))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  try {
    sessionStorage.setItem(ID_KEY, id);
  } catch {
    /* private mode: a new id after a reload */
  }
  return id;
};
const storedId = () => {
  try {
    return sessionStorage.getItem(ID_KEY);
  } catch {
    return null;
  }
};

/**
 * Names are remembered per monitor size in this browser: a window closed and opened again on
 * the same monitor keeps its name, and one on another monitor doesn't take it.
 */
const monitor = () => `${window.screen.width}x${window.screen.height}`;
const names = (): Record<string, string> => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(NAMES_KEY) ?? '{}');
    return v && typeof v === 'object' ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
};
const rename = (name: string) => {
  try {
    localStorage.setItem(NAMES_KEY, JSON.stringify({ ...names(), [monitor()]: name }));
  } catch {
    /* private mode: no names */
  }
};

/** The board on this tab, as the board page says. */
let shown: number | null = null;
const listeners = new Set<() => void>();
export function useShownBoard(id: number) {
  useEffect(() => {
    shown = id;
    for (const l of listeners) l();
  }, [id]);
}

/** In the shell: makes the tab a screen while it's in full screen. */
export function ScreenBridge() {
  const { full } = useFullScreen();
  return full ? <ThisScreen /> : null;
}

function ThisScreen() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const player = usePlayer();
  const [boardId, setBoardId] = useState(shown);
  const id = useRef(storedId() ?? newId());

  useEffect(() => {
    const onBoard = () => setBoardId(shown);
    onBoard();
    listeners.add(onBoard);
    return () => void listeners.delete(onBoard);
  }, []);

  const report = useCallback(() => {
    const { browser, system } = browserName(navigator.userAgent);
    const p = getPlayer();
    live.setScreen({
      id: id.current,
      name: names()[monitor()] ?? '',
      browser: browser ?? null,
      system: system ?? null,
      width: window.screen.width,
      height: window.screen.height,
      boardId: p ? p.boardId : shown,
      playlist: p && {
        id: p.playlistId,
        name: p.name,
        position: p.position,
        count: p.count,
        paused: p.paused,
      },
    } satisfies Omit<Screen, 'username'>);
  }, []);

  useEffect(report, [report, player, boardId]);
  useEffect(() => {
    window.addEventListener('resize', report); // moved to another monitor
    return () => {
      window.removeEventListener('resize', report);
      live.setScreen(null);
    };
  }, [report]);

  useEffect(
    () =>
      live.on('screen', (m) => {
        const told = m.data as Told;
        const go = (to: string) => {
          void navigate(`${to}?full=1`, { replace: true });
          window.scrollTo(0, 0);
        };
        switch (told.type) {
          case 'show':
            // Asked for again: it may be newer than the list this tab has.
            void qc
              .fetchQuery({
                queryKey: ['boards'],
                queryFn: () => get<{ items: BoardSummary[] }>('/boards'),
              })
              .then(({ items }) => {
                const board = items.find((b) => b.id === told.boardId);
                if (board) go(boardPath(board));
              })
              .catch(() => {}); // the remote says that nothing happened
            break;
          case 'play':
            if (getPlayer()?.playlistId === told.playlistId) getPlayer()?.resume();
            // Fetched first: one made a moment ago isn't in the list this tab has.
            else
              void qc
                .fetchQuery(playlistsQuery)
                .then(({ items }) => {
                  if (items.some((p) => p.id === told.playlistId)) go(`/play/${told.playlistId}`);
                })
                .catch(() => {});
            break;
          case 'rename':
            rename(told.name);
            report();
            break;
          case 'new-id':
            id.current = newId();
            report();
            break;
          default:
            getPlayer()?.[told.type]();
        }
      }),
    [navigate, qc, report],
  );
  return null;
}
