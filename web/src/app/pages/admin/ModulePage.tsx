import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { del, get, post, put, type LookupHit, type ModuleLog, type ModuleView } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import {
  SchemaForm,
  serverFormErrors,
  validateForm,
  withDefaults,
  type FormErrors,
} from '../../components/SchemaForm.js';
import { useFormat } from '../../useFormat.js';
import { ModuleStateBadge } from './ModulesPage.js';
import { ApprovalModal, PermissionList, useModuleMutation } from './modules-common.js';

type Confirm = 'disable' | 'rollback' | 'uninstall' | null;

export function ModulePage() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const fmt = useFormat();
  const mod = useQuery({
    queryKey: ['module', id],
    queryFn: () => get<ModuleView>(`/modules/${id}`),
    refetchInterval: 5000,
  });
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [exportData, setExportData] = useState(true);
  const [review, setReview] = useState(false);

  const op = useModuleMutation((name: 'enable' | 'disable' | 'restart' | 'rollback') =>
    post<ModuleView>(`/modules/${id}/${name}`),
  );
  const uninstall = useModuleMutation(() =>
    del<{ exportDir: string | null }>(`/modules/${id}?export=${exportData ? 1 : 0}`),
  );

  if (!mod.data) return <ErrorNote error={mod.error} />;
  const m = mod.data;
  const pending = m.state === 'pending_approval' || m.pendingVersion !== null;

  return (
    <div className="colony-stack">
      <Link to="/admin/modules" className="back-link">
        <colony-icon name="arrow-left" size={14}></colony-icon>
        {t('admin.modules')}
      </Link>

      <colony-card heading={m.name}>
        <div className="colony-stack">
          <p>{m.manifest.description}</p>
          <dl className="facts">
            <dt>{t('admin.mod.version')}</dt>
            <dd>
              {m.version}
              {m.previousVersion ? (
                <span className="colony-muted">
                  {' '}
                  ({t('admin.mod.previous', { version: m.previousVersion })})
                </span>
              ) : null}
            </dd>
            <dt>{t('admin.mod.status')}</dt>
            <dd>
              <ModuleStateBadge module={m} />
              {m.state === 'enabled' && m.run.reason && m.run.state !== 'running' ? (
                <span className="colony-muted"> {m.run.reason}</span>
              ) : null}
            </dd>
            {m.run.recentCrashes ? (
              <>
                <dt>{t('admin.mod.crashes')}</dt>
                <dd>{m.run.recentCrashes}</dd>
              </>
            ) : null}
            <dt>{t('admin.mod.source')}</dt>
            <dd>{t(`admin.mod.sources.${m.source}`)}</dd>
            <dt>{t('admin.mod.updated')}</dt>
            <dd>{fmt.relative(m.updatedAt)}</dd>
            {m.manifest.author ? (
              <>
                <dt>{t('admin.mod.author')}</dt>
                <dd>{m.manifest.author}</dd>
              </>
            ) : null}
            {m.manifest.repo ? (
              <>
                <dt>{t('admin.mod.repo')}</dt>
                <dd>
                  <a href={m.manifest.repo} target="_blank" rel="noreferrer noopener">
                    {m.manifest.repo}
                  </a>
                </dd>
              </>
            ) : null}
          </dl>
          {m.warnings.map((w) => (
            <div key={w} className="error-note warn-note">
              <colony-icon name="info" size={16}></colony-icon>
              <span>{w}</span>
            </div>
          ))}
          {pending ? (
            <div className="colony-row">
              <colony-button variant="primary" onClick={() => setReview(true)}>
                {t('admin.mod.review')}
              </colony-button>
              <span className="colony-muted">
                {m.pendingVersion
                  ? t('admin.mod.upgradeWaiting', { version: m.pendingVersion })
                  : t('admin.mod.installWaiting')}
              </span>
            </div>
          ) : null}
          <ErrorNote error={op.error ?? uninstall.error} />
          <div className="colony-row">
            {m.state === 'disabled' ? (
              <colony-button
                variant="primary"
                loading={(op.isPending && op.variables === 'enable') || undefined}
                onClick={() => op.mutate('enable')}
              >
                {t('admin.mod.enable')}
              </colony-button>
            ) : null}
            {m.state === 'enabled' ? (
              <>
                <colony-button
                  loading={(op.isPending && op.variables === 'restart') || undefined}
                  onClick={() => op.mutate('restart')}
                >
                  <colony-icon name="refresh" size={14}></colony-icon>
                  {t('admin.mod.restart')}
                </colony-button>
                <colony-button onClick={() => setConfirm('disable')}>
                  {t('admin.mod.disable')}
                </colony-button>
              </>
            ) : null}
            {m.canRollback ? (
              <colony-button onClick={() => setConfirm('rollback')}>
                {t('admin.mod.rollbackTo', { version: m.previousVersion })}
              </colony-button>
            ) : null}
            <colony-button variant="danger" onClick={() => setConfirm('uninstall')}>
              <colony-icon name="trash" size={14}></colony-icon>
              {t('admin.mod.uninstall')}
            </colony-button>
          </div>
        </div>
      </colony-card>

      <colony-card heading={t('admin.mod.permissions')}>
        <PermissionList items={m.permissions} />
      </colony-card>

      {m.manifest.settingsSchema?.properties &&
      Object.keys(m.manifest.settingsSchema.properties).length ? (
        // A new version (upgrade/rollback) remounts the form with its settings.
        <ModuleSettings key={m.version} module={m} />
      ) : null}

      <ModuleLogs id={id} />

      {confirm ? (
        <colony-modal
          open
          heading={t(`admin.mod.confirm.${confirm}Title`, {
            name: m.name,
            version: m.previousVersion,
          })}
          oncolony-close={() => setConfirm(null)}
        >
          <div className="colony-stack">
            <p>
              {t(`admin.mod.confirm.${confirm}Body`, { name: m.name, version: m.previousVersion })}
            </p>
            {confirm === 'uninstall' ? (
              <label className="check">
                <input
                  type="checkbox"
                  checked={exportData}
                  onChange={(e) => setExportData(e.target.checked)}
                />
                <span>{t('admin.mod.confirm.export')}</span>
              </label>
            ) : null}
            {/* The dialog stays open when uninstalling fails: say why here, not behind it. */}
            {confirm === 'uninstall' ? <ErrorNote error={uninstall.error} /> : null}
          </div>
          <div slot="footer" className="colony-row">
            <colony-button variant="ghost" onClick={() => setConfirm(null)}>
              {t('common.cancel')}
            </colony-button>
            <colony-button
              variant={confirm === 'uninstall' ? 'danger' : 'primary'}
              loading={op.isPending || uninstall.isPending || undefined}
              onClick={() => {
                if (confirm === 'uninstall') {
                  uninstall.mutate(undefined, { onSuccess: () => void navigate('/admin/modules') });
                } else {
                  op.mutate(confirm, { onSettled: () => setConfirm(null) });
                }
              }}
            >
              {t(`admin.mod.confirm.${confirm}Action`)}
            </colony-button>
          </div>
        </colony-modal>
      ) : null}

      {review ? <ApprovalModal module={m} onClose={() => setReview(false)} /> : null}
    </div>
  );
}

