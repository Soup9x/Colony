import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { get, put, type BoardAccess, type BoardLevel } from '../api.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { FullPageMessage } from '../components/FullPageMessage.js';
import '../pages/boards.css';

/** Board settings → Access (admins): who sees this board, and who may change it. */
export function BoardAccessForm({ boardId }: { boardId: number }) {
  const queryKey = ['board-access', boardId];
  const access = useQuery({
    queryKey,
    queryFn: () => get<BoardAccess>(`/boards/${boardId}/access`),
    // Read again each time it's opened, then left alone while being filled in.
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  if (!access.data) return <FullPageMessage loading={access.isPending} error={access.error} />;
  return <Form boardId={boardId} saved={access.data} queryKey={queryKey} />;
}

function Form({
  boardId,
  saved,
  queryKey,
}: {
  boardId: number;
  saved: BoardAccess;
  queryKey: unknown[];
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [restricted, setRestricted] = useState(saved.restricted);
  const [levels, setLevels] = useState<Record<string, BoardLevel | null>>(() =>
    Object.fromEntries(saved.users.map((u) => [u.id, u.level])),
  );
  const save = useMutation({
    mutationFn: () =>
      put<BoardAccess>(`/boards/${boardId}/access`, {
        restricted,
        grants: Object.entries(levels).flatMap(([userId, level]) =>
          level ? [{ userId, level }] : [],
        ),
      }),
    onSuccess: (now) => {
      qc.setQueryData(queryKey, now);
      void qc.invalidateQueries({ queryKey: ['boards'] });
      void qc.invalidateQueries({ queryKey: ['board'] });
    },
  });
  const edit = (change: () => void) => {
    save.reset();
    change();
  };
  return (
    <form
      className="colony-stack board-access"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <fieldset className="settings-options">
        <legend>{t('board.access.who')}</legend>
        {([false, true] as const).map((v) => (
          <label className="check" key={String(v)}>
            <input
              type="radio"
              name="board-access"
              checked={restricted === v}
              onChange={() => edit(() => setRestricted(v))}
            />
            <span>
              <strong>{t(v ? 'board.access.picked' : 'board.access.everyone')}</strong>
              <br />
              <span className="colony-muted">
                {t(v ? 'board.access.pickedHint' : 'board.access.everyoneHint')}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      {restricted && saved.public ? (
        <p className="colony-hint" role="note">
          {t('board.access.publicNote')}
        </p>
      ) : null}
      <fieldset className="settings-options">
        <legend>{t('board.access.people')}</legend>
        <p className="colony-muted">{t('board.access.admins')}</p>
        {saved.users.length ? (
          <ul className="access-list">
            {saved.users.map((u) => {
              const level = levels[u.id] ?? null;
              // On a board open to everyone, "can see" is what people have without a grant.
              const value = level === 'edit' ? 'edit' : restricted ? (level ?? 'none') : 'view';
              return (
                <li key={u.id}>
                  <label htmlFor={`access-${u.id}`}>{u.username}</label>
                  <select
                    id={`access-${u.id}`}
                    className="colony-select"
                    value={value}
                    onChange={(e) => {
                      const v = e.target.value;
                      const next =
                        v === 'edit' ? 'edit' : v === 'view' && restricted ? 'view' : null;
                      edit(() => setLevels((l) => ({ ...l, [u.id]: next })));
                    }}
                  >
                    {restricted ? <option value="none">{t('board.access.none')}</option> : null}
                    <option value="view">{t('board.access.view')}</option>
                    <option value="edit">{t('board.access.edit')}</option>
                  </select>
                </li>
              );
            })}
          </ul>
        ) : (
          <p>
            {t('board.access.nobody')} <Link to="/admin/users">{t('board.access.addUsers')}</Link>
          </p>
        )}
        <p className="colony-muted">{t('board.access.editHint')}</p>
      </fieldset>
      <ErrorNote error={save.error} />
      <div className="colony-row">
        <colony-button type="submit" variant="primary" loading={save.isPending || undefined}>
          {t('common.save')}
        </colony-button>
        {save.isSuccess ? (
          <span className="colony-muted" role="status">
            {t('common.saved')}
          </span>
        ) : null}
      </div>
    </form>
  );
}
