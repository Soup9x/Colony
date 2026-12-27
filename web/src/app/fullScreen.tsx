import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

/**
 * Full screen: only the board. Two things together:
 *   - `?full` in the address hides Colony's own bars. It outlasts a reload (after a module
 *     update, say) and can be bookmarked.
 *   - the browser's full screen hides the browser's bars. Browsers allow that only right after
 *     a click or key press, so after a reload the bar offers it again.
 * Leaving either one leaves both.
 */
const PARAM = 'full';
/** How long the bar and the mouse pointer stay after the last movement. */
export const BAR_MS = 3000;

const root = () => document.documentElement;
/** Safari on iPhone has no full screen for pages: only Colony's bars go there. */
const canFill = () => typeof root().requestFullscreen === 'function';
/** Has to be called right in a click or key press. */
export const fillScreen = () => {
  if (canFill())
    root()
      .requestFullscreen()
      .catch(() => {}); // refused: Colony's bars still go
};
/** Also true for F11, which `document.fullscreenElement` doesn't know about. */
const isFilled = () =>
  document.fullscreenElement !== null ||
  (window.matchMedia?.('(display-mode: fullscreen)').matches ?? false);

export function useFullScreen() {
  const [params, setParams] = useSearchParams();
  const full = params.has(PARAM);
  const setFull = useCallback(
    (on: boolean) =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          if (on) next.set(PARAM, '1');
          else next.delete(PARAM);
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const enter = useCallback(() => {
    fillScreen();
    setFull(true);
  }, [setFull]);
  const leave = useCallback(() => setFull(false), [setFull]);
  return { full, enter, leave };
}

/** In the shell: keeps the two halves together, and shows the way out while the mouse moves. */
export function FullScreenBar() {
  const { full, leave } = useFullScreen();

  // Navigated away (search, a link) or left: the browser's bars come back too. A video that a
  // widget put in full screen isn't ours to close.
  useEffect(() => {
    if (!full && document.fullscreenElement === root()) void document.exitFullscreen();
  }, [full]);

  return full ? <Bar leave={leave} /> : null;
}

function Bar({ leave }: { leave: () => void }) {
  const { t } = useTranslation();
  const [awake, setAwake] = useState(true);
  const [filled, setFilled] = useState(isFilled);
  const ours = useRef(document.fullscreenElement === root());

  useEffect(() => {
    // Esc in the browser's full screen never reaches the page as a key: this event does.
    const onChange = () => {
      const now = document.fullscreenElement;
      if (now === null && ours.current) leave();
      ours.current = now === root() || (now !== null && ours.current);
      setFilled(isFilled());
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // Esc closes a dialog first, and a widget's full screen video.
      if (document.querySelector('colony-modal[open]') || document.fullscreenElement) return;
      leave();
    };
    const onResize = () => setFilled(isFilled()); // F11
    // The browser may have finished between the first render and now.
    ours.current = document.fullscreenElement === root();
    setFilled(isFilled());
    document.addEventListener('fullscreenchange', onChange);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    };
  }, [leave]);

  useEffect(() => {
    let timer = setTimeout(() => setAwake(false), BAR_MS);
    const wake = () => {
      setAwake(true);
      clearTimeout(timer);
      timer = setTimeout(() => setAwake(false), BAR_MS);
    };
    window.addEventListener('pointermove', wake, { passive: true });
    window.addEventListener('pointerdown', wake, { passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
    };
  }, []);

  useEffect(() => {
    root().toggleAttribute('data-pointer-idle', !awake);
    return () => root().removeAttribute('data-pointer-idle');
  }, [awake]);

  return (
    <div className={`full-screen-bar${awake ? ' is-awake' : ''}`}>
      {!filled && canFill() ? (
        <colony-button size="sm" variant="primary" onClick={fillScreen}>
          <colony-icon name="expand" size={14}></colony-icon>
          {t('fullScreen.fill')}
        </colony-button>
      ) : null}
      <colony-button size="sm" variant="ghost" title={t('fullScreen.leaveHint')} onClick={leave}>
        <colony-icon name="x" size={14}></colony-icon>
        {t('fullScreen.leave')}
      </colony-button>
    </div>
  );
}
