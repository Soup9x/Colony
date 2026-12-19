import { useInfiniteQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { get } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { useFormat } from '../../useFormat.js';
import { shortRef } from './UpdateNow.js';

/** GET /updates/history (core/src/updates/installer.ts HistoryEntry). */
interface HistoryEntry {
  id: number;
  time: string;
  by: { type: 'user'; id: string; name: string | null } | { type: 'outside' } | { type: 'system' };
  kind: 'release' | 'source';
  from: string;
  target: string;
  result: 'updated' | 'rolled-back' | 'failed';
  error: string | null;
  backup: string | null;
}
type Page = { items: HistoryEntry[]; next: number | null };

const TONE = { updated: 'up', 'rolled-back': 'degraded', failed: 'down' } as const;

/** Admin → Updates → History: every update, who started it, when, and from what to what. */
export function UpdateHistory({ repo }: { repo: string }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const history = useInfiniteQuery({
    queryKey: ['updates', 'history'],
    initialPageParam: null as number | null,
    queryFn: ({ pageParam }) =>
      get<Page>(`/updates/history${pageParam ? `?before=${pageParam}` : ''}`),
    getNextPageParam: (last) => last.next,
  });
  const items = history.data?.pages.flatMap((p) => p.items) ?? [];

  // A commit or release on GitHub, when Colony knows the repository.
  const ref = (kind: HistoryEntry['kind'], v: string) => {
    const label = shortRef(v);
    if (!repo || !v) return <code>{label || '?'}</code>;
    const href =
      kind === 'source'
        ? /^[0-9a-f]{40}$/.test(v)
          ? `https://github.com/${repo}/commit/${v}`
          : null
        : /^\d+\.\d+\.\d+$/.test(v)
          ? `https://github.com/${repo}/releases/tag/v${v}`
          : null;
    return href ? (
      <a href={href} target="_blank" rel="noopener noreferrer">
        <code>{label}</code>
      </a>
    ) : (
      <code>{label}</code>
    );
  };

  return (
    <colony-card heading={t('updates.history.title')}>
      <div className="colony-stack">
        <ErrorNote error={history.error} />
        {history.data && !items.length ? (
          <p className="colony-muted">{t('updates.history.none')}</p>
        ) : null}
        {items.length ? (
          <div className="table-wrap">
            <table className="data-table update-history">
              <thead>
                <tr>
                  <th>{t('updates.history.when')}</th>
                  <th>{t('updates.history.who')}</th>
                  <th>{t('updates.history.change')}</th>
                  <th>{t('updates.history.result')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((e) => (
                  <tr key={e.id}>
                    <td title={fmt.relative(e.time)}>{fmt.dateTime(e.time)}</td>
                    <td>
                      {e.by.type === 'user'
                        ? (e.by.name ?? t('updates.history.deletedUser'))
                        : t(`updates.history.by.${e.by.type}`)}
                    </td>
                    <td>
                      {ref(e.kind, e.from)} → {ref(e.kind, e.target)}
                    </td>
                    <td>
                      <colony-badge tone={TONE[e.result]}>
                        {t(`updates.history.results.${e.result}`)}
                      </colony-badge>
                      {e.error ? <div className="colony-hint">{e.error}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {history.hasNextPage ? (
          <colony-button
            variant="ghost"
            loading={history.isFetchingNextPage || undefined}
            onClick={() => void history.fetchNextPage()}
          >
            {t('updates.history.more')}
          </colony-button>
        ) : null}
      </div>
    </colony-card>
  );
}
