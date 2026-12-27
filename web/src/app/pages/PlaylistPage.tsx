import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { get, type BoardSummary, type Playlist } from '../api.js';
import { boardPath, boardQuery, boardRef } from '../board/boardQuery.js';
import { playlistsQuery } from '../board/playlist.js';
import { FullPageMessage } from '../components/FullPageMessage.js';
import { useFullScreen } from '../fullScreen.js';
import { setPlayer } from '../player.js';
import { ShowBoard } from './BoardPage.js';

/** After someone touched the board, it stays at least this long. */
export const QUIET_MS = 10_000;
/** The next board is loaded this long before its turn. */
const AHEAD_SEC = 10;
/** Changes to the playlist and the boards reach a screen that is playing. */
const REFRESH_MS = 60_000;
const INPUT = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;

/**
 * `/play/:id`: the boards of a playlist one after the other, in full screen. The address stays
 * the same while the boards change. Leaving full screen goes to the board that was showing.
 */
export function PlaylistPage() {
  const { t } = useTranslation();
  const { id } = useParams();
  const navigate = useNavigate();
  const { full, enter } = useFullScreen();
  const lists = useQuery({ ...playlistsQuery, refetchInterval: REFRESH_MS });
  const boards = useQuery({
    queryKey: ['boards'],
    queryFn: () => get<{ items: BoardSummary[] }>('/boards'),
    refetchInterval: REFRESH_MS,
  });
  const exit = useRef('/boards');
  const onShow = useCallback((b: BoardSummary) => void (exit.current = boardPath(b)), []);

  // Opened without `?full` (a bookmark, search): go there. Lost it again: that's leaving.
  const started = useRef(full);
  useEffect(() => {
    if (full) started.current = true;
    else if (started.current) void navigate(exit.current, { replace: true });
    else enter();
  }, [full, enter, navigate]);
  if (!full) return null;

  if (!lists.data || !boards.data) {
    return (
      <FullPageMessage
        loading={lists.isPending || boards.isPending}
        error={lists.error ?? boards.error}
      />
    );
  }
  const playlist = lists.data.items.find((p) => String(p.id) === id);
  const byId = new Map(boards.data.items.map((b) => [b.id, b]));
  const turns = (playlist?.items ?? []).flatMap((i) => {
    const board = byId.get(i.boardId);
    return board ? [{ board, seconds: i.seconds }] : [];
  });
  if (!playlist || !turns.length) {
    return (
      <main className="page">
        <h1>{t('playlist.goneTitle')}</h1>
        <p className="colony-muted">{t('playlist.gone')}</p>
      </main>
    );
  }
  return <Playing key={playlist.id} playlist={playlist} turns={turns} onShow={onShow} />;
}

interface Turn {
  board: BoardSummary;
  seconds: number;
}

/** Where a playlist was, for a reload (a module update does one). Gone when it's left. */
const placeKey = (id: number) => `colony-playlist-${id}`;
function storedPlace(id: number): number {
  try {
    return Number(sessionStorage.getItem(placeKey(id))) || 0;
  } catch {
    return 0;
  }
}
function storePlace(id: number, at: number | null) {
  try {
    if (at === null) sessionStorage.removeItem(placeKey(id));
    else sessionStorage.setItem(placeKey(id), String(at));
  } catch {
    // No storage: a reload starts from the first board.
  }
}

