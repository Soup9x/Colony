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
import { ItemSettingsDialog, WidgetPicker } from '../board/dialogs.js';
import { holdReload } from '../board/modules.js';
import { useLive } from '../live.js';
import { setBoardLayer } from '../theme.js';
import { BoardAppearance } from '../board/BoardAppearance.js';
import { IconField, IconImg } from '../icons/IconPicker.js';
import { BoardBackground } from '../board/BoardBackground.js';
import { BoardClock, useBoardTab } from '../board/BoardChrome.js';
import { BoardOptionsForm } from '../board/BoardOptionsForm.js';
import { newId } from '../board/editor.js';
import { useBoardEditor, type SaveStatus } from '../board/useBoardEditor.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { Field } from '../components/Field.js';
import { FullPageMessage } from '../components/FullPageMessage.js';
import './dashboard.css';

const COLLAPSED_KEY = (id: number) => `colony.board.${id}.collapsed`;

/** `/` shows the default board, `/b/:slug` a named one. */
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
  const editor = useBoardEditor(board, queryKey);
  const { state, dispatch } = editor;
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
    | { kind: 'board' }
    | { kind: 'new' }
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

  const finishEditing = async () => {
    await editor.flush();
    setEditing(false);
  };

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
              {state.doc.customLayouts.length ? (
                <colony-button
                  variant="ghost"
                  size="sm"
                  onClick={() => dispatch({ type: 'resetLayouts' })}
                >
                  {t('board.resetLayouts')}
                </colony-button>
              ) : null}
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
              onClick={() => (editing ? void finishEditing() : setEditing(true))}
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

      {editing ? <p className="board-hint colony-muted">{t('board.editHint')}</p> : null}

      <div className="board-area">
        <BoardGrid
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
            dispatch({
              type: 'add',
              item: w
                ? { ...base, kind: 'widget', widget: w.key, title: null }
                : {
                    ...base,
                    kind: 'section',
                    widget: null,
                    title: t('board.section.defaultTitle'),
                  },
            });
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
        <BoardSettingsDialog board={board} queryKey={queryKey} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === 'new' ? <NewBoardDialog onClose={() => setDialog(null)} /> : null}
    </main>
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
  queryKey,
  onClose,
}: {
  board: BoardDoc;
  queryKey: unknown[];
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
    mutationFn: (body: Record<string, unknown>) => patch<BoardDoc>(`/boards/${board.id}`, body),
    onSuccess: (doc) => {
      qc.setQueryData(queryKey, doc);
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
