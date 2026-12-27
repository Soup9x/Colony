import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  get,
  post,
  type BoardSummary,
  type PlaylistSummary,
  type Screen,
  type WidgetType,
} from '../api.js';
import { BoardPreview } from '../board/BoardPreview.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { Field } from '../components/Field.js';
import { FullPageMessage } from '../components/FullPageMessage.js';
import { IconImg } from '../icons/IconPicker.js';
import { live } from '../live.js';
import type { ScreenCommand } from '../screen.js';
import { useBoardDoc } from './BoardsPage.js';
import './boards.css';
import './remote.css';

/** A screen answers in well under a second. After this long, something is wrong with it. */
export const ANSWER_MS = 5000;

/** Does the screen show what was asked? `before`: the screen when it was asked. */
export function carriedOut(c: ScreenCommand, before: Screen, now: Screen): boolean {
  switch (c.type) {
    case 'show':
      return now.boardId === c.boardId && now.playlist === null;
    case 'play':
      return now.playlist?.id === c.playlistId && !now.playlist.paused;
    case 'pause':
    case 'resume':
      return now.playlist === null || now.playlist.paused === (c.type === 'pause');
    case 'next':
    case 'previous':
      return now.playlist?.position !== before.playlist?.position;
    case 'rename':
      return now.name === c.name;
  }
}

/** `/remote`: choose what a full screen board on another monitor shows. Made for a phone. */
export function RemotePage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const screens = useQuery({
    queryKey: ['screens'],
    queryFn: () => get<{ items: Screen[] }>('/screens'),
    refetchOnWindowFocus: true, // the phone was locked
  });
  useEffect(
    () => live.on('screens', () => void qc.invalidateQueries({ queryKey: ['screens'] })),
    [qc],
  );
  useEffect(() => {
    document.title = `${t('remote.title')} · Colony`;
  }, [t]);

  const [chosen, setChosen] = useState<string | null>(null);
  if (!screens.data) return <FullPageMessage loading={screens.isPending} error={screens.error} />;
  const list = screens.data.items;
  const screen = list.find((s) => s.id === chosen) ?? list[0];

  return (
    <main className="page remote-page">
      <h1>{t('remote.title')}</h1>
      {screen ? (
        <>
          {list.length > 1 ? (
            <div className="remote-screens" role="group" aria-label={t('remote.choose')}>
              {list.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="remote-screen"
                  aria-pressed={s === screen}
                  onClick={() => setChosen(s.id)}
                >
                  <colony-icon name="monitor" size={16}></colony-icon>
                  <ScreenName screen={s} />
                </button>
              ))}
            </div>
          ) : null}
          <Remote key={screen.id} screen={screen} />
        </>
      ) : (
        <div className="remote-none">
          <colony-icon name="monitor" size={32}></colony-icon>
          <h2>{t('remote.noneTitle')}</h2>
          <p className="colony-muted">{t('remote.none')}</p>
        </div>
      )}
    </main>
  );
}

const useBrowserText = (s: Screen) => {
  const { t } = useTranslation();
  return s.browser && s.system
    ? t('signIns.browserOn', { browser: s.browser, system: s.system })
    : (s.browser ?? s.system ?? t('signIns.unknownBrowser'));
};

function ScreenName({ screen }: { screen: Screen }) {
  const browser = useBrowserText(screen);
  return <span>{screen.name || browser}</span>;
}