function Playing({
  playlist,
  turns,
  onShow,
}: {
  playlist: Playlist;
  turns: Turn[];
  onShow: (b: BoardSummary) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const count = turns.length;
  // `turn` counts every change, so the same board twice in a row gets its time twice.
  const [place, setPlace] = useState(() => ({ at: storedPlace(playlist.id), turn: 0 }));
  const [paused, setPaused] = useState(false);
  // The playlist may have become shorter meanwhile.
  const at = place.at < count ? place.at : 0;
  const { board, seconds } = turns[at]!;
  const following = turns[(at + 1) % count]!.board;

  const go = useCallback(
    (by: 1 | -1) =>
      setPlace((p) => ({
        at: ((p.at < count ? p.at : 0) + by + count) % count,
        turn: p.turn + 1,
      })),
    [count],
  );
  const next = useCallback(() => go(1), [go]);
  const previous = useCallback(() => go(-1), [go]);
  const pause = useCallback(() => setPaused(true), []);
  const resume = useCallback(() => setPaused(false), []);

  const left = useCountdown(seconds, place.turn, paused, next);
  const soon = left <= AHEAD_SEC;
  const nextRef = boardRef(following);
  useEffect(() => {
    if (soon) void qc.prefetchQuery(boardQuery(nextRef));
  }, [soon, nextRef, qc]);

  useEffect(() => onShow(board), [onShow, board]);
  useEffect(() => {
    // In braces: newer browsers return a promise, which React would take for a cleanup.
    window.scrollTo(0, 0);
  }, [place.turn]);
  useEffect(() => storePlace(playlist.id, at), [playlist.id, at]);
  useEffect(() => () => storePlace(playlist.id, null), [playlist.id]);

  useEffect(
    () =>
      setPlayer({
        playlistId: playlist.id,
        name: playlist.name,
        boardId: board.id,
        position: at,
        count,
        paused,
        pause,
        resume,
        next,
        previous,
      }),
    [playlist.id, playlist.name, board.id, at, count, paused, pause, resume, next, previous],
  );
  useEffect(() => () => setPlayer(null), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Only keys nothing on the board is waiting for.
      if (e.target !== document.body || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector('colony-modal[open]')) return;
      if (e.key === 'ArrowRight') next();
      else if (e.key === 'ArrowLeft') previous();
      else if (e.key === ' ') setPaused((p) => !p);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [next, previous]);

  const toggle = t(paused ? 'playlist.resume' : 'playlist.pause');
  return (
    <>
      <div
        className="playlist-bar"
        role="group"
        aria-label={t('playlist.controls')}
        // After a mouse click the bar may go away again, and the keys work: focus would stop both.
        onClick={(e) => {
          if (e.detail > 0) (document.activeElement as HTMLElement | null)?.blur();
        }}
      >
        <colony-button
          variant="ghost"
          size="sm"
          label={t('playlist.previous')}
          title={t('playlist.previous')}
          onClick={previous}
        >
          <colony-icon name="chevron-left" size={16}></colony-icon>
        </colony-button>
        <colony-button
          variant="ghost"
          size="sm"
          label={toggle}
          title={toggle}
          onClick={paused ? resume : pause}
        >
          <colony-icon name={paused ? 'play' : 'pause'} size={16}></colony-icon>
        </colony-button>
        <colony-button
          variant="ghost"
          size="sm"
          label={t('playlist.next')}
          title={t('playlist.next')}
          onClick={next}
        >
          <colony-icon name="chevron-right" size={16}></colony-icon>
        </colony-button>
        <span className="playlist-bar-name">
          <strong>{board.name}</strong>{' '}
          <span className="colony-muted">
            {t('playlist.place', { name: playlist.name, n: at + 1, count })}
            {' · '}
            {paused ? t('playlist.paused') : t('playlist.left', { count: Math.max(1, left) })}
          </span>
        </span>
      </div>
      <ShowBoard boardRef={boardRef(board)} />
    </>
  );
}

/** Someone is using the board: a window is open, or a widget's video fills the screen. */
const inUse = () =>
  document.querySelector('colony-modal[open]') !== null ||
  // Not there at all on an iPhone, so no comparison with null.
  (document.fullscreenElement ?? document.documentElement) !== document.documentElement;

/**
 * Seconds left of this turn; calls `onDone` when they're over and nobody is using the board.
 * A tab nobody sees stands still.
 */
function useCountdown(seconds: number, turn: number, paused: boolean, onDone: () => void): number {
  const [left, setLeft] = useState(seconds);
  const leftMs = useRef(0);
  const touchedAt = useRef(-Infinity);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  }, [onDone]);

  useEffect(() => {
    const touched = () => void (touchedAt.current = performance.now());
    for (const type of INPUT) window.addEventListener(type, touched, { passive: true });
    return () => {
      for (const type of INPUT) window.removeEventListener(type, touched);
    };
  }, []);

  useEffect(() => {
    leftMs.current = seconds * 1000;
    setLeft(seconds);
  }, [seconds, turn]);

  useEffect(() => {
    if (paused) return;
    let last = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      if (!document.hidden) leftMs.current -= now - last;
      last = now;
      if (leftMs.current > 0) setLeft(Math.ceil(leftMs.current / 1000));
      else if (!document.hidden && !inUse() && now - touchedAt.current >= QUIET_MS) {
        clearInterval(timer); // once: the new turn starts its own
        done.current();
      } else setLeft(0);
    }, 250);
    return () => clearInterval(timer);
  }, [paused, seconds, turn]);
  return left;
}
