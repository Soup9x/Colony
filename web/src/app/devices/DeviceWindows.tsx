import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import GridLayout, { useContainerWidth, type Layout } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import { put } from '../api.js';
import { ErrorNote } from '../components/ErrorNote.js';
import type { Device } from './data.js';
import {
  COLS,
  isHidden,
  MIN_W,
  nudge,
  place,
  ROW,
  widen,
  withPositions,
  type DeviceLayout,
  type Direction,
  type GridItem,
  type WindowInfo,
} from './layout.js';

export interface DeviceWindow extends WindowInfo {
  title: string;
  content: ReactNode;
}

/** Space between windows, in px (a multiple of ROW keeps edges aligned). */
const GAP = 16;
/** Narrower than this, windows are stacked in order at full width. */
const STACK_BELOW = 760;
/** A drag of the corner that changes the height by less than this only meant the width. */
const HEIGHT_SLACK = 3;
const MIN_H = 10;

const ARROWS: Record<string, Direction | undefined> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};

/**
 * The windows on a device's page: the agent, what it reads, module sections, the timeline.
 * An admin can move, resize and hide them (`editing`); the layout is the device's own and
 * everyone sees it.
 */
export function DeviceWindows({
  device,
  windows,
  editing,
  onDone,
}: {
  device: Device;
  windows: DeviceWindow[];
  editing: boolean;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { width, containerRef, mounted } = useContainerWidth({ measureBeforeMount: true });
  const [draft, setDraft] = useState<DeviceLayout | null>(null);
  // The height of each window's content in rows, measured as it changes.
  const [rows, setRows] = useState<Record<string, number>>({});
  /** What the grid shows now, after it moved everything up. */
  const shown = useRef<readonly GridItem[]>([]);

  const save = useMutation({
    mutationFn: (layout: DeviceLayout | null) => put(`/devices/${device.id}/layout`, { layout }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['devices'], exact: true });
      onDone();
    },
  });
  const { reset } = save;
  useEffect(() => {
    if (editing) return;
    setDraft(null);
    reset();
  }, [editing, reset]);

  const layout = draft ?? device.layout ?? {};
  const byKey = new Map(windows.map((w) => [w.key, w]));
  const placed = place(windows, layout);
  const hidden = windows.filter((w) => isHidden(w, layout));

  const onHeight = useCallback((key: string, px: number) => {
    const h = Math.ceil((px + GAP) / ROW);
    setRows((r) => (r[key] === h ? r : { ...r, [key]: h }));
  }, []);

  const grid: Layout = placed.map((p) => ({
    i: p.key,
    x: p.x,
    y: p.y,
    w: p.w,
    h: p.h ?? rows[p.key] ?? MIN_H,
    minW: MIN_W,
    minH: p.h === undefined ? 1 : MIN_H,
  }));

  const keep = (items: readonly GridItem[]) => setDraft(withPositions(layout, items));
  const change = (key: string, patch: { h?: number | undefined; hidden?: boolean }) => {
    const next = withPositions(layout, shown.current);
    const p = { ...(next[key] ?? { x: 0, y: 0, w: COLS / 2 }), ...patch };
    if (p.h === undefined) delete p.h;
    setDraft({ ...next, [key]: p as DeviceLayout[string] });
  };
  /** Shown again: below the others, half the width, or all of it if that suits it. */
  const showAgain = (w: DeviceWindow) => {
    const next = withPositions(layout, shown.current);
    const bottom = Math.max(0, ...shown.current.map((i) => i.y + i.h));
    setDraft({
      ...next,
      [w.key]: { x: 0, y: bottom, w: w.wide ? COLS : COLS / 2, hidden: false },
    });
  };
  const onKey = (key: string) => (e: KeyboardEvent) => {
    const dir = ARROWS[e.key];
    if (!dir) return;
    e.preventDefault();
    if (!e.shiftKey) keep(nudge(shown.current, key, dir));
    else if (dir === 'left' || dir === 'right')
      keep(widen(shown.current, key, dir === 'right' ? 1 : -1));
  };

  const stacked = mounted && width < STACK_BELOW;
  const arranging = editing && !stacked;
  const body = (key: string) => {
    const w = byKey.get(key)!;
    const fixed = layout[key]?.h !== undefined && !stacked;
    return (
      <Measured name={key} fixed={fixed} onHeight={onHeight}>
        <colony-card heading={w.title} className={fixed ? 'fixed' : undefined}>
          {/* Nothing inside reacts while windows are being moved. */}
          <div inert={arranging}>{w.content}</div>
        </colony-card>
        {arranging ? (
          <div className="window-bar">
            <button
              type="button"
              className="icon-button"
              aria-label={t('devices.layout.move', { name: w.title })}
              title={t('devices.layout.moveHint')}
              onKeyDown={onKey(key)}
            >
              <colony-icon name="grip" size={16}></colony-icon>
            </button>
            {fixed ? (
              <button
                type="button"
                className="icon-button no-drag"
                aria-label={t('devices.layout.fit', { name: w.title })}
                title={t('devices.layout.fitHint')}
                onClick={() => change(key, { h: undefined })}
              >
                <colony-icon name="refresh" size={14}></colony-icon>
              </button>
            ) : null}
            <button
              type="button"
              className="icon-button no-drag"
              aria-label={t('devices.layout.hide', { name: w.title })}
              title={t('devices.layout.hideHint')}
              onClick={() => change(key, { hidden: true })}
            >
              <colony-icon name="x" size={14}></colony-icon>
            </button>
          </div>
        ) : null}
      </Measured>
    );
  };

  return (
    <div className="device-windows-wrap">
      {editing ? (
        <div className="window-tools" role="region" aria-label={t('devices.layout.edit')}>
          <p className="colony-muted">
            {t(stacked ? 'devices.layout.tooNarrow' : 'devices.layout.help')}
          </p>
          {hidden.length ? (
            <div className="colony-row">
              <span className="field-caption">{t('devices.layout.hidden')}</span>
              {hidden.map((w) => (
                <colony-button
                  key={w.key}
                  size="sm"
                  label={t('devices.layout.show', { name: w.title })}
                  onClick={() => showAgain(w)}
                >
                  <colony-icon name="plus" size={14}></colony-icon>
                  {w.title}
                </colony-button>
              ))}
            </div>
          ) : null}
          <ErrorNote error={save.error} />
          <div className="colony-row">
            <colony-button
              size="sm"
              variant="primary"
              loading={save.isPending || undefined}
              onClick={() => (draft ? save.mutate(draft) : onDone())}
            >
              {t('common.save')}
            </colony-button>
            <colony-button size="sm" variant="ghost" onClick={onDone}>
              {t('common.cancel')}
            </colony-button>
            {device.layout ? (
              <colony-button size="sm" variant="ghost" onClick={() => save.mutate(null)}>
                {t('devices.layout.reset')}
              </colony-button>
            ) : null}
          </div>
        </div>
      ) : null}
      <div ref={containerRef} className={`device-windows${arranging ? ' arranging' : ''}`}>
        {!mounted ? null : stacked ? (
          <div className="device-stack">
            {[...placed]
              .sort((a, b) => a.y - b.y || a.x - b.x)
              .map((p) => (
                <div key={p.key} data-window={p.key}>
                  {body(p.key)}
                </div>
              ))}
          </div>
        ) : (
          <GridLayout
            // The gap is inside each window's cell below it, and between columns here.
            width={width}
            layout={grid}
            gridConfig={{ cols: COLS, rowHeight: ROW, margin: [GAP, 0], containerPadding: [0, 0] }}
            dragConfig={{ enabled: arranging, handle: '.window-bar', cancel: '.no-drag' }}
            resizeConfig={{ enabled: arranging, handles: ['e', 's', 'se'] }}
            onLayoutChange={(l) => void (shown.current = l)}
            onDragStop={(l) => {
              shown.current = l;
              keep(l);
            }}
            onResizeStop={(l, before, after) => {
              shown.current = l;
              const next = withPositions(layout, l);
              if (before && after && Math.abs(after.h - before.h) >= HEIGHT_SLACK)
                next[after.i] = { ...next[after.i]!, h: Math.max(MIN_H, after.h) };
              setDraft(next);
            }}
          >
            {placed.map((p) => (
              <div key={p.key} data-window={p.key}>
                {body(p.key)}
              </div>
            ))}
          </GridLayout>
        )}
      </div>
    </div>
  );
}

/** Reports the height of its content, unless the window has a height of its own. */
function Measured({
  name,
  fixed,
  onHeight,
  children,
}: {
  name: string;
  fixed: boolean;
  onHeight: (key: string, px: number) => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || fixed) return;
    const report = () => onHeight(name, el.offsetHeight);
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [name, fixed, onHeight]);
  return (
    <div
      ref={ref}
      className="device-window"
      style={fixed ? { height: `calc(100% - ${GAP}px)` } : undefined}
    >
      {children}
    </div>
  );
}