function Remote({ screen }: { screen: Screen }) {
  const { t } = useTranslation();
  const boards = useQuery({
    queryKey: ['boards'],
    queryFn: () => get<{ items: BoardSummary[] }>('/boards'),
  });
  const playlists = useQuery({
    queryKey: ['playlists'],
    queryFn: () => get<{ items: PlaylistSummary[] }>('/playlists'),
  });
  const widgetTypes = useQuery({
    queryKey: ['widget-types'],
    queryFn: () => get<{ items: WidgetType[] }>('/widgets'),
  });
  const widgets = useMemo(
    () => new Map((widgetTypes.data?.items ?? []).map((w) => [w.key, w])),
    [widgetTypes.data],
  );

  // What was asked and isn't on the screen yet. The screen says what it shows; the remote never
  // assumes it.
  const [asked, setAsked] = useState<{ command: ScreenCommand; before: Screen } | null>(null);
  const [silent, setSilent] = useState(false);
  const send = useMutation({
    mutationFn: (c: ScreenCommand) => post(`/screens/${screen.id}/command`, c),
    onError: () => setAsked(null),
  });
  const tell = (command: ScreenCommand) => {
    setSilent(false);
    setAsked(carriedOut(command, screen, screen) ? null : { command, before: screen });
    send.mutate(command);
  };
  const waiting = asked !== null && !carriedOut(asked.command, asked.before, screen);
  useEffect(() => {
    if (!asked) return;
    if (!waiting) {
      setAsked(null);
      setSilent(false);
      return;
    }
    const timer = setTimeout(() => {
      setAsked(null);
      setSilent(true);
    }, ANSWER_MS);
    return () => clearTimeout(timer);
  }, [asked, waiting]);
  const pending = waiting ? asked.command : null;

  const [renaming, setRenaming] = useState(false);
  const browser = useBrowserText(screen);
  const list = boards.data?.items ?? [];
  const board = list.find((b) => b.id === screen.boardId);
  const playable = (playlists.data?.items ?? []).filter((p) => p.items.length > 0);
  const { playlist } = screen;

  return (
    <>
      <section className="remote-now" aria-label={t('remote.now')}>
        <div className="remote-now-head">
          <div>
            <h2>
              <ScreenName screen={screen} />
            </h2>
            <p className="colony-muted">
              {[
                screen.name ? browser : null,
                `${screen.width} × ${screen.height}`,
                screen.username ? t('remote.signedIn', { name: screen.username }) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          </div>
          <colony-button
            variant="ghost"
            label={t('remote.rename')}
            title={t('remote.rename')}
            onClick={() => setRenaming(true)}
          >
            <colony-icon name="edit" size={16}></colony-icon>
          </colony-button>
        </div>
        <p className="remote-showing" role="status">
          {board ? t('remote.showing', { name: board.name }) : t('remote.showingNone')}
        </p>
        {playlist ? (
          <div className="remote-player">
            <p>
              <strong>{playlist.name}</strong>
              <span className="colony-muted">
                {t(playlist.paused ? 'remote.positionPaused' : 'remote.position', {
                  n: playlist.position + 1,
                  count: playlist.count,
                })}
              </span>
            </p>
            <div className="remote-buttons">
              <PlayerButton
                icon="skip-back"
                label={t('remote.previous')}
                disabled={playlist.count < 2}
                onClick={() => tell({ type: 'previous' })}
              />
              <PlayerButton
                icon={playlist.paused ? 'resume' : 'pause'}
                label={t(playlist.paused ? 'remote.resume' : 'remote.pause')}
                main
                onClick={() => tell({ type: playlist.paused ? 'resume' : 'pause' })}
              />
              <PlayerButton
                icon="skip-forward"
                label={t('remote.next')}
                disabled={playlist.count < 2}
                onClick={() => tell({ type: 'next' })}
              />
            </div>
          </div>
        ) : null}
        <ErrorNote error={send.error} />
        {silent ? (
          <p className="error-note" role="alert">
            <colony-icon name="alert" size={16}></colony-icon>
            <span>{t('remote.silent')}</span>
          </p>
        ) : null}
      </section>

      {playable.length ? (
        <section className="remote-part">
          <h2>{t('remote.playlists')}</h2>
          <ul className="remote-playlists">
            {playable.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className="remote-tile remote-playlist"
                  aria-pressed={playlist?.id === p.id}
                  aria-busy={pending?.type === 'play' && pending.playlistId === p.id}
                  onClick={() => tell({ type: 'play', playlistId: p.id })}
                >
                  <colony-icon name="play" size={20}></colony-icon>
                  <span className="remote-tile-name">{p.name}</span>
                  <span className="colony-muted">
                    {t('remote.boardCount', { count: p.items.length })}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="remote-part">
        <h2>{t('remote.boards')}</h2>
        <ErrorNote error={boards.error} />
        <ul className="remote-boards">
          {list.map((b) => (
            <li key={b.id}>
              <BoardTile
                board={b}
                widgets={widgets}
                on={b.id === screen.boardId}
                pending={pending?.type === 'show' && pending.boardId === b.id}
                onClick={() => tell({ type: 'show', boardId: b.id })}
              />
            </li>
          ))}
        </ul>
      </section>

      {renaming ? (
        <RenameDialog
          name={screen.name}
          placeholder={browser}
          onSave={(name) => {
            tell({ type: 'rename', name });
            setRenaming(false);
          }}
          onClose={() => setRenaming(false)}
        />
      ) : null}
    </>
  );
}

function PlayerButton({
  icon,
  label,
  main,
  disabled,
  onClick,
}: {
  icon: string;
  label: string;
  main?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={`remote-button${main ? ' is-main' : ''}`}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <colony-icon name={icon} size={main ? 28 : 24}></colony-icon>
    </button>
  );
}

function BoardTile({
  board: b,
  widgets,
  on,
  pending,
  onClick,
}: {
  board: BoardSummary;
  widgets: Map<string, WidgetType>;
  on: boolean;
  pending: boolean;
  onClick: () => void;
}) {
  const { doc } = useBoardDoc(b);
  return (
    <button
      type="button"
      className="remote-tile remote-board"
      aria-pressed={on}
      aria-busy={pending}
      onClick={onClick}
    >
      <span className="remote-preview" aria-hidden="true">
        {doc ? <BoardPreview board={doc} widgets={widgets} /> : null}
      </span>
      <span className="remote-board-name">
        <IconImg
          icon={b.icon}
          size={16}
          fallback={<colony-icon name="layout" size={16}></colony-icon>}
        />
        <span className="remote-tile-name">{b.name}</span>
      </span>
    </button>
  );
}

function RenameDialog({
  name: was,
  placeholder,
  onSave,
  onClose,
}: {
  name: string;
  placeholder: string;
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(was);
  return (
    <colony-modal open heading={t('remote.rename')} oncolony-close={onClose}>
      <form
        className="colony-stack"
        onSubmit={(e) => {
          e.preventDefault();
          onSave(name.trim());
        }}
      >
        <Field
          label={t('board.name')}
          value={name}
          placeholder={placeholder}
          maxLength={60}
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        <p className="colony-muted">{t('remote.renameHint')}</p>
        <div className="colony-row">
          <colony-button type="submit" variant="primary">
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
