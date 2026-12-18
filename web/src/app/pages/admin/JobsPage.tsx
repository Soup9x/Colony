import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get, post, type Job } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { useFormat } from '../../useFormat.js';

const STATES = ['queued', 'active', 'retry', 'completed', 'failed', 'cancelled'] as const;
const TONE: Record<Job['state'], 'neutral' | 'accent' | 'up' | 'degraded' | 'down'> = {
  queued: 'neutral',
  active: 'accent',
  retry: 'degraded',
  completed: 'up',
  failed: 'down',
  cancelled: 'neutral',
};

export function JobsPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const [state, setState] = useState<'' | Job['state']>('');
  const jobs = useQuery({
    queryKey: ['jobs', state],
    queryFn: () => get<{ items: Job[] }>(`/jobs?limit=200${state ? `&state=${state}` : ''}`),
    refetchInterval: 3000,
  });
  const cancel = useMutation({
    mutationFn: (id: string) => post(`/jobs/${id}/cancel`),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['jobs'] }),
  });

  return (
    <colony-card heading={t('admin.jobs')}>
      <div className="colony-stack">
        <div className="colony-row">
          <select
            className="colony-select compact"
            value={state}
            aria-label={t('admin.job.filter')}
            onChange={(e) => setState(e.target.value as typeof state)}
          >
            <option value="">{t('admin.job.all')}</option>
            {STATES.map((s) => (
              <option key={s} value={s}>
                {t(`admin.job.states.${s}`)}
              </option>
            ))}
          </select>
        </div>
        <ErrorNote error={jobs.error ?? cancel.error} />
        {jobs.data?.items.length === 0 ? (
          <p className="colony-muted">{t('admin.job.none')}</p>
        ) : null}
        {jobs.data?.items.length ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('admin.job.title')}</th>
                  <th>{t('admin.job.owner')}</th>
                  <th>{t('admin.job.state')}</th>
                  <th>{t('admin.job.created')}</th>
                  <th aria-label={t('admin.job.actions')}></th>
                </tr>
              </thead>
              <tbody>
                {jobs.data.items.map((j) => (
                  <tr key={j.id}>
                    <td>
                      {j.title}
                      {j.state === 'active' && j.progress !== null ? (
                        <colony-meter
                          value={Math.round(j.progress * 100)}
                          max={100}
                          unit="%"
                        ></colony-meter>
                      ) : null}
                      {j.message && j.state !== 'failed' ? (
                        <div className="colony-hint">{j.message}</div>
                      ) : null}
                      {j.error ? <div className="colony-error">{j.error}</div> : null}
                    </td>
                    <td className="colony-muted">{j.owner.replace(/^module:/, '')}</td>
                    <td>
                      <colony-badge tone={TONE[j.state]}>
                        {t(`admin.job.states.${j.state}`)}
                      </colony-badge>
                      {j.attempts > 1 ? (
                        <div className="colony-hint">
                          {t('admin.job.attempts', { n: j.attempts })}
                        </div>
                      ) : null}
                    </td>
                    <td title={fmt.dateTime(j.createdAt)}>{fmt.relative(j.createdAt)}</td>
                    <td className="end">
                      {['queued', 'retry', 'active'].includes(j.state) ? (
                        <colony-button
                          size="sm"
                          variant="ghost"
                          loading={(cancel.isPending && cancel.variables === j.id) || undefined}
                          onClick={() => cancel.mutate(j.id)}
                        >
                          {t('common.cancel')}
                        </colony-button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </colony-card>
  );
}
