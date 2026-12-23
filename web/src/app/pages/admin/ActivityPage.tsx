import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get, type ActivityItem } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { useFormat } from '../../useFormat.js';

type Page = { items: ActivityItem[]; next: number | null };

export function ActivityPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [result, setResult] = useState<'' | ActivityItem['result']>('');
  // Search as you type, without a request per keystroke.
  useEffect(() => {
    const h = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(h);
  }, [text]);

  const activity = useInfiniteQuery({
    queryKey: ['activity', q, result],
    initialPageParam: null as number | null,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: '50' });
      if (q) p.set('q', q);
      if (result) p.set('result', result);
      if (pageParam) p.set('before', String(pageParam));
      return get<Page>(`/activity?${p.toString()}`);
    },
    getNextPageParam: (last) => last.next,
  });
  const items = activity.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <colony-card heading={t('admin.activity')}>
      <div className="colony-stack">
        <div className="colony-row">
          <input
            className="colony-input grow"
            type="search"
            placeholder={t('admin.act.search')}
            aria-label={t('admin.act.search')}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <select
            className="colony-select compact"
            value={result}
            aria-label={t('admin.act.result')}
            onChange={(e) => setResult(e.target.value as typeof result)}
          >
            <option value="">{t('admin.act.allResults')}</option>
            <option value="ok">{t('admin.act.results.ok')}</option>
            <option value="error">{t('admin.act.results.error')}</option>
            <option value="denied">{t('admin.act.results.denied')}</option>
          </select>
        </div>
        <ErrorNote error={activity.error} />
        {activity.data && items.length === 0 ? (
          <p className="colony-muted">{t('admin.act.none')}</p>
        ) : null}
        {items.length ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('admin.act.time')}</th>
                  <th>{t('admin.act.who')}</th>
                  <th>{t('admin.act.what')}</th>
                  <th>{t('admin.act.subject')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((a) => (
                  <tr key={a.id}>
                    <td title={fmt.dateTime(a.time)}>{fmt.relative(a.time)}</td>
                    <td>
                      <span className="colony-muted">
                        {t(`admin.act.actors.${a.actorType}`, { defaultValue: a.actorType })}
                      </span>{' '}
                      {a.actorId && a.actorType !== 'user' ? a.actorId : null}
                    </td>
                    <td>
                      <code>{a.action}</code>{' '}
                      {a.result !== 'ok' ? (
                        <colony-badge tone={a.result === 'error' ? 'down' : 'degraded'}>
                          {t(`admin.act.results.${a.result}`)}
                        </colony-badge>
                      ) : null}
                      <Details details={a.details} />
                    </td>
                    <td className="colony-muted">{a.subject}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {activity.hasNextPage ? (
          <colony-button
            variant="ghost"
            loading={activity.isFetchingNextPage || undefined}
            onClick={() => void activity.fetchNextPage()}
          >
            {t('admin.act.more')}
          </colony-button>
        ) : null}
      </div>
    </colony-card>
  );
}

function Details({ details }: { details: Record<string, unknown> }) {
  // Too long to read here; Sign-ins shows it as "Firefox on Windows".
  const entries = Object.entries(details ?? {}).filter(([k, v]) => k !== 'userAgent' && v !== null);
  if (!entries.length) return null;
  return (
    <div className="colony-hint activity-details">
      {entries.slice(0, 6).map(([k, v]) => (
        <span key={k}>
          {k}: {typeof v === 'string' ? v : JSON.stringify(v)}
        </span>
      ))}
    </div>
  );
}
