import { useEffect, useMemo, useState, type Dispatch } from 'react';
import { useTranslation } from 'react-i18next';
import GridLayout, {
  GridTransferProvider,
  useContainerWidth,
  type GridTransferEvent,
  type Layout,
} from 'react-grid-layout';
import { boardColumns, BREAKPOINT_WIDTHS, type Breakpoint, type Pos } from '@colony/sdk/board';
import type { BoardItem, WidgetType } from '../api.js';
import { canMove, effective, type Command, type EditorState, type GridPos } from './editor.js';
import { contrastOn, DEFAULT_GAP, useThemeTokens } from '../theme.js';
import { ICON_SIZES } from '../icons/icons.js';
import { IconImg } from '../icons/IconPicker.js';
import { WidgetHost } from './WidgetHost.js';

export const ROW_HEIGHT = 80;

export const breakpointFor = (width: number): Breakpoint =>
  width >= BREAKPOINT_WIDTHS.lg ? 'lg' : width >= BREAKPOINT_WIDTHS.md ? 'md' : 'sm';

/** How long the width must settle before the board switches layouts while resizing. */
export const BREAKPOINT_DEBOUNCE_MS = 150;
/** A tablet or phone layout edited in a wider window is shown at most this wide. */
const PREVIEW_WIDTH: Record<Breakpoint, number> = {
  lg: Infinity,
  md: BREAKPOINT_WIDTHS.lg - 1,
  sm: BREAKPOINT_WIDTHS.md - 1,
};

/**
 * The breakpoint for the board's width: right away for the first measurement, then only once
 * a resize has settled. Choosing a layout never changes or saves one.
 */
