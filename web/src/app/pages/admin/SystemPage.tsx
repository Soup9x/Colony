import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get, patch, type Status } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field } from '../../components/Field.js';
import { useFormat } from '../../useFormat.js';

interface SystemInfo {
  version: string;
  startedAt: string;
  safeMode: boolean;
  metrics: Partial<Record<string, number>>;
  modules: { total: number; running: number; failed: number };
  firingAlerts: number;
  failingChannels: number;
  backup: { state: Status; reason: string | null; last: { at: string; ok: boolean } | null };
  heartbeat: Heartbeat;
}

interface Heartbeat {
  configured: boolean;
  intervalSec: number;
  lastAt: string | null;
  ok: boolean | null;
  error: string | null;
}

/** Charted metrics; byte counts are shown in MB. */
const CHARTS = [
  { key: 'core.memory_rss_bytes', unit: ' MB', scale: 1e-6 },
  { key: 'core.events_per_min', unit: '', scale: 1 },
  { key: 'core.event_loop_p99_ms', unit: ' ms', scale: 1 },
  { key: 'core.db_size_bytes', unit: ' MB', scale: 1e-6 },
] as const;

/** Admin → System: how Colony itself is doing, and its outbound heartbeat. */
export function SystemPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const info = useQuery({
    queryKey: ['system'],
    queryFn: () => get<SystemInfo>('/system'),
    refetchInterval: 60_000,
  });
  const d = info.data;
  const m = d?.metrics ?? {};
  const num = (k: string) => m[k];

  return (
    <div className="colony-stack">
      <h2>{t('system.title')}</h2>
      <p className="colony-muted">{t('system.intro')}</p>
      <ErrorNote error={info.error} />
      {d ? (
        <>
          <div className="stat-grid">
            <colony-card>
              <colony-stat
                label={t('system.uptime')}
                value={fmt.duration(Date.now() - Date.parse(d.startedAt))}
              ></colony-stat>
            </colony-card>
            <colony-card>
              <colony-stat
                label={t('system.modules')}
                value={`${d.modules.running}/${d.modules.total}`}
                hint={
                  d.modules.failed ? t('system.modulesFailed', { count: d.modules.failed }) : ''
                }
                status={d.modules.failed ? 'down' : 'up'}
              ></colony-stat>
            </colony-card>
            <colony-card>
              <colony-stat
                label={t('system.alerts')}
                value={String(d.firingAlerts)}
                status={d.firingAlerts ? 'down' : 'up'}
              ></colony-stat>
            </colony-card>
            <colony-card>
              <colony-stat
                label={t('system.backups')}
                value={t(`status.${d.backup.state}`)}
                hint={
                  d.backup.last
                    ? t('system.backupLast', { when: fmt.relative(d.backup.last.at) })
                    : (d.backup.reason ?? '')
                }
                status={d.backup.state}
              ></colony-stat>
            </colony-card>
            <colony-card>
              <colony-stat
                label={t('system.channels')}
                value={
                  d.failingChannels
                    ? t('system.failing', { count: d.failingChannels })
                    : t('system.ok')
                }
                status={d.failingChannels ? 'degraded' : 'up'}
              ></colony-stat>
            </colony-card>
            <colony-card>
              <colony-stat
                label={t('system.memory')}
                value={
                  num('core.memory_rss_bytes') !== undefined
                    ? fmt.bytes(num('core.memory_rss_bytes')!)
                    : '—'
                }
              ></colony-stat>
            </colony-card>
            <colony-card>
              <colony-stat
                label={t('system.database')}
                value={
                  num('core.db_size_bytes') !== undefined
                    ? fmt.bytes(num('core.db_size_bytes')!)
                    : '—'
                }
              ></colony-stat>
            </colony-card>
            <colony-card>
              <colony-stat
                label={t('system.clients')}
                value={String(num('core.ws_clients') ?? '—')}
                hint={t('system.jobsWaiting', { count: num('core.jobs_waiting') ?? 0 })}
              ></colony-stat>
            </colony-card>
          </div>
          {!Object.keys(m).length ? (
            <p className="colony-muted">{t('system.firstMinute')}</p>
          ) : null}
          <div className="chart-grid">
            {CHARTS.map((c) => (
              <MetricChart key={c.key} metric={c.key} unit={c.unit} scale={c.scale} />
            ))}
          </div>
          <HeartbeatForm heartbeat={d.heartbeat} />
        </>
      ) : null}
    </div>
  );
}

