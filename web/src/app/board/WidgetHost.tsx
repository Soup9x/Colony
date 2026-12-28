import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { get, type BoardItem, type WidgetType } from '../api.js';
import { withDefaults } from '../components/SchemaForm.js';
import { useLive } from '../live.js';
import { slimScrollbars } from '../scrollbars.js';
import { useFormat } from '../useFormat.js';
import { WidgetMotion } from './motion.js';
import { playVideo, type VideoState } from './video.js';
import { loadFrontend, runAction, runUserAction } from './modules.js';

/** Re-render every `ms` (for "stale" checks). */
function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

type WidgetElement = HTMLElement & Record<string, unknown>;

/**
 * One widget: the module's custom element, with the shell setting its properties (`data`,
 * `status`, `updatedAt`, `stale`, `error`, `options`, `size`, `context`) and drawing the
 * loading / error / stale / unavailable states around it.
 */
export function WidgetHost({
  boardId,
  item,
  type,
  size,
  readOnly = false,
  signedOut = false,
}: {
  boardId: number;
  item: BoardItem;
  type: WidgetType;
  size: string;
  /** No `runAction` in the context (viewers, kiosks): widgets hide their action buttons. */
  readOnly?: boolean;
  /** A public board's visitor: no `load` in the context either. */
  signedOut?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const format = useFormat();
  const navigate = useNavigate();
  const host = useRef<HTMLDivElement>(null);
  const [el, setEl] = useState<WidgetElement | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const msg = useLive(type.data ? `widget:${boardId}:${item.id}` : null);
  const now = useNow(15_000);

  // Load the module's code, then create its element.
  useEffect(() => {
    let gone = false;
    setLoadError(null);
    loadFrontend(type.moduleId, type.script).then(
      () => {
        if (gone || !host.current) return;
        if (!customElements.get(type.element)) {
          setLoadError(t('board.widget.notDefined', { element: type.element }));
          return;
        }
        const created = document.createElement(type.element) as WidgetElement;
        created.classList.add('widget-element');
        slimScrollbars(created);
        host.current.replaceChildren(created);
        setEl(created);
      },
      (err: unknown) => !gone && setLoadError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      gone = true;
      host.current?.replaceChildren();
      setEl(null);
    };
  }, [type.moduleId, type.script, type.element, t]);

  const options = useMemo(
    () => (type.optionsSchema ? withDefaults(type.optionsSchema, item.options) : item.options),
    [type.optionsSchema, item.options],
  );
  const context = useMemo(
    () => ({
      format,
      t: (key: string, vars: Record<string, unknown> = {}) => i18n.t(key, vars),
      ...(readOnly ? {} : { runAction }),
      readOnly,
      navigate: (to: string) => void navigate(to),
      widgetId: item.id,
      boardId,
      ...(type.video
        ? {
            playVideo: (video: HTMLVideoElement, onState: (s: VideoState) => void) =>
              playVideo(boardId, item.id, video, onState),
          }
        : {}),
      ...(signedOut
        ? {}
        : {
            runUserAction,
            load: (params: Record<string, string>) =>
              get<{ data: unknown }>(
                `/widget-items/${boardId}/${encodeURIComponent(item.id)}/data?params=${encodeURIComponent(JSON.stringify(params))}`,
              ).then((r) => r.data),
          }),
    }),
    [format, i18n, navigate, item.id, boardId, readOnly, signedOut, type.video],
  );

  const status = type.data ? (msg?.status ?? 'loading') : 'ok';
  const updatedAt = msg?.updatedAt ?? null;
  const stale = Boolean(
    updatedAt && msg?.staleAfterSec && now - Date.parse(updatedAt) > msg.staleAfterSec * 1000,
  );

  useEffect(() => {
    if (!el) return;
    el.context = context;
    el.options = options;
    el.size = size;
  }, [el, context, options, size]);
  const motion = useMemo(() => (el ? new WidgetMotion(el) : null), [el]);
  const locale = format.prefs?.locale;
  useEffect(() => {
    if (!el) return;
    const data = type.data ? (msg?.data ?? null) : null;
    // From one good value to the next: not when it first loads or comes back after an error.
    const moves = status === 'ok' && el.status === 'ok' && data && el.data && data !== el.data;
    if (moves) motion?.before();
    el.status = status;
    el.updatedAt = updatedAt;
    el.stale = stale;
    el.error = msg?.error ?? null;
    el.data = data;
    if (!moves) return;
    // Widgets draw in a microtask; this frame comes after it and before the screen changes.
    const frame = requestAnimationFrame(() => motion?.after(locale));
    return () => cancelAnimationFrame(frame);
  }, [el, motion, locale, msg, status, updatedAt, stale, type.data]);

  const hasData = msg?.data !== undefined && msg?.data !== null;
  let overlay: React.ReactNode = null;
  if (loadError) {
    overlay = (
      <p className="widget-state is-error" role="alert">
        <colony-icon name="alert" size={14}></colony-icon> {t('board.widget.loadFailed')}
        <small>{loadError}</small>
      </p>
    );
  } else if (status === 'unavailable') {
    // not_found right after adding: the item isn't saved yet; the hub picks it up on save.
    overlay =
      msg?.error === 'not_found' ? (
        <p className="widget-state" role="status">
          {t('board.widget.loading')}
        </p>
      ) : (
        <p className="widget-state is-error" role="status">
          <colony-icon name="alert" size={14}></colony-icon> {t('board.item.unavailable')}
        </p>
      );
  } else if (!el || (status === 'loading' && !hasData)) {
    overlay = (
      <p className="widget-state" role="status">
        {t('board.widget.loading')}
      </p>
    );
  }

  return (
    <div className={`widget-host${stale ? ' is-stale' : ''}`} data-status={status}>
      <div ref={host} className="widget-slot" hidden={Boolean(loadError)} />
      {overlay}
      {status === 'error' && !overlay ? (
        <span className="widget-badge is-error" role="status" title={msg?.error ?? ''}>
          <colony-icon name="alert" size={12}></colony-icon> {t('board.widget.error')}
        </span>
      ) : stale && !overlay ? (
        <span
          className="widget-badge"
          role="status"
          title={updatedAt ? format.dateTime(updatedAt) : ''}
        >
          <colony-icon name="clock" size={12}></colony-icon>{' '}
          {t('board.widget.stale', { ago: updatedAt ? format.relative(updatedAt) : '' })}
        </span>
      ) : null}
    </div>
  );
}
