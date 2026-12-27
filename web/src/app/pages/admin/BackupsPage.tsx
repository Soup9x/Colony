import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { del, get, patch, post, upload, type Status } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field, SelectField } from '../../components/Field.js';
import { useFormat } from '../../useFormat.js';

interface Backup {
  id: string;
  kind: 'pre-update' | 'manual' | 'scheduled';
  createdAt: string;
  coreVersion: string;
  label: string;
  size: number;
}

interface BackupSettings {
  backupSchedule: 'off' | 'daily' | 'weekly';
  backupHour: number;
  backupKeep: number;
  backupCopyDir: string | null;
  timezone: string;
}

interface BackupsResponse {
  items: Backup[];
  pendingRestore: string | null;
  last: { at: string; ok: boolean; kind: string; id?: string; error?: string } | null;
  settings: BackupSettings;
  status: { state: Status; reason: string | null };
}

/** Admin → Backups: schedule, list, back up now, restore. */
export function BackupsPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const [waiting, setWaiting] = useState(false);
  const data = useQuery({
    queryKey: ['backups'],
    queryFn: () => get<BackupsResponse>('/backups'),
    refetchInterval: waiting ? 2000 : false,
  });
  const status = { data: data.data?.status };
  const [restoring, setRestoring] = useState<Backup | null>(null);
  const [removing, setRemoving] = useState<Backup | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['backups'] });
  };
  // "Back up now" is a job: done when the last result changes (ok or failed).
  const lastAt = data.data?.last?.at ?? null;
  const [startLast, setStartLast] = useState<string | null>(null);
  useEffect(() => {
    if (waiting && lastAt !== startLast) setWaiting(false);
  }, [waiting, lastAt, startLast]);
  const now = useMutation({
    mutationFn: () => post<{ jobId: string }>('/backups'),
    onSuccess: () => {
      setStartLast(lastAt);
      setWaiting(true);
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => del(`/backups/${id}`),
    onSuccess: () => {
      setRemoving(null);
      refresh();
    },
  });

  return (
    <div className="colony-stack">
      <div className="colony-row page-head">
        <h2>{t('backups.title')}</h2>
        <colony-button
          variant="primary"
          size="sm"
          loading={now.isPending || waiting || undefined}
          onClick={() => now.mutate()}
        >
          {t('backups.now')}
        </colony-button>
      </div>
      <p className="colony-muted">{t('backups.intro')}</p>
      {status.data ? (
        <p>
          <colony-status
            state={status.data.state}
            label={t(`status.${status.data.state}`)}
            reason={status.data.reason ?? ''}
          ></colony-status>{' '}
          <span className="colony-muted">
            {status.data.reason}
            {data.data?.items[0]
              ? ` ${t('backups.newest', { when: fmt.relative(data.data.items[0].createdAt) })}`
              : ''}
          </span>
        </p>
      ) : null}
      {waiting ? (
        <p className="colony-muted" role="status">
          {t('backups.running')}
        </p>
      ) : null}
      {data.data?.pendingRestore ? (
        <div className="error-note" role="alert">
          <colony-icon name="alert" size={16}></colony-icon>
          <span>{t('backups.pending', { id: data.data.pendingRestore })}</span>
        </div>
      ) : null}
      <ErrorNote error={data.error ?? now.error} />
      {data.data ? <ScheduleForm settings={data.data.settings} onSaved={refresh} /> : null}

      <h2>{t('backups.listTitle')}</h2>
      {data.data?.items.length ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('backups.when')}</th>
                <th>{t('backups.kind')}</th>
                <th>{t('backups.version')}</th>
                <th>{t('backups.size')}</th>
                <th className="end">{t('notifications.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {data.data.items.map((b) => (
                <tr key={b.id} data-backup={b.id}>
                  <td>
                    <strong>{fmt.dateTime(b.createdAt)}</strong>
                    {b.label ? <div className="colony-muted">{b.label}</div> : null}
                  </td>
                  <td>{t(`backups.kinds.${b.kind}`)}</td>
                  <td>{b.coreVersion}</td>
                  <td>{fmt.bytes(b.size)}</td>
                  <td className="end">
                    <div className="colony-row row-end">
                      <colony-button size="sm" variant="ghost" onClick={() => setRestoring(b)}>
                        {t('backups.restore')}
                      </colony-button>
                      <colony-button
                        size="sm"
                        variant="ghost"
                        label={t('backups.deleteNamed', { when: fmt.dateTime(b.createdAt) })}
                        onClick={() => setRemoving(b)}
                      >
                        <colony-icon name="trash" size={14}></colony-icon>
                      </colony-button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : data.data ? (
        <p className="colony-muted">{t('backups.none')}</p>
      ) : null}

      <ConfigSection />

      {restoring ? <RestoreDialog backup={restoring} onClose={() => setRestoring(null)} /> : null}
      {removing ? (
        <colony-modal
          open
          heading={t('backups.deleteTitle', { when: fmt.dateTime(removing.createdAt) })}
          oncolony-close={() => setRemoving(null)}
        >
          <p>{t('backups.deleteBody')}</p>
          <ErrorNote error={remove.error} />
          <div slot="footer" className="colony-row">
            <colony-button variant="ghost" onClick={() => setRemoving(null)}>
              {t('common.cancel')}
            </colony-button>
            <colony-button
              variant="danger"
              loading={remove.isPending || undefined}
              onClick={() => remove.mutate(removing.id)}
            >
              {t('backups.delete')}
            </colony-button>
          </div>
        </colony-modal>
      ) : null}
    </div>
  );
}

function ScheduleForm({ settings, onSaved }: { settings: BackupSettings; onSaved: () => void }) {
  const { t } = useTranslation();
  const [schedule, setSchedule] = useState(settings.backupSchedule);
  const [hour, setHour] = useState(String(settings.backupHour));
  const [keep, setKeep] = useState(String(settings.backupKeep));
  const [copyDir, setCopyDir] = useState(settings.backupCopyDir ?? '');
  const save = useMutation({
    mutationFn: () =>
      patch('/backups/settings', {
        backupSchedule: schedule,
        backupHour: Number(hour),
        backupKeep: Number(keep),
        backupCopyDir: copyDir.trim() || null,
      }),
    onSuccess: onSaved,
  });
  return (
    <form
      className="colony-stack schema-fieldset"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="field-pair">
        <SelectField
          label={t('backups.schedule')}
          value={schedule}
          onChange={(v) => setSchedule(v as BackupSettings['backupSchedule'])}
          options={(['daily', 'weekly', 'off'] as const).map((v) => ({
            value: v,
            label: t(`backups.schedules.${v}`),
          }))}
        />
        <SelectField
          label={t('backups.hour')}
          value={hour}
          onChange={setHour}
          hint={t('backups.hourHint', { tz: settings.timezone })}
          options={Array.from({ length: 24 }, (_, h) => ({
            value: String(h),
            label: `${String(h).padStart(2, '0')}:00`,
          }))}
        />
      </div>
      <Field
        label={t('backups.keep')}
        type="number"
        min={1}
        max={90}
        value={keep}
        hint={t('backups.keepHint')}
        onChange={(e) => setKeep(e.target.value)}
      />
      <Field
        label={t('backups.copyDir')}
        value={copyDir}
        placeholder="/backups"
        hint={t('backups.copyDirHint')}
        onChange={(e) => setCopyDir(e.target.value)}
      />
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

function RestoreDialog({ backup, onClose }: { backup: Backup; onClose: () => void }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const [password, setPassword] = useState('');
  const [phase, setPhase] = useState<'ask' | 'restarting' | 'back'>('ask');
  const restore = useMutation({
    mutationFn: () => post(`/backups/${backup.id}/restore`, { password }),
    onSuccess: () => setPhase('restarting'),
  });
  // Wait for Colony to go away and come back, then reload into the restored state.
  useEffect(() => {
    if (phase !== 'restarting') return;
    let gone = false;
    const timer = setInterval(() => {
      void fetch('/readyz', { cache: 'no-store' })
        .then((r) => {
          if (!r.ok) gone = true;
          else if (gone) setPhase('back');
        })
        .catch(() => (gone = true));
    }, 2000);
    return () => clearInterval(timer);
  }, [phase]);
  useEffect(() => {
    if (phase === 'back') window.location.assign('/admin/backups');
  }, [phase]);

  return (
    <colony-modal
      open
      heading={t('backups.restoreTitle', { when: fmt.dateTime(backup.createdAt) })}
      oncolony-close={phase === 'ask' ? onClose : undefined}
    >
      {phase === 'ask' ? (
        <form
          className="colony-stack"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            restore.mutate();
          }}
        >
          <p>{t('backups.restoreBody', { version: backup.coreVersion })}</p>
          <p className="colony-muted">{t('backups.restoreSafety')}</p>
          <Field
            label={t('backups.password')}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <ErrorNote error={restore.error} />
          <div className="colony-row">
            <colony-button
              type="submit"
              variant="danger"
              disabled={!password || undefined}
              loading={restore.isPending || undefined}
            >
              {t('backups.restoreAction')}
            </colony-button>
            <colony-button variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </colony-button>
          </div>
        </form>
      ) : (
        <p role="status">{t('backups.restarting')}</p>
      )}
    </colony-modal>
  );
}

interface ImportStep {
  kind: 'appearance' | 'theme' | 'device' | 'integration' | 'module' | 'board' | 'playlist';
  name: string;
  action: 'create' | 'update' | 'skip' | 'error';
  note?: string;
}

const STEP_TONE = { create: 'up', update: 'accent', skip: 'neutral', error: 'down' } as const;

/** Configuration as YAML: export, then preview and apply an import (no secrets either way). */
function ConfigSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<{ applied: boolean; steps: ImportStep[] } | null>(null);
  const run = useMutation({
    mutationFn: ({ file, apply }: { file: File; apply: boolean }) =>
      upload<{ applied: boolean; steps: ImportStep[] }>(
        `/import?apply=${apply ? 1 : 0}`,
        file,
        'application/yaml',
      ),
    onSuccess: (r) => {
      setResult(r);
      if (r.applied) void qc.invalidateQueries();
    },
  });
  return (
    <section className="colony-stack" aria-labelledby="config-title">
      <h2 id="config-title">{t('config.title')}</h2>
      <p className="colony-muted">{t('config.intro')}</p>
      <div>
        {/* The response is an attachment, so the page stays put and the file downloads. */}
        <colony-button size="sm" onClick={() => window.location.assign('/api/v1/export')}>
          <colony-icon name="download" size={14}></colony-icon>
          {t('config.export')}
        </colony-button>
      </div>
      <div className="colony-row">
        <colony-button
          size="sm"
          loading={(run.isPending && run.variables?.apply === false) || undefined}
          onClick={() => fileInput.current?.click()}
        >
          {t('config.importFile')}
        </colony-button>
        <input
          ref={fileInput}
          type="file"
          hidden
          accept=".yaml,.yml,application/yaml,text/yaml"
          aria-label={t('config.importFile')}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            setResult(null);
            run.mutate({ file: f, apply: false });
          }}
        />
        {result && !result.applied ? (
          <colony-button
            size="sm"
            variant="primary"
            loading={(run.isPending && run.variables?.apply === true) || undefined}
            onClick={() => run.mutate({ file: run.variables!.file, apply: true })}
          >
            {t('config.apply', { name: run.variables?.file.name ?? '' })}
          </colony-button>
        ) : null}
      </div>
      <span className="colony-hint">{t('config.importHint')}</span>
      <ErrorNote error={run.error} />
      {result ? (
        <div className="colony-stack" role="status">
          <strong>{result.applied ? t('config.applied') : t('config.previewTitle')}</strong>
          <div className="table-wrap">
            <table className="data-table" data-import>
              <thead>
                <tr>
                  <th>{t('config.what')}</th>
                  <th>{t('config.name')}</th>
                  <th>{t('config.result')}</th>
                </tr>
              </thead>
              <tbody>
                {result.steps.map((s, i) => (
                  <tr key={i}>
                    <td>{t(`config.kinds.${s.kind}`)}</td>
                    <td>{s.name}</td>
                    <td>
                      <colony-badge tone={STEP_TONE[s.action]}>
                        {t(`config.actions.${s.action}`)}
                      </colony-badge>
                      {s.note ? <div className="colony-muted">{s.note}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
}