function MetricChart({ metric, unit, scale }: { metric: string; unit: string; scale: number }) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ['metric', 'core', metric],
    queryFn: () =>
      get<{ points: { time: string; value: number }[] }>(
        `/metrics?key=${metric}&module=core&from=${encodeURIComponent(
          new Date(Date.now() - 24 * 3_600_000).toISOString(),
        )}`,
      ),
    refetchInterval: 60_000,
  });
  const points = q.data?.points ?? [];
  const label = t(`system.charts.${metric.replace('core.', '')}`);
  return (
    <colony-card heading={label}>
      {points.length > 1 ? (
        <colony-chart
          height={140}
          data={{
            x: points.map((p) => Date.parse(p.time) / 1000),
            series: [
              {
                label,
                values: points.map((p) => Math.round(p.value * scale * 10) / 10),
                ...(unit ? { unit } : {}),
              },
            ],
          }}
        ></colony-chart>
      ) : (
        <p className="colony-muted">{t('system.noData')}</p>
      )}
    </colony-card>
  );
}

function HeartbeatForm({ heartbeat }: { heartbeat: Heartbeat }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const [url, setUrl] = useState('');
  const [interval, setIntervalSec] = useState(String(heartbeat.intervalSec));
  const save = useMutation({
    mutationFn: (body: { url?: string | null; intervalSec?: number }) =>
      patch<Heartbeat>('/system/heartbeat', body),
    onSuccess: () => {
      setUrl('');
      void qc.invalidateQueries({ queryKey: ['system'] });
    },
  });
  return (
    <form
      className="colony-stack schema-fieldset"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate({ ...(url.trim() ? { url: url.trim() } : {}), intervalSec: Number(interval) });
      }}
    >
      <h3>{t('system.heartbeat')}</h3>
      <p className="colony-muted">{t('system.heartbeatIntro')}</p>
      {heartbeat.configured ? (
        <p>
          {heartbeat.lastAt ? (
            <colony-status
              state={heartbeat.ok ? 'up' : 'down'}
              label={
                heartbeat.ok
                  ? t('system.pingOk', { when: fmt.relative(heartbeat.lastAt) })
                  : t('system.pingFailed')
              }
              reason={heartbeat.error ?? ''}
            ></colony-status>
          ) : (
            <span className="colony-muted">{t('system.pingWaiting')}</span>
          )}
          {heartbeat.error ? <span className="colony-muted"> {heartbeat.error}</span> : null}
        </p>
      ) : null}
      <div className="field-pair">
        <Field
          label={t('system.heartbeatUrl')}
          type="password"
          autoComplete="off"
          value={url}
          placeholder={
            heartbeat.configured ? t('schemaForm.secretStored') : 'https://hc-ping.com/…'
          }
          hint={t('system.heartbeatUrlHint')}
          onChange={(e) => setUrl(e.target.value)}
        />
        <Field
          label={t('system.heartbeatInterval')}
          type="number"
          min={30}
          max={3600}
          value={interval}
          onChange={(e) => setIntervalSec(e.target.value)}
        />
      </div>
      <ErrorNote error={save.error} />
      <div className="colony-row">
        <colony-button type="submit" variant="primary" loading={save.isPending || undefined}>
          {t('common.save')}
        </colony-button>
        {heartbeat.configured ? (
          <colony-button variant="ghost" onClick={() => save.mutate({ url: null })}>
            {t('system.heartbeatRemove')}
          </colony-button>
        ) : null}
      </div>
    </form>
  );
}
