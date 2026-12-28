import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { del, post, put, type BoardSummary, type Playlist } from '../api.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { Field } from '../components/Field.js';
import { Menu } from '../components/Menu.js';
import { fillScreen } from '../fullScreen.js';
import { moved, playlistsQuery, playPath, timeLabel, TIMES } from './playlist.js';

type Dialog = null | { kind: 'edit'; playlist: Playlist | null } | { kind: 'delete'; id: number };

/** On the Boards page: the playlists, to play, and for admins to make and change. */
export function Playlists({ boards, isAdmin }: { boards: BoardSummary[]; isAdmin: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const lists = useQuery(playlistsQuery);
  const [dialog, setDialog] = useState<Dialog>(null);
  const remove = useMutation({
    mutationFn: (id: number) => del(`/playlists/${id}`),
    onSuccess: () => {
      setDialog(null);
      void qc.invalidateQueries({ queryKey: playlistsQuery.queryKey });
    },
  });
  const items = lists.data?.items ?? [];
  const names = new Map(boards.map((b) => [b.id, b.name]));
  const doomed = dialog?.kind === 'delete' ? items.find((p) => p.id === dialog.id) : undefined;
  // With one board there's nothing to take turns with.
  const canMake = isAdmin && boards.length > 1;
  if (!items.length && !canMake && !lists.error) return null;

  return (
    <section className="playlists" aria-labelledby="playlists-title">
      <div className="colony-row boards-head">
        <h2 id="playlists-title">{t('playlist.title')}</h2>
        {canMake ? (
          <colony-button size="sm" onClick={() => setDialog({ kind: 'edit', playlist: null })}>
            <colony-icon name="plus" size={14}></colony-icon>
            {t('playlist.new')}
          </colony-button>
        ) : null}
      </div>
      <ErrorNote error={lists.error} />
      {items.length ? (
        <ul className="playlist-list">
          {items.map((p) => (
            <li key={p.id} data-playlist={p.id}>
              <colony-button
                variant="primary"
                size="sm"
                label={t('playlist.playName', { name: p.name })}
                disabled={p.items.length === 0 || undefined}
                onClick={() => {
                  fillScreen(); // browsers allow it only right in the click
                  void navigate(playPath(p.id));
                }}
              >
                <colony-icon name="play" size={14}></colony-icon>
                {t('playlist.play')}
              </colony-button>
              <div className="playlist-what">
                <h3>{p.name}</h3>
                <p className="colony-muted">
                  {p.items
                    .filter((i) => names.has(i.boardId))
                    .map((i) =>
                      t('playlist.entry', {
                        board: names.get(i.boardId),
                        time: timeLabel(t, i.seconds),
                      }),
                    )
                    .join(' · ') || t('playlist.noBoards')}
                </p>
              </div>
              {isAdmin ? (
                <Menu
                  label={t('board.overview.more', { name: p.name })}
                  items={[
                    {
                      label: t('playlist.edit'),
                      icon: 'edit',
                      onSelect: () => setDialog({ kind: 'edit', playlist: p }),
                    },
                    {
                      label: t('playlist.delete'),
                      icon: 'trash',
                      danger: true,
                      onSelect: () => {
                        remove.reset();
                        setDialog({ kind: 'delete', id: p.id });
                      },
                    },
                  ]}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : lists.data ? (
        <p className="colony-muted">{t('playlist.none')}</p>
      ) : null}
      {dialog?.kind === 'edit' ? (
        <PlaylistDialog
          playlist={dialog.playlist}
          boards={boards}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {doomed ? (
        <colony-modal open heading={t('playlist.delete')} oncolony-close={() => setDialog(null)}>
          <p>{t('playlist.deleteConfirm', { name: doomed.name })}</p>
          <ErrorNote error={remove.error} />
          <div slot="footer" className="colony-row">
            <colony-button
              variant="danger"
              loading={remove.isPending || undefined}
              onClick={() => remove.mutate(doomed.id)}
            >
              {t('playlist.delete')}
            </colony-button>
            <colony-button variant="ghost" onClick={() => setDialog(null)}>
              {t('common.cancel')}
            </colony-button>
          </div>
        </colony-modal>
      ) : null}
    </section>
  );
}

interface Row {
  /** React's key: the same board can be in the list twice. */
  key: number;
  boardId: number;
  seconds: number;
}
const DEFAULT_SECONDS = 30;

function PlaylistDialog({
  playlist,
  boards,
  onClose,
}: {
  playlist: Playlist | null;
  boards: BoardSummary[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const lastKey = useRef(0);
  const row = (boardId: number, seconds: number): Row => ({
    key: ++lastKey.current,
    boardId,
    seconds,
  });
  const [name, setName] = useState(playlist?.name ?? '');
  const [rows, setRows] = useState<Row[]>(() =>
    playlist
      ? playlist.items
          .filter((i) => boards.some((b) => b.id === i.boardId))
          .map((i) => row(i.boardId, i.seconds))
      : boards.slice(0, 2).map((b) => row(b.id, DEFAULT_SECONDS)),
  );
  const change = (key: number, patch: Partial<Row>) =>
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const add = () => {
    const unused = boards.find((b) => !rows.some((r) => r.boardId === b.id)) ?? boards[0]!;
    setRows([...rows, row(unused.id, rows.at(-1)?.seconds ?? DEFAULT_SECONDS)]);
  };
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(),
        items: rows.map(({ boardId, seconds }) => ({ boardId, seconds })),
      };
      return playlist
        ? put<Playlist>(`/playlists/${playlist.id}`, body)
        : post<Playlist>('/playlists', body);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: playlistsQuery.queryKey });
      onClose();
    },
  });
  const ready = name.trim() !== '' && rows.length > 0;

  return (
    <colony-modal
      open
      heading={playlist ? t('playlist.editTitle', { name: playlist.name }) : t('playlist.new')}
      oncolony-close={onClose}
    >
      <form
        className="colony-stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !save.isPending) save.mutate();
        }}
      >
        <Field
          label={t('board.name')}
          value={name}
          maxLength={60}
          autoFocus={playlist === null}
          onChange={(e) => setName(e.target.value)}
        />
        <fieldset className="settings-options">
          <legend>{t('playlist.order')}</legend>
          <ol className="playlist-rows">
            {rows.map((r, i) => {
              const where = { n: i + 1 };
              return (
                <li key={r.key}>
                  <select
                    className="colony-select"
                    aria-label={t('playlist.boardN', where)}
                    value={r.boardId}
                    onChange={(e) => change(r.key, { boardId: Number(e.target.value) })}
                  >
                    {boards.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  <select
                    className="colony-select"
                    aria-label={t('playlist.timeN', where)}
                    value={r.seconds}
                    onChange={(e) => change(r.key, { seconds: Number(e.target.value) })}
                  >
                    {[...new Set([...TIMES, r.seconds])]
                      .sort((a, b) => a - b)
                      .map((s) => (
                        <option key={s} value={s}>
                          {timeLabel(t, s)}
                        </option>
                      ))}
                  </select>
                  <span className="playlist-row-tools">
                    <colony-button
                      variant="ghost"
                      size="sm"
                      label={t('playlist.up', where)}
                      title={t('playlist.up', where)}
                      disabled={i === 0 || undefined}
                      onClick={() => setRows(moved(rows, i, i - 1))}
                    >
                      <colony-icon name="chevron-up" size={14}></colony-icon>
                    </colony-button>
                    <colony-button
                      variant="ghost"
                      size="sm"
                      label={t('playlist.down', where)}
                      title={t('playlist.down', where)}
                      disabled={i === rows.length - 1 || undefined}
                      onClick={() => setRows(moved(rows, i, i + 1))}
                    >
                      <colony-icon name="chevron-down" size={14}></colony-icon>
                    </colony-button>
                    <colony-button
                      variant="ghost"
                      size="sm"
                      label={t('playlist.remove', where)}
                      title={t('playlist.remove', where)}
                      onClick={() => setRows(rows.filter((x) => x.key !== r.key))}
                    >
                      <colony-icon name="x" size={14}></colony-icon>
                    </colony-button>
                  </span>
                </li>
              );
            })}
          </ol>
          <div className="colony-row">
            <colony-button
              variant="ghost"
              size="sm"
              disabled={rows.length >= 50 || undefined}
              onClick={add}
            >
              <colony-icon name="plus" size={14}></colony-icon>
              {t('playlist.add')}
            </colony-button>
          </div>
        </fieldset>
        <p className="colony-muted">{t('playlist.hint')}</p>
        <ErrorNote error={save.error} />
        <div className="colony-row">
          <colony-button
            type="submit"
            variant="primary"
            disabled={!ready || undefined}
            loading={save.isPending || undefined}
          >
            {t('common.save')}
          </colony-button>
          <colony-button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </colony-button>
        </div>
      </form>
    </colony-modal>
  );
}
