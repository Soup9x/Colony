import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get, patch, type ConnectionInfo, type Settings } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field } from '../../components/Field.js';

function useConnection() {
  const qc = useQueryClient();
  const connection = useQuery({
    queryKey: ['connection'],
    queryFn: () => get<ConnectionInfo>('/auth/connection'),
  });
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => get<Settings>('/settings') });
  const save = useMutation({
    mutationFn: (trustedProxies: string[]) => patch<Settings>('/settings', { trustedProxies }),
    onSuccess: (data) => {
      qc.setQueryData(['settings'], data);
      void qc.invalidateQueries({ queryKey: ['connection'] });
    },
  });
  return { connection, save, trusted: settings.data?.trustedProxies };
}

/** Shown while a proxy hides visitors' addresses: what that means, and the way to fix it. */
export function ProxyNotice() {
  const { t } = useTranslation();
  const { connection, save, trusted } = useConnection();
  const c = connection.data;
  if (!c || !trusted || !c.forwarded || c.trusted) return <ErrorNote error={save.error} />;
  return (
    <div className="callout warn" role="status">
      <colony-icon name="alert" size={18}></colony-icon>
      <div className="colony-stack">
        <p>{t(c.cloudflare ? 'proxy.hiddenCloudflare' : 'proxy.hidden', { address: c.peer })}</p>
        <p>{t('proxy.trustHint', { address: c.peer })}</p>
        <div className="colony-row">
          <colony-button
            size="sm"
            variant="primary"
            loading={save.isPending || undefined}
            onClick={() => save.mutate([...trusted, c.peer])}
          >
            {t('proxy.trust', { address: c.peer })}
          </colony-button>
        </div>
        <ErrorNote error={save.error} />
      </div>
    </div>
  );
}

/** Which proxies may say who a visitor is, and what Colony sees for this browser. */
export function ConnectionCard() {
  const { t } = useTranslation();
  const { connection, save, trusted } = useConnection();
  const [entry, setEntry] = useState('');
  const c = connection.data;
  return (
    <colony-card heading={t('proxy.title')}>
      <div className="colony-stack">
        <p className="colony-muted">{t('proxy.intro')}</p>
        {c && !(c.forwarded && !c.trusted) ? (
          <p>
            {t(c.forwarded ? 'proxy.via' : 'proxy.direct', { address: c.address, proxy: c.peer })}
          </p>
        ) : null}
        <ProxyNotice />
        {trusted?.length ? (
          <ul className="session-list">
            {trusted.map((p) => (
              <li key={p} className="colony-row">
                <code className="grow">{p}</code>
                <colony-button
                  size="sm"
                  variant="ghost"
                  label={t('proxy.remove', { address: p })}
                  onClick={() => save.mutate(trusted.filter((x) => x !== p))}
                >
                  <colony-icon name="trash" size={14}></colony-icon>
                </colony-button>
              </li>
            ))}
          </ul>
        ) : null}
        <form
          className="colony-row passkey-add"
          onSubmit={(e) => {
            e.preventDefault();
            const v = entry.trim();
            if (trusted && v && !trusted.includes(v))
              save.mutate([...trusted, v], { onSuccess: () => setEntry('') });
          }}
        >
          <Field
            label={t('proxy.add')}
            value={entry}
            placeholder="172.18.0.0/16"
            maxLength={50}
            spellCheck={false}
            onChange={(e) => setEntry(e.target.value)}
          />
          <colony-button type="submit" loading={save.isPending || undefined}>
            <colony-icon name="plus" size={14}></colony-icon>
            {t('proxy.addButton')}
          </colony-button>
        </form>
        <ErrorNote error={save.error ?? connection.error} />
      </div>
    </colony-card>
  );
}
