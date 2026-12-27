import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import {
  get,
  post,
  type CatalogEntry,
  type MarketplaceStatus,
  type ModuleView,
} from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { byCategory } from '../../moduleCategories.js';
import { useFormat } from '../../useFormat.js';
import { ModuleGroups } from './ModuleGroups.js';
import { ApprovalModal, PermissionList, useCatalog, useModuleMutation } from './modules-common.js';

/**
 * Admin → Marketplace: every module this Colony can get, from its image and from the signed
 * list on GitHub. A module's dialog says what's new and what it may do before anything is
 * downloaded; installing from there approves exactly the permissions shown.
 */
export function MarketplacePage() {
  const { t } = useTranslation();
  const catalog = useCatalog();
  const refresh = useModuleMutation(() => get('/modules/catalog?refresh=1'));
  const [params, setParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [review, setReview] = useState<ModuleView | null>(null);

  const all = catalog.data?.items ?? [];
  const q = query.trim().toLowerCase();
  const shown = all
    .filter((c) => !q || `${c.name} ${c.description}`.toLowerCase().includes(q))
    // What you don't have yet comes first in its category.
    .sort(
      (a, b) =>
        Number(a.installedVersion !== null) - Number(b.installedVersion !== null) ||
        a.name.localeCompare(b.name),
    );
  const chosen = all.find((c) => c.id === params.get('module')) ?? null;
  const open = (id: string | null) => setParams(id ? { module: id } : {}, { replace: true });

  const row = (c: CatalogEntry) => (
    <li key={c.id}>
      <colony-icon name="box" size={20}></colony-icon>
      <div className="module-main">
        <button type="button" className="module-open" onClick={() => open(c.id)}>
          {c.name}
        </button>
        <span className="colony-muted"> {c.installedVersion ?? c.latest} </span>
        {c.official ? <colony-badge tone="accent">{t('admin.mod.official')}</colony-badge> : null}
        <div className="colony-hint">{c.description}</div>
        {c.blocked ? (
          <div className="colony-hint caution-text">
            {t('admin.market.newerBlocked', { version: c.blocked.version })}
          </div>
        ) : null}
      </div>
      <div className="colony-row module-side">
        {c.updateAvailable ? (
          <colony-button size="sm" variant="primary" onClick={() => open(c.id)}>
            {t('admin.mod.updateTo', { version: c.latest })}
          </colony-button>
        ) : c.installedVersion ? (
          <colony-badge tone="up">{t('admin.market.installed')}</colony-badge>
        ) : (
          <colony-button size="sm" onClick={() => open(c.id)}>
            {t('admin.market.view')}
          </colony-button>
        )}
      </div>
    </li>
  );

  return (
    <div className="colony-stack">
      <colony-card heading={t('admin.marketplace')}>
        <div className="colony-stack">
          <div className="colony-row">
            <input
              type="search"
              className="colony-input market-search"
              value={query}
              placeholder={t('admin.market.search')}
              aria-label={t('admin.market.search')}
              onChange={(e) => setQuery(e.target.value)}
            />
            <colony-button
              variant="ghost"
              onClick={() => refresh.mutate()}
              loading={refresh.isPending || undefined}
            >
              <colony-icon name="refresh" size={14}></colony-icon>
              {t('admin.market.refresh')}
            </colony-button>
          </div>
          {catalog.data ? <MarketplaceNote status={catalog.data.marketplace} /> : null}
          <ErrorNote error={catalog.error ?? refresh.error} />
          {catalog.data && !shown.length ? (
            <p className="colony-muted">{t('admin.market.none')}</p>
          ) : null}
          <ModuleGroups
            list="marketplace"
            showAll={q !== ''}
            groups={[
              {
                key: 'updates',
                title: t('admin.market.group.updates'),
                rows: shown.filter((c) => c.updateAvailable).map(row),
              },
              ...byCategory(shown.filter((c) => !c.updateAvailable)).map((c) => ({
                key: c.key,
                title: t(`moduleCategory.${c.key}`),
                rows: c.items.map(row),
              })),
            ]}
          />
        </div>
      </colony-card>

      {chosen ? (
        <ModuleOffer
          entry={chosen}
          onClose={() => open(null)}
          onDone={(m) => {
            open(null);
            // The package asked for something the list didn't show: that needs a separate yes.
            if (m.state === 'pending_approval' || m.pendingVersion) setReview(m);
          }}
        />
      ) : null}
      <ApprovalModal module={review} onClose={() => setReview(null)} />
    </div>
  );
}

/** One module: what it is, what's new, what it may do, and the button that agrees to it. */
function ModuleOffer({
  entry: c,
  onClose,
  onDone,
}: {
  entry: CatalogEntry;
  onClose: () => void;
  onDone: (m: ModuleView) => void;
}) {
  const { t } = useTranslation();
  const fmt = useFormat();
  // The version on screen, even if the list changes while the dialog is open.
  const [version] = useState(c.latest);
  const act = useModuleMutation(() =>
    c.installedVersion
      ? post<ModuleView>(`/modules/${c.id}/upgrade`, { version, approve: c.permissions !== null })
      : post<ModuleView>('/modules/install', {
          id: c.id,
          version,
          approve: c.permissions !== null,
        }),
  );
  // An update: everything since the installed version. Otherwise: this version.
  const at = c.versions.findIndex((v) => v.version === c.latest);
  const until = c.versions.findIndex((v) => v.version === c.installedVersion);
  const news = c.versions
    .slice(at, c.updateAvailable ? (until > at ? until : undefined) : at + 1)
    .filter((v) => v.changes);
  const canAct = c.installable && (!c.installedVersion || c.updateAvailable);

  return (
    <colony-modal open heading={`${c.name} ${c.latest}`} width="600px" oncolony-close={onClose}>
      <div className="colony-stack">
        <p>{c.description}</p>
        {c.blocked ? (
          <div className="error-note warn-note">
            <colony-icon name="alert" size={16}></colony-icon>
            <span>
              {t('admin.market.newerBlocked', { version: c.blocked.version })}{' '}
              {c.blocked.reasons.join(' ')}
            </span>
          </div>
        ) : null}
        {c.notes.map((n) => (
          <div key={n} className="error-note warn-note">
            <colony-icon name="info" size={16}></colony-icon>
            <span>{n}</span>
          </div>
        ))}

        <h3 className="updates-sub">{t('admin.market.permissions')}</h3>
        {c.permissions === null ? (
          <p className="colony-muted">{t('admin.market.permissionsLater')}</p>
        ) : (
          <PermissionList items={c.permissions} />
        )}
        {c.updateAvailable && c.newPermissions.length ? (
          <p className="caution-text">
            {t('admin.market.newPermissions', {
              list: c.newPermissions.map((p) => p.label).join('; '),
            })}
          </p>
        ) : null}

        {news.length ? <h3 className="updates-sub">{t('admin.market.whatsNew')}</h3> : null}
        {news.map((v) => (
          <div key={v.version}>
            <div className="colony-muted">
              {v.version}
              {v.publishedAt ? ` · ${fmt.date(v.publishedAt)}` : ''}
            </div>
            {/* Markdown, shown as written (no HTML from outside). */}
            <pre className="release-notes">{v.changes}</pre>
          </div>
        ))}
        <ErrorNote error={act.error} />
      </div>
      <div slot="footer" className="colony-row">
        <colony-button variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </colony-button>
        {canAct ? (
          <colony-button
            variant="primary"
            loading={act.isPending || undefined}
            onClick={() => act.mutate(undefined, { onSuccess: (m) => onDone(m as ModuleView) })}
          >
            {c.installedVersion
              ? t('admin.mod.updateTo', { version })
              : c.permissions?.length
                ? t('admin.market.allowInstall')
                : t('admin.mod.install')}
          </colony-button>
        ) : c.installedVersion ? (
          <Link to={`/admin/modules/${c.id}`}>{t('admin.market.manage')}</Link>
        ) : null}
      </div>
    </colony-modal>
  );
}

/** Where the list comes from, and what's wrong when newer modules can't be had. */
function MarketplaceNote({ status }: { status: MarketplaceStatus }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  if (status.state === 'ok') {
    return (
      <p className="colony-hint">
        {t('admin.market.state.ok', {
          when: status.checkedAt ? fmt.relative(status.checkedAt) : '',
        })}
      </p>
    );
  }
  const problem = status.state === 'refused' || status.state === 'unavailable';
  return (
    <p className="colony-hint" role={problem ? 'status' : undefined}>
      {problem ? (
        <>
          <colony-badge tone={status.state === 'refused' ? 'down' : 'degraded'}>
            {t(`admin.market.state.${status.state}`)}
          </colony-badge>{' '}
          {status.detail} {t('admin.market.state.stillWorks')}
        </>
      ) : (
        t(`admin.market.state.${status.state}`)
      )}
    </p>
  );
}
