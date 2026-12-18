import { useEffect, useState } from 'react';
import type { BoardDoc } from '../api.js';
import { iconSrc } from '../icons/icons.js';
import { useFormat } from '../useFormat.js';

/**
 * While a board is shown, the browser tab carries its options: title (default: the board
 * name) and favicon (an icon reference). Both are put back when it goes.
 */
export function useBoardTab(board: Pick<BoardDoc, 'name' | 'options'>, suffix = ' · Colony') {
  const title = board.options.title || board.name;
  useEffect(() => {
    const before = document.title;
    document.title = `${title}${suffix}`;
    return () => void (document.title = before);
  }, [title, suffix]);

  const favicon = iconSrc(board.options.favicon);
  useEffect(() => {
    if (!favicon) return;
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) return;
    const before = { href: link.href, type: link.type };
    link.href = favicon;
    link.removeAttribute('type');
    return () => {
      link.href = before.href;
      if (before.type) link.type = before.type;
    };
  }, [favicon]);
}

/** The board option "clock": time and date in the global format, updated each second. */
export function BoardClock() {
  const format = useFormat();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="board-clock" aria-live="off">
      <time className="board-clock-time" dateTime={new Date(now).toISOString()}>
        {format.time(now)}
      </time>
      <span className="board-clock-date">{format.date(now)}</span>
    </div>
  );
}
