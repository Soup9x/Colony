import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { del, get, post, type SessionItem } from '../../api.js';
import { BrowserName } from '../../components/BrowserName.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { useFormat } from '../../useFormat.js';

/** The browsers signed in: yours, or (`all`, admins) everyone's. */
export function SessionsCard({ all = false }: { all?: boolean }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['sessions', all],
    queryFn: () => get<{ items: SessionItem[] }>(`/auth/sessions${all ? '?all=1' : ''}`),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['sessions'] });
    void qc.invalidateQueries({ queryKey: ['sign-ins'] });
  };
  const end = useMutation({
    mutationFn: (id: string) => del(`/auth/sessions/${id}`),
    onSettled: refresh,
  });
  const endOthers = useMutation({
    mutationFn: () => post('/auth/sessions/end-others'),
    onSettled: refresh,
  });
  const items = list.data?.items ?? [];
  return (
    <colony-card heading={t(all ? 'sessions.titleAll' : 'sessions.title')}>
      <div className="colony-stack">
        <ul className="session-list">
          {items.map((s) => (
            <li key={s.id} className="colony-row" data-session={s.current ? 'current' : 'other'}>
              <span className="grow">
                <strong>
                  {all ? `${s.username} · ` : null}
                  <BrowserName userAgent={s.userAgent} />
                </strong>{' '}
                {s.current ? (
                  <colony-badge tone="accent">{t('sessions.current')}</colony-badge>
                ) : null}
                {s.pending ? <colony-badge>{t('sessions.pending')}</colony-badge> : null}
                <br />
                <span className="colony-muted">
                  {t('sessions.detail', {
                    address: s.ip ?? t('signIns.unknownAddress'),
                    since: fmt.dateTime(s.createdAt),
                    seen: fmt.relative(s.lastSeenAt),
                  })}
                </span>
              </span>
              {s.current ? null : (
                <colony-button
                  size="sm"
                  variant="ghost"
                  loading={(end.isPending && end.variables === s.id) || undefined}
                  onClick={() => end.mutate(s.id)}
                >
                  {t('sessions.end')}
                </colony-button>
              )}
            </li>
          ))}
        </ul>
        <ErrorNote error={list.error ?? end.error ?? endOthers.error} />
        {!all && items.length > 1 ? (
          <div className="colony-row">
            <colony-button
              loading={endOthers.isPending || undefined}
              onClick={() => endOthers.mutate()}
            >
              {t('sessions.endOthers')}
            </colony-button>
          </div>
        ) : null}
      </div>
    </colony-card>
  );
}
