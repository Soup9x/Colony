import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { del, patch, post, type BoardDoc } from '../api.js';
import { useMe } from '../auth.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { Field } from '../components/Field.js';
import { IconField } from '../icons/IconPicker.js';
import { BoardAccessForm } from './BoardAccessForm.js';
import { BoardAppearance } from './BoardAppearance.js';
import { BoardOptionsForm } from './BoardOptionsForm.js';

export function BoardSettingsDialog({
  board,
  flush,
  adopt,
  stay = false,
  initialTab = 'general',
  onClose,
}: {
  board: BoardDoc;
  /** Save pending content edits first: a settings change bumps the board's revision. */
  flush: () => Promise<void>;
  /** Hand the changed board back to the editor (its new revision is our own doing). */
  adopt: (doc: BoardDoc) => void;
  /** Don't go to the copy after duplicating, or home after deleting (the Boards page). */
  stay?: boolean;
  initialTab?: 'general' | 'access';
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(board.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Someone who may edit this board but isn't an admin gets its look, not who sees it.
  const isAdmin = useMe().data?.user.role === 'admin';
  const [tab, setTab] = useState<'general' | 'look' | 'access'>(initialTab);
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
      if (!stay) void navigate(`/b/${doc.slug}`);
    },
  });
  const remove = useMutation({
    mutationFn: () => del(`/boards/${board.id}`),
    onSuccess: () => {
      refresh();
      onClose();
      if (!stay) void navigate('/');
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
        {(isAdmin ? (['general', 'look', 'access'] as const) : (['general', 'look'] as const)).map(
          (k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => setTab(k)}
            >
              {t(`board.tabs.${k}`)}
            </button>
          ),
        )}
      </div>
      {tab === 'access' ? (
        <BoardAccessForm boardId={board.id} />
      ) : tab === 'look' ? (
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
          {isAdmin ? (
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
                    <colony-button
                      variant="ghost"
                      size="sm"
                      onClick={() => setConfirmDelete(false)}
                    >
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
          ) : null}
          <ErrorNote error={error} />
        </>
      )}
    </colony-modal>
  );
}

export function NewBoardDialog({ onClose }: { onClose: () => void }) {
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
