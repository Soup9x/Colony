import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  del,
  get,
  patch,
  post,
  type BoardDoc,
  type BoardSummary,
  type WidgetType,
} from '../api.js';
import { useMe } from '../auth.js';
import { BoardSettingsDialog, NewBoardDialog } from '../board/boardDialogs.js';
import { Playlists } from '../board/Playlists.js';
import { BoardPreview } from '../board/BoardPreview.js';
import { boardPath, boardQuery, boardRef } from '../board/boardQuery.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { FullPageMessage } from '../components/FullPageMessage.js';
import { Menu } from '../components/Menu.js';
import { IconImg } from '../icons/IconPicker.js';
import './boards.css';

type Dialog = null | { kind: 'new' } | { kind: 'settings' | 'access' | 'delete'; id: number };

/** `/boards`: every board as a card with a miniature of its layout. Whoever may edit one, or manage them all, does it here. */
export function BoardsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const isAdmin = useMe().data?.user.role === 'admin';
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
  const [dialog, setDialog] = useState<Dialog>(null);
  const change = useMutation({
    mutationFn: (run: () => Promise<unknown>) => run(),
    onSuccess: () => {
      setDialog(null);
      void qc.invalidateQueries({ queryKey: ['boards'] });
      void qc.invalidateQueries({ queryKey: ['board'] });
    },
  });

  useEffect(() => {
    document.title = `${t('board.boards')} · Colony`;
  }, [t]);

  if (!boards.data) return <FullPageMessage loading={boards.isPending} error={boards.error} />;
  const list = boards.data.items;
  const doomed = dialog?.kind === 'delete' ? list.find((b) => b.id === dialog.id) : undefined;

  return (
    <main className="page boards-page">
      <div className="colony-row boards-head">
        <h1>{t('board.overview.title')}</h1>
        {isAdmin ? (
          <colony-button variant="primary" size="sm" onClick={() => setDialog({ kind: 'new' })}>
            <colony-icon name="plus" size={14}></colony-icon>
            {t('board.newBoard')}
          </colony-button>
        ) : null}
      </div>
      {doomed ? null : <ErrorNote error={change.error} />}
      <ul className="boards-grid">
        {list.map((b) => (
          <BoardCard
            key={b.id}
            board={b}
            widgets={widgets}
            isAdmin={isAdmin}
            onSettings={() => setDialog({ kind: 'settings', id: b.id })}
            onAccess={() => setDialog({ kind: 'access', id: b.id })}
            onDefault={() => change.mutate(() => patch(`/boards/${b.id}`, { isDefault: true }))}
            onDuplicate={() => change.mutate(() => post(`/boards/${b.id}/duplicate`))}
            onDelete={
              list.length > 1
                ? () => {
                    change.reset();
                    setDialog({ kind: 'delete', id: b.id });
                  }
                : null
            }
          />
        ))}
      </ul>
      <Playlists boards={list} isAdmin={isAdmin} />
      {dialog?.kind === 'new' ? <NewBoardDialog onClose={() => setDialog(null)} /> : null}
      {dialog?.kind === 'settings' || dialog?.kind === 'access' ? (
        <SettingsDialog
          tab={dialog.kind === 'access' ? 'access' : 'general'}
          board={list.find((b) => b.id === dialog.id)}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {doomed ? (
        <colony-modal open heading={t('board.delete')} oncolony-close={() => setDialog(null)}>
          <p>{t('board.deleteConfirm', { name: doomed.name })}</p>
          <ErrorNote error={change.error} />
          <div slot="footer" className="colony-row">
            <colony-button
              variant="danger"
              loading={change.isPending || undefined}
              onClick={() => change.mutate(() => del(`/boards/${doomed.id}`))}
            >
              {t('board.delete')}
            </colony-button>
            <colony-button variant="ghost" onClick={() => setDialog(null)}>
              {t('common.cancel')}
            </colony-button>
          </div>
        </colony-modal>
      ) : null}
    </main>
  );
}

/** The whole board behind a summary, or undefined while it (or another in its place) loads. */
export function useBoardDoc(b: BoardSummary | undefined): {
  doc: BoardDoc | undefined;
  error: unknown;
} {
  const q = useQuery({ ...boardQuery(b ? boardRef(b) : ''), enabled: b !== undefined });
  // "default" may still hold the board that was the default a moment ago.
  return { doc: q.data?.id === b?.id ? q.data : undefined, error: q.error };
}

function SettingsDialog({
  board,
  tab,
  onClose,
}: {
  board: BoardSummary | undefined;
  tab: 'general' | 'access';
  onClose: () => void;
}) {
  const { doc } = useBoardDoc(board);
  if (!doc) return null;
  // Nothing is being edited here, so there's nothing to save first or hand back.
  return (
    <BoardSettingsDialog
      board={doc}
      initialTab={tab}
      flush={() => Promise.resolve()}
      adopt={() => {}}
      stay
      onClose={onClose}
    />
  );
}

function BoardCard({
  board: b,
  widgets,
  isAdmin,
  onSettings,
  onAccess,
  onDefault,
  onDuplicate,
  onDelete,
}: {
  board: BoardSummary;
  widgets: Map<string, WidgetType>;
  isAdmin: boolean;
  onSettings: () => void;
  onAccess: () => void;
  onDefault: () => void;
  onDuplicate: () => void;
  /** null: the only board can't be deleted. */
  onDelete: (() => void) | null;
}) {
  const { t } = useTranslation();
  const { doc, error } = useBoardDoc(b);
  const access = t(
    `board.overview.${b.public ? 'public' : b.restricted ? 'restricted' : 'private'}`,
  );
  return (
    <li className="board-card" data-board={b.slug}>
      {/* The same link as "Open board" below, for the mouse. */}
      <Link to={boardPath(b)} className="board-preview" tabIndex={-1} aria-hidden="true">
        {doc ? <BoardPreview board={doc} widgets={widgets} /> : null}
        {doc && doc.items.length === 0 ? (
          <span className="board-preview-note">{t('board.overview.empty')}</span>
        ) : null}
      </Link>
      {error && !doc ? <ErrorNote error={error} /> : null}
      <div className="board-card-name">
        <span className="board-card-access" title={access}>
          <colony-icon
            name={b.public ? 'globe' : b.restricted ? 'lock' : 'users'}
            size={16}
            label={access}
          ></colony-icon>
        </span>
        <IconImg icon={b.icon} size={18} />
        <h2>{b.name}</h2>
        {b.isDefault ? (
          <colony-badge tone="accent" title={t('board.overview.defaultHint')}>
            <colony-icon name="home" size={12}></colony-icon>
            {t('board.overview.default')}
          </colony-badge>
        ) : null}
      </div>
      <div className="board-card-foot">
        <Link
          to={boardPath(b)}
          className="board-card-open"
          aria-label={t('board.overview.openName', { name: b.name })}
        >
          {t('board.overview.open')}
        </Link>
        {isAdmin || b.canEdit ? (
          <Menu
            label={t('board.overview.more', { name: b.name })}
            items={[
              { label: t('board.settings'), icon: 'settings', onSelect: onSettings },
              ...(isAdmin
                ? [{ label: t('board.access.title'), icon: 'users', onSelect: onAccess }]
                : []),
              ...(isAdmin && !b.isDefault
                ? [{ label: t('board.makeDefault'), icon: 'home', onSelect: onDefault }]
                : []),
              ...(isAdmin
                ? [{ label: t('board.duplicate'), icon: 'copy', onSelect: onDuplicate }]
                : []),
              ...(isAdmin && onDelete
                ? [{ label: t('board.delete'), icon: 'trash', danger: true, onSelect: onDelete }]
                : []),
            ]}
          />
        ) : null}
      </div>
    </li>
  );
}
