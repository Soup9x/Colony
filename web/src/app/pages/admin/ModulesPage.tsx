import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  get,
  post,
  upload,
  type CatalogEntry,
  type MarketplaceStatus,
  type ModuleView,
} from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { useFormat } from '../../useFormat.js';
import { ApprovalModal, runStatus, useModuleMutation } from './modules-common.js';

export function ModulesPage() {
  const { t } = useTranslation();
  const modules = useQuery({
    queryKey: ['modules'],
    queryFn: () => get<{ items: ModuleView[] }>('/modules'),
    refetchInterval: 5000,
  });
  const catalog = useQuery({
    queryKey: ['catalog'],
    queryFn: () =>
      get<{ items: CatalogEntry[]; marketplace: MarketplaceStatus }>('/modules/catalog'),
  });
  const [review, setReview] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const afterChange = (m: ModuleView) => {
    if (m.state === 'pending_approval' || m.pendingVersion) setReview(m.id);
  };
  const install = useModuleMutation((id: string) =>
    post<ModuleView>('/modules/install', { id }).then((m) => (afterChange(m), m)),
  );
  const update = useModuleMutation((id: string) =>
    post<ModuleView>(`/modules/${id}/upgrade`, {}).then((m) => (afterChange(m), m)),
  );
  const send = useModuleMutation((file: File) =>
    upload<ModuleView>('/modules/upload', file).then((m) => (afterChange(m), m)),
  );
  const refresh = useModuleMutation(() => get('/modules/catalog?refresh=1'));

  const installed = modules.data?.items ?? [];
  const reviewing = installed.find((m) => m.id === review) ?? null;
  const available = (catalog.data?.items ?? []).filter((c) => !c.installedVersion);
  const updates = new Map(
    (catalog.data?.items ?? []).filter((c) => c.updateAvailable).map((c) => [c.id, c.latest]),
  );

  return (
    <div className="colony-stack">
      <colony-card heading={t('admin.mod.installed')}>
        <div className="colony-stack">
          <ErrorNote error={modules.error ?? update.error} />
          {modules.data && installed.length === 0 ? (
            <p className="colony-muted">{t('admin.mod.noneInstalled')}</p>
          ) : null}
          <ul className="module-list">
            {installed.map((m) => (
              <li key={m.id}>
                <colony-status
                  state={m.state === 'enabled' ? runStatus(m.run.state) : 'unknown'}
                  reason={m.run.reason ?? undefined}
                ></colony-status>
                <div className="module-main">
                  <Link to={`/admin/modules/${m.id}`} className="module-name">
                    {m.name}
                  </Link>
                  <span className="colony-muted"> {m.version}</span>
                  <div className="colony-hint">{m.manifest.description}</div>
                  {m.warnings.length ? (
                    <div className="colony-hint caution-text">
                      <colony-icon name="alert" size={12}></colony-icon> {m.warnings[0]}
                      {m.warnings.length > 1 ? ` (+${m.warnings.length - 1})` : ''}
                    </div>
                  ) : null}
                </div>
                <div className="colony-row module-side">
                  <ModuleStateBadge module={m} />
                  {m.state === 'pending_approval' || m.pendingVersion ? (
                    <colony-button size="sm" variant="primary" onClick={() => setReview(m.id)}>
                      {t('admin.mod.review')}
                    </colony-button>
                  ) : updates.has(m.id) ? (
                    <colony-button
                      size="sm"
                      loading={(update.isPending && update.variables === m.id) || undefined}
                      onClick={() => update.mutate(m.id)}
                    >
                      {t('admin.mod.updateTo', { version: updates.get(m.id) })}
                    </colony-button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      </colony-card>

      <colony-card heading={t('admin.mod.add')}>
        <div className="colony-stack">
          <div className="colony-row">
            <colony-button
              onClick={() => fileInput.current?.click()}
              loading={send.isPending || undefined}
            >
              <colony-icon name="plus" size={14}></colony-icon>
              {t('admin.mod.upload')}
            </colony-button>
            <input
              ref={fileInput}
              type="file"
              accept=".zip,application/zip"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) send.mutate(f);
              }}
            />
            <colony-button
              variant="ghost"
              onClick={() => refresh.mutate()}
              loading={refresh.isPending || undefined}
            >
              <colony-icon name="refresh" size={14}></colony-icon>
              {t('admin.mod.refreshCatalog')}
            </colony-button>
          </div>
          <ErrorNote error={send.error ?? install.error ?? catalog.error ?? refresh.error} />
          {catalog.data ? <MarketplaceNote status={catalog.data.marketplace} /> : null}
          {catalog.data && available.length === 0 ? (
            <p className="colony-muted">{t('admin.mod.catalogEmpty')}</p>
          ) : null}
          <ul className="module-list">
            {available.map((c) => (
              <li key={c.id}>
                <colony-icon name="box" size={20}></colony-icon>
                <div className="module-main">
                  <span className="module-name">{c.name}</span>
                  <span className="colony-muted"> {c.latest}</span>
                  {c.official ? (
                    <colony-badge tone="accent">{t('admin.mod.official')}</colony-badge>
                  ) : null}
                  <div className="colony-hint">{c.description}</div>
                </div>
                <colony-button
                  size="sm"
                  variant="primary"
                  loading={(install.isPending && install.variables === c.id) || undefined}
                  onClick={() => install.mutate(c.id)}
                >
                  {t('admin.mod.install')}
                </colony-button>
              </li>
            ))}
          </ul>
        </div>
      </colony-card>

      <ApprovalModal module={reviewing} onClose={() => setReview(null)} />
    </div>
  );
}

/** Where the list below comes from, and what's wrong when newer modules can't be had. */
export function MarketplaceNote({ status }: { status: MarketplaceStatus }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  if (status.state === 'ok') {
    return (
      <p className="colony-hint">
        {t('admin.mod.market.ok', { when: status.checkedAt ? fmt.relative(status.checkedAt) : '' })}
      </p>
    );
  }
  const problem = status.state === 'refused' || status.state === 'unavailable';
  return (
    <p className="colony-hint" role={problem ? 'status' : undefined}>
      {problem ? (
        <>
          <colony-badge tone={status.state === 'refused' ? 'down' : 'degraded'}>
            {t(`admin.mod.market.${status.state}`)}
          </colony-badge>{' '}
          {status.detail} {t('admin.mod.market.stillWorks')}
        </>
      ) : (
        t(`admin.mod.market.${status.state}`)
      )}
    </p>
  );
}

export function ModuleStateBadge({ module: m }: { module: ModuleView }) {
  const { t } = useTranslation();
  if (m.state === 'pending_approval')
    return <colony-badge tone="degraded">{t('admin.mod.state.pending')}</colony-badge>;
  if (m.state === 'disabled')
    return <colony-badge tone="neutral">{t('admin.mod.state.disabled')}</colony-badge>;
  const run = m.run.state;
  const tone = runStatus(run);
  return (
    <colony-badge tone={tone === 'unknown' ? 'neutral' : tone}>
      {t(`admin.mod.run.${run}`)}
    </colony-badge>
  );
}
