import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  get,
  post,
  del,
  type CatalogEntry,
  type MarketplaceStatus,
  type ModuleRunState,
  type ModuleView,
  type PermissionItem,
  type Status,
} from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';

export const runStatus = (s: ModuleRunState): Status =>
  ({ running: 'up', starting: 'unknown', backoff: 'degraded', failed: 'down', stopped: 'unknown' })[
    s
  ] as Status;

/** What can be installed. Asks again shortly while the marketplace is still answering. */
export const useCatalog = (enabled = true) =>
  useQuery({
    queryKey: ['catalog'],
    queryFn: () =>
      get<{ items: CatalogEntry[]; marketplace: MarketplaceStatus }>('/modules/catalog'),
    refetchInterval: (q) => (q.state.data?.marketplace.state === 'checking' ? 3000 : false),
    staleTime: 60_000,
    enabled,
  });

/** Update the cached module (list and detail) after a change. */
export function useModuleMutation<V = void>(fn: (v: V) => Promise<ModuleView | unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['modules'] });
      void qc.invalidateQueries({ queryKey: ['module'] });
      void qc.invalidateQueries({ queryKey: ['catalog'] });
    },
  });
}

export function PermissionList({ items }: { items: PermissionItem[] }) {
  const { t } = useTranslation();
  if (!items.length) return <p className="colony-muted">{t('admin.mod.noPermissions')}</p>;
  return (
    <ul className="permission-list">
      {items.map((p) => (
        <li key={p.key} className={p.caution ? 'caution' : undefined}>
          <colony-icon name={p.caution ? 'alert' : 'check'} size={16}></colony-icon>
          <div>
            <div>{p.label}</div>
            {p.caution ? <div className="colony-hint caution-text">{p.caution}</div> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * The permission approval screen: shown for an install waiting for approval and for an
 * upgrade that asks for more than was approved before.
 */
export function ApprovalModal({
  module,
  onClose,
}: {
  module: ModuleView | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const approve = useModuleMutation(() => post(`/modules/${module!.id}/approve`));
  const remove = useModuleMutation(() => del(`/modules/${module!.id}`));
  if (!module) return null;
  const isUpgrade = module.state !== 'pending_approval' && module.pendingVersion !== null;
  return (
    <colony-modal
      open
      heading={
        isUpgrade
          ? t('admin.mod.approveUpgradeTitle', {
              name: module.name,
              version: module.pendingVersion,
            })
          : t('admin.mod.approveTitle', { name: module.name })
      }
      width="560px"
      oncolony-close={onClose}
    >
      <div className="colony-stack">
        <p>{isUpgrade ? t('admin.mod.approveUpgradeIntro') : t('admin.mod.approveIntro')}</p>
        <PermissionList items={module.pendingPermissions} />
        {module.pendingPermissions.some((p) => p.caution) ? (
          <p className="colony-hint">{t('admin.mod.cautionHint')}</p>
        ) : null}
        <ErrorNote error={approve.error ?? remove.error} />
      </div>
      <div slot="footer" className="colony-row">
        {!isUpgrade ? (
          <colony-button
            variant="ghost"
            loading={remove.isPending || undefined}
            onClick={() => remove.mutate(undefined, { onSuccess: onClose })}
          >
            {t('admin.mod.removeInstead')}
          </colony-button>
        ) : (
          <colony-button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </colony-button>
        )}
        <colony-button
          variant="primary"
          loading={approve.isPending || undefined}
          onClick={() => approve.mutate(undefined, { onSuccess: onClose })}
        >
          {t('admin.mod.approve')}
        </colony-button>
      </div>
    </colony-modal>
  );
}
