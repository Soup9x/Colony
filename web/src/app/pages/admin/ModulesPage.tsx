import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { get, upload, type ModuleView } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { ModuleGroups } from './ModuleGroups.js';
import { ApprovalModal, runStatus, useCatalog, useModuleMutation } from './modules-common.js';

export function ModulesPage() {
  const { t } = useTranslation();
  const modules = useQuery({
    queryKey: ['modules'],
    queryFn: () => get<{ items: ModuleView[] }>('/modules'),
    refetchInterval: 5000,
  });
  const catalog = useCatalog();
  const [review, setReview] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const afterChange = (m: ModuleView) => {
    if (m.state === 'pending_approval' || m.pendingVersion) setReview(m.id);
  };
  const send = useModuleMutation((file: File) =>
    upload<ModuleView>('/modules/upload', file).then((m) => (afterChange(m), m)),
  );

  const installed = modules.data?.items ?? [];
  const reviewing = installed.find((m) => m.id === review) ?? null;
  const updates = new Map(
    (catalog.data?.items ?? []).filter((c) => c.updateAvailable).map((c) => [c.id, c.latest]),
  );

  const row = (m: ModuleView) => (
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
          <Link to={`/admin/marketplace?module=${m.id}`}>
            {t('admin.mod.updateTo', { version: updates.get(m.id) })}
          </Link>
        ) : null}
      </div>
    </li>
  );
  const group = (key: 'attention' | 'enabled' | 'disabled', items: ModuleView[]) => {
    const problems = items.filter((m) => m.run.state === 'backoff' || m.warnings.length).length;
    const newer = items.filter((m) => updates.has(m.id)).length;
    return {
      key,
      title: t(`admin.mod.group.${key}`),
      rows: items.map(row),
      hidden: (
        <>
          {problems ? (
            <colony-badge tone="degraded">
              {t('admin.mod.group.problems', { count: problems })}
            </colony-badge>
          ) : null}
          {newer ? (
            <colony-badge tone="accent">{t('admin.market.updates', { count: newer })}</colony-badge>
          ) : null}
        </>
      ),
    };
  };

  return (
    <div className="colony-stack">
      <colony-card heading={t('admin.mod.installed')}>
        <div className="colony-stack">
          <ErrorNote error={modules.error} />
          {modules.data && installed.length === 0 ? (
            <p className="colony-muted">{t('admin.mod.noneInstalled')}</p>
          ) : null}
          <ModuleGroups
            list="installed"
            groups={[
              group('attention', installed.filter(needsAttention)),
              group(
                'enabled',
                installed.filter((m) => m.state === 'enabled' && !needsAttention(m)),
              ),
              group(
                'disabled',
                installed.filter((m) => m.state === 'disabled' && !needsAttention(m)),
              ),
            ]}
          />
        </div>
      </colony-card>

      <colony-card heading={t('admin.mod.add')}>
        <div className="colony-stack">
          <div className="colony-row">
            <Link to="/admin/marketplace">{t('admin.mod.openMarket')}</Link>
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
          </div>
          <p className="colony-hint">{t('admin.mod.uploadHint')}</p>
          <ErrorNote error={send.error} />
        </div>
      </colony-card>

      <ApprovalModal module={reviewing} onClose={() => setReview(null)} />
    </div>
  );
}

/**
 * Waiting for the owner, or given up on. A module that is restarting isn't here: it would jump
 * between groups at every try.
 */
const needsAttention = (m: ModuleView) =>
  m.state === 'pending_approval' ||
  m.pendingVersion !== null ||
  (m.state === 'enabled' && m.run.state === 'failed');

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
