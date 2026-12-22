import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import 'react-grid-layout/css/styles.css';
import {
  del,
  get,
  patch,
  post,
  type BoardDoc,
  type BoardItem,
  type BoardSummary,
  type WidgetType,
} from '../api.js';
import { useMe } from '../auth.js';
import { BoardGrid } from '../board/BoardGrid.js';
import type { Breakpoint } from '@colony/sdk/board';
import { useFormat } from '../useFormat.js';
import { ItemSettingsDialog } from '../board/dialogs.js';
import { WidgetPicker } from '../board/WidgetPicker.js';
import { holdReload } from '../board/modules.js';
import { useLive } from '../live.js';
import { setBoardLayer } from '../theme.js';
import { BoardAppearance } from '../board/BoardAppearance.js';
import { IconField, IconImg } from '../icons/IconPicker.js';
import { BoardBackground } from '../board/BoardBackground.js';
import { BoardClock, useBoardTab } from '../board/BoardChrome.js';
import { BoardOptionsForm } from '../board/BoardOptionsForm.js';
import { newId, type Command } from '../board/editor.js';
import { fillSiteIcons } from '../board/moduleContext.js';
import { useBoardEditor, type SaveStatus } from '../board/useBoardEditor.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { Field } from '../components/Field.js';
import { FullPageMessage } from '../components/FullPageMessage.js';
import './dashboard.css';

const COLLAPSED_KEY = (id: number) => `colony.board.${id}.collapsed`;

/** `/` shows the default board, `/b/:slug` a named one. */
type NewItem = Extract<Command, { type: 'add' }>['item'];

export function BoardPage() {
  const { slug } = useParams();
  const ref = slug ?? 'default';
  const queryKey = useMemo(() => ['board', ref], [ref]);
  const board = useQuery({ queryKey, queryFn: () => get<BoardDoc>(`/boards/${ref}`) });
  if (!board.data) return <FullPageMessage loading={board.isPending} error={board.error} />;
  return <BoardView key={board.data.id} board={board.data} queryKey={queryKey} />;
}

