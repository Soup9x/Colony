import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { get, type SignInItem } from '../../api.js';
import { useMe } from '../../auth.js';
import { BrowserName } from '../../components/BrowserName.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { useFormat } from '../../useFormat.js';
import { ProxyNotice } from '../settings/ConnectionCard.js';
import { SessionsCard } from '../settings/SessionsCard.js';

type Page = { items: SignInItem[]; next: number | null };

/** Admin → Sign-ins: who signed in, or tried to, from which address; and who is signed in now. */
export function SignInsPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const me = useMe();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [result, setResult] = useState<'' | 'ok' | 'denied'>('');
  useEffect(() => {
    const h = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(h);
  }, [text]);
  const log = useInfiniteQuery({
    queryKey: ['sign-ins', q, result],
    initialPageParam: null as number | null,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams();
      if (q) p.set('q', q);
      if (result) p.set('result', result);
      if (pageParam) p.set('before', String(pageParam));
      return get<Page>(`/auth/sign-ins?${p.toString()}`);
    },
    getNextPageParam: (last) => last.next,
  });
  const items = log.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="colony-stack">
      <h2>{t('admin.signIns')}</h2>
      <p className="colony-muted">{t('signIns.intro')}</p>
      <ProxyNotice />
      {me.data && !me.data.user.twoFactorEnabled ? (
        <div className="callout" role="status">
          <colony-icon name="shield" size={18}></colony-icon>
          <p>
            {t('signIns.no2fa')} <Link to="/settings/security">{t('signIns.no2faLink')}</Link>
          </p>
        </div>
      ) : null}
      <SessionsCard all />
      <colony-card heading={t('signIns.log')}>
        <div className="colony-stack">
          <div className="colony-row">
            <input
              className="colony-input grow"
              type="search"
              placeholder={t('signIns.search')}
              aria-label={t('signIns.search')}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <select
              className="colony-select compact"
              value={result}
              aria-label={t('admin.act.result')}
              onChange={(e) => setResult(e.target.value as typeof result)}
            >
              <option value="">{t('signIns.all')}</option>
              <option value="ok">{t('signIns.onlyOk')}</option>
              <option value="denied">{t('signIns.onlyDenied')}</option>
            </select>
          </div>
          <ErrorNote error={log.error} />
          {log.data && items.length === 0 ? (
            <p className="colony-muted">{t('admin.act.none')}</p>
          ) : null}
          {items.length ? (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>{t('admin.act.time')}</th>
                    <th>{t('admin.act.who')}</th>
                    <th>{t('admin.act.what')}</th>
                    <th>{t('signIns.address')}</th>
                    <th>{t('signIns.browser')}</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((s) => (
                    <tr key={s.id} data-kind={s.kind} data-result={s.result}>
                      <td title={fmt.dateTime(s.time)}>{fmt.relative(s.time)}</td>
                      <td>{s.username ?? t('signIns.unknownUser')}</td>
                      <td>
                        <Event s={s} />
                      </td>
                      <td>
                        <code>{s.ip ?? t('signIns.unknownAddress')}</code>
                      </td>
                      <td className="colony-muted">
                        <BrowserName userAgent={s.userAgent} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {log.hasNextPage ? (
            <colony-button
              variant="ghost"
              loading={log.isFetchingNextPage || undefined}
              onClick={() => void log.fetchNextPage()}
            >
              {t('admin.act.more')}
            </colony-button>
          ) : null}
        </div>
      </colony-card>
    </div>
  );
}

function Event({ s }: { s: SignInItem }) {
  const { t } = useTranslation();
  const denied = s.result !== 'ok';
  const what = s.pending ? 'sign_in_pending' : denied ? `${s.kind}_denied` : s.kind;
  const method = s.method ? t(`signIns.methods.${s.method}`, { defaultValue: s.method }) : null;
  return (
    <>
      {denied ? (
        <colony-badge tone="down">{t(`signIns.kinds.${what}`)}</colony-badge>
      ) : (
        t(`signIns.kinds.${what}`)
      )}
      {method || s.reason || s.lockedForSec ? (
        <small className="colony-muted" style={{ display: 'block' }}>
          {[
            method,
            s.reason ? t(`signIns.reasons.${s.reason}`, { defaultValue: s.reason }) : null,
            s.lockedForSec ? t('signIns.locked', { count: Math.ceil(s.lockedForSec / 60) }) : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </small>
      ) : null}
    </>
  );
}