function ModuleSettings({ module: m }: { module: ModuleView }) {
  const { t } = useTranslation();
  const schema = m.manifest.settingsSchema!;
  const [value, setValue] = useState<Record<string, unknown>>(() =>
    withDefaults(schema, m.settings),
  );
  const [errors, setErrors] = useState<FormErrors>({});
  const save = useModuleMutation((v: Record<string, unknown>) =>
    put<ModuleView>(`/modules/${m.id}/settings`, v),
  );

  return (
    <colony-card heading={t('admin.mod.settings')}>
      <form
        className="colony-stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const errs = validateForm(t, schema, value, m.secretSettings);
          setErrors(errs);
          if (Object.keys(errs).length === 0) {
            save.mutate(value, {
              onSuccess: (v) => {
                // Secret fields are write-only: clear what was typed once it's stored.
                const fresh = v as ModuleView;
                setValue(withDefaults(schema, fresh.settings));
              },
            });
          }
        }}
      >
        <SchemaForm
          schema={schema}
          value={value}
          onChange={setValue}
          // What the form itself found, else what the server refused the last save for.
          errors={Object.keys(errors).length ? errors : serverFormErrors(t, save.error)}
          secretSet={m.secretSettings}
          disabled={save.isPending}
          lookup={(name, q) =>
            get<{ items: LookupHit[] }>(`/lookups/${m.id}.${name}?q=${encodeURIComponent(q)}`).then(
              (r) => r.items,
            )
          }
        />
        <ErrorNote error={save.error} />
        <div className="colony-row">
          <colony-button type="submit" variant="primary" loading={save.isPending || undefined}>
            {t('common.save')}
          </colony-button>
          {save.isSuccess ? <span className="colony-muted">{t('common.saved')}</span> : null}
        </div>
      </form>
    </colony-card>
  );
}

function ModuleLogs({ id }: { id: string }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const [level, setLevel] = useState<'' | 'info' | 'warn' | 'error'>('');
  const logs = useQuery({
    queryKey: ['module-logs', id, level],
    queryFn: () =>
      get<{ items: ModuleLog[] }>(`/modules/${id}/logs?limit=200${level ? `&level=${level}` : ''}`),
    refetchInterval: 5000,
  });
  return (
    <colony-card heading={t('admin.mod.logs')}>
      <div className="colony-stack">
        <div className="colony-row">
          <select
            className="colony-select compact"
            value={level}
            aria-label={t('admin.mod.logLevel')}
            onChange={(e) => setLevel(e.target.value as typeof level)}
          >
            <option value="">{t('admin.mod.levels.all')}</option>
            <option value="info">{t('admin.mod.levels.info')}</option>
            <option value="warn">{t('admin.mod.levels.warn')}</option>
            <option value="error">{t('admin.mod.levels.error')}</option>
          </select>
        </div>
        <ErrorNote error={logs.error} />
        {logs.data?.items.length === 0 ? (
          <p className="colony-muted">{t('admin.mod.noLogs')}</p>
        ) : null}
        <ol className="log-list">
          {logs.data?.items.map((l) => (
            <li key={l.id} className={`log-${l.level}`}>
              <time dateTime={l.time} title={fmt.dateTime(l.time)}>
                {fmt.time(l.time)}
              </time>
              <span className="log-level">{l.level}</span>
              <span className="log-msg">
                {l.message}
                {l.data && Object.keys(l.data).filter((k) => k !== 'source').length ? (
                  <code className="log-data">
                    {JSON.stringify(
                      Object.fromEntries(Object.entries(l.data).filter(([k]) => k !== 'source')),
                    )}
                  </code>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </colony-card>
  );
}