function BoardView({ board, queryKey }: { board: BoardDoc; queryKey: unknown[] }) {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = me.data?.user.role === 'admin';
  const [editing, setEditing] = useState(false);
  // The layout for the board's width; while editing, the one being edited stays locked, so
  // resizing the window can't send edits to another layout.
  // (null until the board has measured itself.)
  const [autoBp, setAutoBp] = useState<Breakpoint | null>(null);
  const [editBp, setEditBp] = useState<Breakpoint | null>(null);
  const editor = useBoardEditor(board, queryKey);
  const { state, dispatch } = editor;
  // Edit mode's "Find icons": the site's (or library) icon for every app tile without one.
  const [iconNote, setIconNote] = useState<string | null>(null);
  const findIcons = useMutation({
    mutationFn: () => fillSiteIcons(state.doc.items),
    onSuccess: (r) => {
      for (const it of r.items) {
        const before = state.doc.items.find((x) => x.id === it.id);
        if (before && JSON.stringify(before.options) !== JSON.stringify(it.options))
          dispatch({ type: 'update', id: it.id, patch: { options: it.options } });
      }
      setIconNote(
        r.filled + r.missing === 0
          ? t('board.icons.none')
          : r.missing === 0
            ? t('board.icons.resultAll', { count: r.filled })
            : t('board.icons.result', { filled: r.filled, total: r.filled + r.missing }),
      );
    },
    onError: () => setIconNote(t('board.icons.failed')),
  });
  const boards = useQuery({
    queryKey: ['boards'],
    queryFn: () => get<{ items: BoardSummary[] }>('/boards'),
  });
  const widgetTypes = useQuery({
    queryKey: ['widget-types'],
    queryFn: () => get<{ items: WidgetType[] }>('/widgets'),
  });
  const widgets = useMemo(
    () => new Map((widgetTypes.data?.items ?? []).map((w) => [w.key, w])),
    [widgetTypes.data],
  );
  const [dialog, setDialog] = useState<
    | null
    | { kind: 'add' }
    | { kind: 'copy'; item: BoardItem }
    | { kind: 'item'; item: BoardItem }
    /** A picked widget that can't be saved until its settings are filled in. */
    | { kind: 'configure'; item: NewItem }
    | { kind: 'board' }
    | { kind: 'new' }
    | { kind: 'history' }
  >(null);

  // Collapsing is remembered per browser; in edit mode it also becomes the board's default.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(COLLAPSED_KEY(board.id)) ?? '{}') as Record<
        string,
        boolean
      >;
    } catch {
      return {};
    }
  });
  const isCollapsed = useCallback((it: BoardItem) => collapsed[it.id] ?? it.collapsed, [collapsed]);
  const toggleCollapsed = (it: BoardItem) => {
    const next = { ...collapsed, [it.id]: !isCollapsed(it) };
    setCollapsed(next);
    localStorage.setItem(COLLAPSED_KEY(board.id), JSON.stringify(next));
    if (editing) dispatch({ type: 'update', id: it.id, patch: { collapsed: next[it.id] } });
  };

  // Module updates don't reload the page under the editor (see LiveBridge).
  useEffect(() => (editing ? holdReload() : undefined), [editing]);

  // Saved in another tab or by another admin: load it, unless there are local changes.
  const boardLive = useLive<{ revision?: number; deleted?: boolean }>(`board:${board.id}`);
  const qc = useQueryClient();
  useEffect(() => {
    const rev = boardLive?.data?.revision;
    if (rev && rev > board.revision && !state.dirty) void qc.invalidateQueries({ queryKey });
  }, [boardLive, board.revision, state.dirty, qc, queryKey]);

  useBoardTab(board);
  // Board options: header (the title row) and clock. The admin's tools stay regardless.
  const showTitle = board.options.header !== false || editing;
  const showClock = Boolean(board.options.clock);

  // The board's theme override and custom CSS apply while it's shown.
  useEffect(() => {
    setBoardLayer({ theme: board.theme, customCss: board.customCss });
  }, [board.theme, board.customCss]);
  useEffect(() => () => setBoardLayer(null), []);

  // Undo/redo from the keyboard while editing (not while typing in a field).
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest('input, textarea, select, [contenteditable]')) return;
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) dispatch({ type: 'undo' });
      else if ((k === 'z' && e.shiftKey) || k === 'y') dispatch({ type: 'redo' });
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, dispatch]);

  const startEditing = () => {
    setEditBp(autoBp);
    setEditing(true);
  };
  // Edit mode opened before the first measurement: lock on the first one.
  useEffect(() => {
    if (editing && editBp === null && autoBp) setEditBp(autoBp);
  }, [editing, editBp, autoBp]);
  const finishEditing = async () => {
    await editor.flush();
    setEditing(false);
    setEditBp(null);
  };
  const shownBp = editing ? (editBp ?? autoBp ?? undefined) : undefined;

  const empty = state.doc.items.length === 0;
  const list = boards.data?.items ?? [];

  return (
    <main className={`board colony-board ${editing ? 'is-editing' : ''}`} data-board={board.slug}>
      <BoardBackground background={board.background} />
      {list.length > 1 || (isAdmin && editing) ? (
        <nav className="board-tabs" aria-label={t('board.boards')}>
          {list.map((b) => (
            <Link
              key={b.id}
              to={b.isDefault ? '/' : `/b/${b.slug}`}
              className={`board-tab${b.id === board.id ? ' is-active' : ''}`}
              aria-current={b.id === board.id ? 'page' : undefined}
            >
              <IconImg icon={b.icon} size={16} />
              {b.name}
            </Link>
          ))}
          {isAdmin && editing ? (
            <button
              type="button"
              className="board-tab board-tab-new"
              onClick={() => setDialog({ kind: 'new' })}
            >
              <colony-icon name="plus" size={14}></colony-icon> {t('board.newBoard')}
            </button>
          ) : null}
        </nav>
      ) : null}

      {showTitle || showClock || isAdmin ? (
        <div className="board-header">
          {showTitle ? (
            <h1 className="colony-board-title">{board.name}</h1>
          ) : (
            <h1 className="colony-visually-hidden">{board.name}</h1>
          )}
          {showClock && !editing ? <BoardClock /> : null}
          {editing ? (
            <div
              className="board-toolbar colony-row"
              role="toolbar"
              aria-label={t('board.toolbar')}
            >
              <SaveIndicator status={editor.status} />
              <colony-button variant="ghost" size="sm" onClick={() => setDialog({ kind: 'add' })}>
                <colony-icon name="plus" size={14}></colony-icon>
                {t('board.add')}
              </colony-button>
              <colony-button
                variant="ghost"
                size="sm"
                disabled={state.past.length === 0 || undefined}
                label={t('board.undo')}
                title={t('board.undoHint')}
                onClick={() => dispatch({ type: 'undo' })}
              >
                <colony-icon name="undo" size={14}></colony-icon>
              </colony-button>
              <colony-button
                variant="ghost"
                size="sm"
                disabled={state.future.length === 0 || undefined}
                label={t('board.redo')}
                title={t('board.redoHint')}
                onClick={() => dispatch({ type: 'redo' })}
              >
                <colony-icon name="redo" size={14}></colony-icon>
              </colony-button>
              <colony-button
                variant="ghost"
                size="sm"
                title={t('board.icons.findHint')}
                disabled={findIcons.isPending || undefined}
                onClick={() => {
                  setIconNote(null);
                  findIcons.mutate();
                }}
              >
                <colony-icon name="search" size={14}></colony-icon>
                {findIcons.isPending ? t('board.icons.finding') : t('board.icons.find')}
              </colony-button>
              <colony-button
                variant="ghost"
                size="sm"
                label={t('board.history.open')}
                title={t('board.history.open')}
                onClick={() => setDialog({ kind: 'history' })}
              >
                <colony-icon name="history" size={14}></colony-icon>
              </colony-button>
              <colony-button
                variant="ghost"
                size="sm"
                label={t('board.settings')}
                title={t('board.settings')}
                onClick={() => setDialog({ kind: 'board' })}
              >
                <colony-icon name="settings" size={14}></colony-icon>
              </colony-button>
            </div>
          ) : null}
          {isAdmin ? (
            <colony-button
              variant={editing ? 'primary' : 'ghost'}
              size="sm"
              aria-pressed={editing}
              onClick={() => (editing ? void finishEditing() : startEditing())}
            >
              <colony-icon name={editing ? 'check' : 'edit'} size={14}></colony-icon>
              {editing ? t('board.doneEditing') : t('board.edit')}
            </colony-button>
          ) : null}
        </div>
      ) : (
        <h1 className="colony-visually-hidden">{board.name}</h1>
      )}

      {editor.status === 'conflict' ? (
        <div className="error-note board-conflict" role="alert">
          <span>{t('board.conflict')}</span>
          <colony-button size="sm" onClick={() => void editor.reload()}>
            {t('board.reload')}
          </colony-button>
        </div>
      ) : editor.status === 'error' ? (
        <ErrorNote error={editor.error} />
      ) : null}

      {editing && shownBp ? (
        <LayoutBar
          bp={shownBp}
          auto={autoBp ?? shownBp}
          custom={state.doc.customLayouts}
          onPick={setEditBp}
          onCopyToDesktop={() => {
            dispatch({ type: 'copyLayout', from: shownBp, to: 'lg' });
            setEditBp('lg');
          }}
          onReset={() => shownBp !== 'lg' && dispatch({ type: 'resetLayouts', bp: shownBp })}
        />
      ) : null}
      {editing ? <p className="board-hint colony-muted">{t('board.editHint')}</p> : null}
      {editing && iconNote ? (
        <p className="board-hint" role="status">
          {iconNote}
        </p>
      ) : null}

      <div className="board-area">
        <BoardGrid
          bp={shownBp}
          onBreakpoint={setAutoBp}
          state={state}
          dispatch={dispatch}
          editing={editing}
          widgets={widgets}
          isCollapsed={isCollapsed}
          toggleCollapsed={toggleCollapsed}
          onCopy={(item) => setDialog({ kind: 'copy', item })}
          onSettings={(item) => setDialog({ kind: 'item', item })}
          boardId={board.id}
          readOnly={!isAdmin}
        />
        {empty ? (
          <div className="board-empty">
            <colony-icon name="layout" size={28}></colony-icon>
            <h2>{t('board.emptyTitle')}</h2>
            <p className="colony-muted">{t(editing ? 'board.emptyEditing' : 'board.emptyIntro')}</p>
          </div>
        ) : null}
      </div>

      {dialog?.kind === 'add' ? (
        <WidgetPicker
          widgets={[...widgets.values()]}
          onClose={() => setDialog(null)}
          onPick={(w, size) => {
            const base = {
              id: newId(),
              parentId: null,
              options: {},
              appearance: {},
              collapsed: false,
              size,
            };
            const item: NewItem = w
              ? { ...base, kind: 'widget', widget: w.key, title: null }
              : {
                  ...base,
                  kind: 'section',
                  widget: null,
                  title: t('board.section.defaultTitle'),
                };
            // The server refuses a board with a widget that lacks a required setting, so such
            // a widget joins the board only once its settings are filled in.
            if (w?.optionsSchema?.required?.length) {
              setDialog({ kind: 'configure', item });
              return;
            }
            dispatch({ type: 'add', item });
            setDialog(null);
          }}
        />
      ) : null}
      {dialog?.kind === 'configure' ? (
        <ItemSettingsDialog
          item={{ ...dialog.item, layout: { lg: { x: 0, y: 0, ...dialog.item.size } } }}
          type={dialog.item.widget ? widgets.get(dialog.item.widget) : undefined}
          onClose={() => setDialog(null)}
          onSave={(patch) => {
            dispatch({ type: 'add', item: { ...dialog.item, ...patch } });
            setDialog(null);
          }}
        />
      ) : null}
      {dialog?.kind === 'item' ? (
        <ItemSettingsDialog
          item={state.doc.items.find((x) => x.id === dialog.item.id) ?? dialog.item}
          type={dialog.item.widget ? widgets.get(dialog.item.widget) : undefined}
          onClose={() => setDialog(null)}
          onSave={(patch) => {
            dispatch({ type: 'update', id: dialog.item.id, patch });
            setDialog(null);
          }}
        />
      ) : null}
      {dialog?.kind === 'copy' ? (
        <CopyDialog
          board={board}
          boards={list}
          item={dialog.item}
          flush={editor.flush}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'board' ? (
        <BoardSettingsDialog
          board={board}
          flush={editor.flush}
          adopt={editor.adopt}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'new' ? <NewBoardDialog onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'history' ? (
        <HistoryDialog
          board={board}
          flush={editor.flush}
          onRestored={(doc) => qc.setQueryData(queryKey, doc)}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </main>
  );
}

const BP_LABEL = { lg: 'board.layout.lg', md: 'board.layout.md', sm: 'board.layout.sm' } as const;

/** Which layout is being edited, and switching, copying and resetting layouts. */
function LayoutBar({
  bp,
  auto,
  custom,
  onPick,
  onCopyToDesktop,
  onReset,
}: {
  bp: Breakpoint;
  auto: Breakpoint;
  custom: ('md' | 'sm')[];
  onPick: (bp: Breakpoint) => void;
  onCopyToDesktop: () => void;
  onReset: () => void;
}) {
  const { t } = useTranslation();
  const own = bp === 'lg' || custom.includes(bp);
  return (
    <div className="board-layout-bar" data-editing-layout={bp}>
      <span id="board-layout-label">{t('board.layout.editing')}</span>
      <div className="segmented" role="group" aria-labelledby="board-layout-label">
        {(['lg', 'md', 'sm'] as const).map((b) => (
          <button key={b} type="button" aria-pressed={b === bp} onClick={() => onPick(b)}>
            {t(BP_LABEL[b])}
          </button>
        ))}
      </div>
      <span className="colony-muted">
        {t(`board.layout.${bp}Hint`)}{' '}
        {bp === 'lg' ? null : t(own ? 'board.layout.own' : 'board.layout.generated')}
        {bp !== auto ? ` ${t('board.layout.otherWindow', { layout: t(BP_LABEL[auto]) })}` : null}
      </span>
      {bp !== 'lg' && own ? (
        <>
          <colony-button variant="ghost" size="sm" onClick={onCopyToDesktop}>
            {t('board.layout.copyToDesktop')}
          </colony-button>
          <colony-button variant="ghost" size="sm" onClick={onReset}>
            {t('board.layout.reset')}
          </colony-button>
        </>
      ) : null}
    </div>
  );
}

interface Revision {
  revision: number;
  summary: string;
  createdAt: string;
  itemCount: number;
  customLayouts: ('md' | 'sm')[];
}

/** Earlier versions of the board, any of which can be made current again. */
function HistoryDialog({
  board,
  flush,
  onRestored,
  onClose,
}: {
  board: BoardDoc;
  flush: () => Promise<void>;
  onRestored: (doc: BoardDoc) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const [confirm, setConfirm] = useState<number | null>(null);
  const revisions = useQuery({
    queryKey: ['board-revisions', board.id, board.revision],
    queryFn: () => get<{ items: Revision[] }>(`/boards/${board.id}/revisions`),
  });
  const restore = useMutation({
    mutationFn: async (revision: number) => {
      await flush(); // the current state becomes a revision too, so this can be undone
      return post<BoardDoc>(`/boards/${board.id}/revisions/${revision}/restore`, {});
    },
    onSuccess: (doc) => {
      onRestored(doc);
      onClose();
    },
  });
  const layouts = (r: Revision) =>
    [t(BP_LABEL.lg), ...r.customLayouts.map((b) => t(BP_LABEL[b]))].join(', ');
  return (
    <colony-modal open heading={t('board.history.title')} oncolony-close={onClose}>
      <p className="colony-muted">{t('board.history.intro')}</p>
      {revisions.data ? (
        <ul className="revision-list">
          {revisions.data.items.map((r) => (
            <li key={r.revision} data-revision={r.revision}>
              <span>
                <strong>{t('board.history.revision', { n: r.revision })}</strong>
                {r.revision === board.revision ? ` · ${t('board.history.current')}` : null}
                <br />
                <span className="colony-muted">
                  {fmt.dateTime(r.createdAt)} · {t('board.history.items', { count: r.itemCount })} ·{' '}
                  {t('board.history.layouts', { layouts: layouts(r) })}
                </span>
              </span>
              {r.revision === board.revision ? null : confirm === r.revision ? (
                <colony-button
                  size="sm"
                  variant="primary"
                  disabled={restore.isPending || undefined}
                  onClick={() => restore.mutate(r.revision)}
                >
                  {t('board.history.confirm', { n: r.revision })}
                </colony-button>
              ) : (
                <colony-button size="sm" variant="ghost" onClick={() => setConfirm(r.revision)}>
                  {t('board.history.restore')}
                </colony-button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <FullPageMessage loading={revisions.isPending} error={revisions.error} />
      )}
      {restore.error ? <ErrorNote error={restore.error} /> : null}
      <div slot="footer" className="colony-row">
        <colony-button variant="ghost" onClick={onClose}>
          {t('common.close')}
        </colony-button>
      </div>
    </colony-modal>
  );
}

function SaveIndicator({ status }: { status: SaveStatus }) {
  const { t } = useTranslation();
  if (status === 'idle') return null;
  return (
    <span className={`save-status is-${status}`} role="status" aria-live="polite">
      {t(`board.save.${status}`)}
    </span>
  );
}

function CopyDialog({
  board,
  boards,
  item,
  flush,
  onClose,
}: {
  board: BoardDoc;
  boards: BoardSummary[];
  item: BoardItem;
  flush: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const others = boards.filter((b) => b.id !== board.id);
  const copy = useMutation({
    mutationFn: async (to: BoardSummary) => {
      await flush(); // copy what's on screen, not the last saved version
      await post(`/boards/${board.id}/copy-items`, { to: to.id, itemIds: [item.id] });
      return to;
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['board'] }),
  });
  return (
    <colony-modal open heading={t('board.copyTitle')} oncolony-close={onClose}>
      {copy.isSuccess ? (
        <p role="status">{t('board.copied', { board: copy.data.name })}</p>
      ) : others.length === 0 ? (
        <p className="colony-muted">{t('board.copyNoBoards')}</p>
      ) : (
        <ul className="add-list">
          {others.map((b) => (
            <li key={b.id}>
              <button
                type="button"
                className="add-option"
                disabled={copy.isPending}
                onClick={() => copy.mutate(b)}
              >
                <colony-icon name="layout" size={18}></colony-icon>
                <span>
                  <strong>{b.name}</strong>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {copy.error ? <ErrorNote error={copy.error} /> : null}
      <div slot="footer" className="colony-row">
        <colony-button variant="ghost" onClick={onClose}>
          {t(copy.isSuccess ? 'common.close' : 'common.cancel')}
        </colony-button>
      </div>
    </colony-modal>
  );
}

function BoardSettingsDialog({
  board,
  flush,
  adopt,
  onClose,
}: {
  board: BoardDoc;
  /** Save pending content edits first: a settings change bumps the board's revision. */
  flush: () => Promise<void>;
  /** Hand the changed board back to the editor (its new revision is our own doing). */
  adopt: (doc: BoardDoc) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(board.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [tab, setTab] = useState<'general' | 'look'>('general');
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['boards'] });
    void qc.invalidateQueries({ queryKey: ['board'] });
  };
  const save = useMutation({
    mutationFn: async (body: Record<string, unknown>) => {
      await flush();
      return patch<BoardDoc>(`/boards/${board.id}`, body);
    },
    onSuccess: (doc) => {
      adopt(doc);
      refresh();
    },
  });
  const duplicate = useMutation({
    mutationFn: () => post<BoardDoc>(`/boards/${board.id}/duplicate`),
    onSuccess: (doc) => {
      refresh();
      onClose();
      void navigate(`/b/${doc.slug}`);
    },
  });
  const remove = useMutation({
    mutationFn: () => del(`/boards/${board.id}`),
    onSuccess: () => {
      refresh();
      onClose();
      void navigate('/');
    },
  });
  const error = save.error ?? duplicate.error ?? remove.error;
  return (
    <colony-modal
      open
      heading={t('board.settingsTitle', { name: board.name })}
      oncolony-close={onClose}
    >
      <div className="tab-row" role="tablist">
        {(['general', 'look'] as const).map((k) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
          >
            {t(`board.tabs.${k}`)}
          </button>
        ))}
      </div>
      {tab === 'look' ? (
        <BoardAppearance
          board={board}
          saving={save.isPending}
          error={save.error}
          onSave={(body) => save.mutate(body)}
        />
      ) : (
        <>
          <form
            className="colony-stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (name.trim() && name.trim() !== board.name) save.mutate({ name: name.trim() });
            }}
          >
            <Field
              label={t('board.name')}
              value={name}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
            />
            <IconField
              label={t('board.icon')}
              value={board.icon}
              onChange={(icon) => save.mutate({ icon })}
            />
            <div className="colony-row">
              <colony-button type="submit" size="sm" loading={save.isPending || undefined}>
                {t('common.save')}
              </colony-button>
              {save.isSuccess ? <span className="colony-muted">{t('common.saved')}</span> : null}
            </div>
          </form>
          <BoardOptionsForm
            board={board}
            saving={save.isPending}
            onSave={(body) => save.mutate(body)}
          />
          <div className="colony-stack board-actions">
            {board.isDefault ? (
              <p className="colony-muted">{t('board.isDefault')}</p>
            ) : (
              <colony-button
                variant="ghost"
                size="sm"
                onClick={() => save.mutate({ isDefault: true })}
              >
                <colony-icon name="home" size={14}></colony-icon> {t('board.makeDefault')}
              </colony-button>
            )}
            <colony-button variant="ghost" size="sm" onClick={() => duplicate.mutate()}>
              <colony-icon name="copy" size={14}></colony-icon> {t('board.duplicate')}
            </colony-button>
            {confirmDelete ? (
              <div className="error-note colony-stack">
                <span>{t('board.deleteConfirm', { name: board.name })}</span>
                <div className="colony-row">
                  <colony-button
                    variant="danger"
                    size="sm"
                    loading={remove.isPending || undefined}
                    onClick={() => remove.mutate()}
                  >
                    {t('board.delete')}
                  </colony-button>
                  <colony-button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                    {t('common.cancel')}
                  </colony-button>
                </div>
              </div>
            ) : (
              <colony-button variant="ghost" size="sm" onClick={() => setConfirmDelete(true)}>
                <colony-icon name="trash" size={14}></colony-icon> {t('board.delete')}
              </colony-button>
            )}
          </div>
          <ErrorNote error={error} />
        </>
      )}
    </colony-modal>
  );
}

function NewBoardDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => post<BoardDoc>('/boards', { name: name.trim() }),
    onSuccess: (doc) => {
      void qc.invalidateQueries({ queryKey: ['boards'] });
      onClose();
      void navigate(`/b/${doc.slug}`);
    },
  });
  return (
    <colony-modal open heading={t('board.newBoard')} oncolony-close={onClose}>
      <form
        className="colony-stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) create.mutate();
        }}
      >
        <Field
          label={t('board.name')}
          value={name}
          maxLength={60}
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        {create.error ? <ErrorNote error={create.error} /> : null}
        <div className="colony-row">
          <colony-button type="submit" loading={create.isPending || undefined}>
            {t('board.create')}
          </colony-button>
          <colony-button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </colony-button>
        </div>
      </form>
    </colony-modal>
  );
}