function useBreakpoint(width: number, mounted: boolean): Breakpoint {
  const measured = breakpointFor(width);
  const [settled, setSettled] = useState<Breakpoint | null>(null);
  useEffect(() => {
    if (!mounted || measured === settled) return;
    if (settled === null) return setSettled(measured);
    const t = setTimeout(() => setSettled(measured), BREAKPOINT_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [measured, mounted, settled]);
  return settled ?? measured;
}

interface Ctx {
  boardId: number;
  state: EditorState;
  dispatch: Dispatch<Command>;
  editing: boolean;
  bp: Breakpoint;
  eff: Map<string, Record<Breakpoint, Pos>>;
  /** Space between items, from the theme. */
  gap: number;
  widgets: Map<string, WidgetType>;
  isCollapsed: (it: BoardItem) => boolean;
  toggleCollapsed: (it: BoardItem) => void;
  onCopy: (it: BoardItem) => void;
  onSettings: (it: BoardItem) => void;
  /** Choosing widgets to group: what's chosen so far. Nothing moves meanwhile. */
  selection?: { ids: ReadonlySet<string>; toggle: (id: string) => void } | null;
  /** A section just made: its title is ready to be typed over. */
  naming?: string | null;
  /** Viewers and kiosks: widgets get no way to run actions. */
  readOnly?: boolean;
  /** Kiosks: nobody is signed in. */
  signedOut?: boolean;
}

/** What to call an item: its own title, an app's name, or what kind of widget it is. */
function nameOf(ctx: Pick<Ctx, 'widgets'>, item: BoardItem): string {
  const own = item.title || item.options.name;
  if (typeof own === 'string' && own) return own;
  return (item.widget && ctx.widgets.get(item.widget)?.name) || item.widget || '';
}

const gridId = (container: string | null) => container ?? 'root';
const handleClass = (container: string | null) => `drag-${gridId(container)}`;

/** The whole board: the top-level grid and, inside sections, their own grids. */
export function BoardGrid(
  props: Omit<Ctx, 'bp' | 'eff' | 'gap'> & {
    /** Show (and edit) this breakpoint's layout whatever the width: the editor locks it. */
    bp?: Breakpoint;
    /** The breakpoint the board's width calls for. */
    onBreakpoint?: (bp: Breakpoint) => void;
  },
) {
  // Measure first: the default (1280 px until measured) would briefly pick the wrong layout.
  const { width, containerRef, mounted } = useContainerWidth({ measureBeforeMount: true });
  const auto = useBreakpoint(width, mounted);
  const bp = props.bp ?? auto;
  const { onBreakpoint } = props;
  useEffect(() => {
    if (mounted) onBreakpoint?.(auto);
  }, [auto, mounted, onBreakpoint]);
  const gridWidth = Math.min(width, PREVIEW_WIDTH[bp]);
  const eff = useMemo(() => effective(props.state), [props.state]);
  const cols = boardColumns(props.state.columns);
  const gap = useThemeTokens().gap ?? DEFAULT_GAP;
  const ctx: Ctx = { ...props, bp, eff, gap };

  const onTransfer = (ev: GridTransferEvent) => {
    if (!props.editing) return;
    const to = ev.toGridId === 'root' ? null : ev.toGridId;
    props.dispatch({
      type: 'transfer',
      id: ev.item.i,
      to,
      bp,
      source: realHeights(ctx, ev.sourceLayout),
      target: realHeights(ctx, ev.targetLayout),
    });
  };

  return (
    <div
      ref={containerRef}
      className="board-grid colony-board-grid"
      data-breakpoint={bp}
      style={{ ['--board-cols' as string]: cols[bp] }}
    >
      {mounted ? (
        <div
          className="board-grid-frame"
          style={{ maxWidth: gridWidth < width ? gridWidth : undefined }}
        >
          <GridTransferProvider onTransfer={onTransfer}>
            <Container ctx={ctx} container={null} width={gridWidth} cols={cols[bp]} />
          </GridTransferProvider>
        </div>
      ) : null}
    </div>
  );
}

/** Collapsed sections show as one row; report their real height back to the editor. */
function realHeights(ctx: Ctx, layout: Layout): GridPos[] {
  return layout.map((l) => {
    const it = ctx.state.doc.items.find((x) => x.id === l.i);
    const h =
      it && it.kind === 'section' && ctx.isCollapsed(it) ? ctx.eff.get(it.id)![ctx.bp].h : l.h;
    return { i: l.i, x: l.x, y: l.y, w: l.w, h };
  });
}

function Container({
  ctx,
  container,
  width,
  cols,
}: {
  ctx: Ctx;
  container: string | null;
  width: number;
  cols: number;
}) {
  const children = ctx.state.doc.items.filter((it) => it.parentId === container);
  const layout: Layout = children.map((it) => {
    const p = ctx.eff.get(it.id)![ctx.bp];
    const collapsed = it.kind === 'section' && ctx.isCollapsed(it);
    return {
      i: it.id,
      x: p.x,
      y: p.y,
      w: Math.min(p.w, cols),
      h: collapsed ? 1 : p.h,
      minW: 1,
      minH: 1,
      isResizable: !collapsed,
    };
  });
  const canArrange = ctx.editing && !ctx.selection;
  // Only a drag or resize by the user in edit mode changes a layout, and only the one being
  // edited; nothing a resize of the window makes the grid do is ever recorded.
  const record = (l: Layout, moved: boolean) => {
    if (!ctx.editing) return;
    ctx.dispatch({ type: 'layout', container, bp: ctx.bp, positions: realHeights(ctx, l), moved });
  };

  return (
    <GridLayout
      width={width}
      layout={layout}
      className={container ? 'section-grid' : 'top-grid'}
      gridConfig={{
        cols,
        rowHeight: ROW_HEIGHT,
        margin: [ctx.gap, ctx.gap],
        containerPadding: [0, 0],
      }}
      dragConfig={{
        enabled: canArrange,
        handle: `.${handleClass(container)}`,
        cancel: '.no-drag',
      }}
      resizeConfig={{ enabled: canArrange, handles: ['se'] }}
      transferConfig={{
        gridId: gridId(container),
        canAccept: (item) => canMove(ctx.state.doc.items, item.i, container),
      }}
      onDragStop={(l) => record(l, true)}
      onResizeStop={(l) => record(l, false)}
    >
      {children.map((it) => (
        <div key={it.id} className="board-cell" data-item={it.id}>
          {it.kind === 'section' ? (
            <Section ctx={ctx} item={it} container={container} />
          ) : (
            <WidgetCard ctx={ctx} item={it} container={container} />
          )}
          {ctx.selection && container === null && it.kind === 'widget' ? (
            <button
              type="button"
              className="board-pick"
              aria-pressed={ctx.selection.ids.has(it.id)}
              aria-label={nameOf(ctx, it)}
              onClick={() => ctx.selection?.toggle(it.id)}
            >
              <span className="board-pick-mark" aria-hidden="true">
                {ctx.selection.ids.has(it.id) ? (
                  <colony-icon name="check" size={16}></colony-icon>
                ) : null}
              </span>
            </button>
          ) : null}
        </div>
      ))}
    </GridLayout>
  );
}

function ItemTools({
  ctx,
  item,
  container,
}: {
  ctx: Ctx;
  item: BoardItem;
  container: string | null;
}) {
  const { t } = useTranslation();
  if (!ctx.editing || ctx.selection) return null;
  const section = item.kind === 'section';
  const removeLabel = t(section ? 'board.section.remove' : 'board.item.remove');
  return (
    <>
      <span
        className={`item-handle ${handleClass(container)}`}
        role="button"
        aria-label={t('board.item.move')}
        title={t('board.item.move')}
      >
        <colony-icon name="grip" size={16}></colony-icon>
      </span>
      <span className="item-tools no-drag">
        <button
          type="button"
          className="icon-button"
          aria-label={t('board.item.settings')}
          title={t('board.item.settings')}
          onClick={() => ctx.onSettings(item)}
        >
          <colony-icon name="settings" size={14}></colony-icon>
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={t('board.item.duplicate')}
          title={t('board.item.duplicate')}
          onClick={() => ctx.dispatch({ type: 'duplicate', id: item.id })}
        >
          <colony-icon name="copy" size={14}></colony-icon>
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={t('board.item.copyTo')}
          title={t('board.item.copyTo')}
          onClick={() => ctx.onCopy(item)}
        >
          <colony-icon name="external" size={14}></colony-icon>
        </button>
        {section ? (
          <button
            type="button"
            className="icon-button"
            aria-label={t('board.section.ungroup')}
            title={t('board.section.ungroup')}
            onClick={() => ctx.dispatch({ type: 'ungroup', id: item.id })}
          >
            <colony-icon name="layers" size={14}></colony-icon>
          </button>
        ) : null}
        <button
          type="button"
          className="icon-button danger"
          aria-label={removeLabel}
          title={removeLabel}
          onClick={() => ctx.dispatch({ type: 'remove', id: item.id })}
        >
          <colony-icon name="trash" size={14}></colony-icon>
        </button>
      </span>
    </>
  );
}

function WidgetCard({
  ctx,
  item,
  container,
}: {
  ctx: Ctx;
  item: BoardItem;
  container: string | null;
}) {
  const { t } = useTranslation();
  const type = item.widget ? ctx.widgets.get(item.widget) : undefined;
  const title = item.title || type?.name || item.widget || '';
  const look = { ...type?.appearance, ...item.appearance };
  const card = look.card ?? 'solid';
  const accent = item.appearance.accent;
  return (
    <article
      className={`board-item colony-item colony-item--widget card-${card}${look.border === false ? ' no-border' : ''}${look.showTitle === false && !look.icon ? ' no-head' : ''}`}
      data-badge={item.appearance.badge ?? 'pill'}
      // An item accent re-themes the widget inside too (tokens inherit into shadow DOM).
      style={
        accent
          ? {
              ['--colony-color-accent' as string]: accent,
              ['--colony-color-accent-contrast' as string]: contrastOn(accent),
            }
          : undefined
      }
      aria-label={title}
    >
      <header className="item-head">
        <ItemTools ctx={ctx} item={item} container={container} />
        {item.appearance.icon ? (
          <IconImg
            icon={item.appearance.icon}
            size={ICON_SIZES[item.appearance.iconSize ?? 'md']}
          />
        ) : null}
        {look.showTitle !== false ? <h3 className="item-title">{title}</h3> : null}
      </header>
      <div className="item-body">
        {type ? (
          <WidgetHost
            boardId={ctx.boardId}
            item={item}
            type={type}
            readOnly={ctx.readOnly ?? false}
            signedOut={ctx.signedOut ?? false}
            size={`${ctx.eff.get(item.id)![ctx.bp].w}x${ctx.eff.get(item.id)![ctx.bp].h}`}
          />
        ) : (
          <p className="item-missing">
            <colony-icon name="alert" size={14}></colony-icon> {t('board.item.unavailable')}
          </p>
        )}
      </div>
    </article>
  );
}

/** Put the cursor in a new section's title, once. */
const nameNow = (el: HTMLInputElement | null) => {
  if (!el || el.dataset.named) return;
  el.dataset.named = 'true';
  el.focus();
  el.select();
};

function Section({
  ctx,
  item,
  container,
}: {
  ctx: Ctx;
  item: BoardItem;
  container: string | null;
}) {
  const { t } = useTranslation();
  const collapsed = ctx.isCollapsed(item);
  const { width, containerRef, mounted } = useContainerWidth();
  const inner = ctx.eff.get(item.id)![ctx.bp].w;
  const contents = ctx.state.doc.items.filter((x) => x.parentId === item.id);
  const empty = contents.length === 0;
  const title = item.title || t('board.section.untitled');
  // Folded, a section says what's in it (each name once: a board can hold several notes).
  const summary = [...new Set(contents.map((x) => nameOf(ctx, x)).filter(Boolean))].join(', ');
  const chevron = (
    <colony-icon name={collapsed ? 'chevron-right' : 'chevron-down'} size={14}></colony-icon>
  );
  return (
    <section
      className={`board-item board-section colony-section${collapsed ? ' is-collapsed' : ''}`}
      aria-label={title}
    >
      <header className="item-head section-head">
        <ItemTools ctx={ctx} item={item} container={container} />
        {ctx.editing ? (
          <>
            <button
              type="button"
              className="icon-button no-drag"
              aria-expanded={!collapsed}
              aria-label={t(collapsed ? 'board.section.expand' : 'board.section.collapse')}
              onClick={() => ctx.toggleCollapsed(item)}
            >
              {chevron}
            </button>
            <input
              className="section-title-input no-drag"
              aria-label={t('board.section.title')}
              defaultValue={item.title ?? ''}
              placeholder={t('board.section.untitled')}
              maxLength={100}
              ref={ctx.naming === item.id ? nameNow : undefined}
              onBlur={(e) => {
                const title = e.target.value.trim();
                if (title !== (item.title ?? '')) {
                  ctx.dispatch({ type: 'update', id: item.id, patch: { title: title || null } });
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
            />
          </>
        ) : (
          <h2 className="item-title">
            <button
              type="button"
              className="section-toggle"
              aria-expanded={!collapsed}
              onClick={() => ctx.toggleCollapsed(item)}
            >
              {chevron}
              <span className="section-name">{title}</span>
            </button>
          </h2>
        )}
        {collapsed ? (
          <p className="section-summary colony-muted">{summary || t('board.section.empty')}</p>
        ) : null}
      </header>
      {collapsed ? null : (
        <div ref={containerRef} className="section-body">
          {mounted ? <Container ctx={ctx} container={item.id} width={width} cols={inner} /> : null}
          {empty ? (
            <p className="section-empty colony-muted">
              {t(ctx.editing ? 'board.section.emptyEditing' : 'board.section.empty')}
            </p>
          ) : null}
        </div>
      )}
    </section>
  );
}
