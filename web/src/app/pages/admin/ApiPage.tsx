import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { del, get, patch, post } from '../../api.js';
import { CopyButton } from '../../components/CopyButton.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field, SelectField } from '../../components/Field.js';
import { useFormat } from '../../useFormat.js';

type Scope = 'read' | 'write' | 'actions' | 'glance';
const SCOPES: Scope[] = ['read', 'write', 'actions', 'glance'];

interface ApiKey {
  id: string;
  name: string;
  scopes: Scope[];
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
}

interface Webhook {
  id: string;
  name: string;
  enabled: boolean;
  received: number;
  lastReceivedAt: string | null;
}

/** A secret shown once, right after it's made. */
function OneTimeSecret({
  label,
  value,
  onDone,
}: {
  label: string;
  value: string;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="colony-card colony-stack" role="status" data-secret>
      <strong>{label}</strong>
      <span className="colony-hint">{t('api.shownOnce')}</span>
      <div className="colony-row">
        <code className="secret-value">{value}</code>
        <CopyButton text={value} />
      </div>
      <div>
        <colony-button size="sm" variant="ghost" onClick={onDone}>
          {t('api.done')}
        </colony-button>
      </div>
    </div>
  );
}

/** Admin → API: API keys, incoming webhooks, and where the API is described. */
export function ApiPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const keys = useQuery({
    queryKey: ['api-keys'],
    queryFn: () => get<{ items: ApiKey[] }>('/api-keys'),
  });
  const hooks = useQuery({
    queryKey: ['webhooks'],
    queryFn: () => get<{ items: Webhook[] }>('/webhooks'),
  });
  const [adding, setAdding] = useState(false);
  const [addingHook, setAddingHook] = useState(false);
  const [shownKey, setShownKey] = useState<string | null>(null);
  const [shownHook, setShownHook] = useState<{ id: string; token: string } | null>(null);
  const refreshKeys = () => void qc.invalidateQueries({ queryKey: ['api-keys'] });
  const refreshHooks = () => void qc.invalidateQueries({ queryKey: ['webhooks'] });
  const revoke = useMutation({
    mutationFn: (id: string) => del(`/api-keys/${id}`),
    onSuccess: refreshKeys,
  });
  const toggle = useMutation({
    mutationFn: (h: Webhook) => patch(`/webhooks/${h.id}`, { enabled: !h.enabled }),
    onSuccess: refreshHooks,
  });
  const rotate = useMutation({
    mutationFn: (id: string) => post<{ token: string }>(`/webhooks/${id}/rotate`),
    onSuccess: (r, id) => setShownHook({ id, token: r.token }),
  });
  const removeHook = useMutation({
    mutationFn: (id: string) => del(`/webhooks/${id}`),
    onSuccess: refreshHooks,
  });
  const hookUrl = (id: string) => `${window.location.origin}/api/v1/hooks/${id}`;
  const [confirm, setConfirm] = useState<{
    heading: string;
    body: string;
    action: string;
    run: () => void;
  } | null>(null);
  const ask = (heading: string, body: string, action: string, run: () => void) =>
    setConfirm({ heading, body, action, run: () => (run(), setConfirm(null)) });

  return (
    <div className="colony-stack">
      <div className="colony-row page-head">
        <h2>{t('api.keysTitle')}</h2>
        <colony-button variant="primary" size="sm" onClick={() => setAdding(true)}>
          <colony-icon name="plus" size={14}></colony-icon>
          {t('api.addKey')}
        </colony-button>
      </div>
      <p className="colony-muted">
        {t('api.keysIntro')}{' '}
        <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
          {t('api.openapi')}
        </a>
      </p>
      <p className="colony-muted">
        {t('api.phoneIntro')}{' '}
        <a href="/phone/colony-widget.js" target="_blank" rel="noreferrer">
          {t('api.phoneScript')}
        </a>
      </p>
      {shownKey ? (
        <OneTimeSecret label={t('api.newKey')} value={shownKey} onDone={() => setShownKey(null)} />
      ) : null}
      <ErrorNote error={keys.error ?? revoke.error} />
      {keys.data?.items.length ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('api.name')}</th>
                <th>{t('api.scopes')}</th>
                <th>{t('api.lastUsed')}</th>
                <th>{t('api.expires')}</th>
                <th className="end">{t('notifications.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {keys.data.items.map((k) => (
                <tr key={k.id} data-key={k.name}>
                  <td>
                    <strong>{k.name}</strong>
                    <div className="colony-muted">
                      {t('api.createdBy', { user: k.createdBy, when: fmt.relative(k.createdAt) })}
                    </div>
                  </td>
                  <td>
                    <div className="colony-row">
                      {k.scopes.map((s) => (
                        <colony-badge
                          key={s}
                          tone={s === 'read' || s === 'glance' ? 'neutral' : 'accent'}
                        >
                          {t(`api.scope.${s}`)}
                        </colony-badge>
                      ))}
                    </div>
                  </td>
                  <td>
                    {k.lastUsedAt
                      ? t('api.usedFrom', {
                          when: fmt.relative(k.lastUsedAt),
                          ip: k.lastUsedIp ?? '?',
                        })
                      : t('api.never')}
                  </td>
                  <td>{k.expiresAt ? fmt.dateTime(k.expiresAt) : t('api.noExpiry')}</td>
                  <td className="end">
                    <colony-button
                      size="sm"
                      variant="ghost"
                      label={t('api.revokeNamed', { name: k.name })}
                      onClick={() =>
                        ask(
                          t('api.revokeNamed', { name: k.name }),
                          t('api.revokeBody'),
                          t('api.revoke'),
                          () => revoke.mutate(k.id),
                        )
                      }
                    >
                      {t('api.revoke')}
                    </colony-button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : keys.data ? (
        <p className="colony-muted">{t('api.noKeys')}</p>
      ) : null}

      <div className="colony-row page-head">
        <h2>{t('api.hooksTitle')}</h2>
        <colony-button size="sm" onClick={() => setAddingHook(true)}>
          <colony-icon name="plus" size={14}></colony-icon>
          {t('api.addHook')}
        </colony-button>
      </div>
      <p className="colony-muted">{t('api.hooksIntro')}</p>
      {shownHook ? (
        <div className="colony-stack">
          <OneTimeSecret
            label={t('api.newHookToken')}
            value={shownHook.token}
            onDone={() => setShownHook(null)}
          />
          <span className="colony-hint">
            {t('api.hookExample')}
            <code className="secret-value">
              {`curl -X POST -H "X-Colony-Token: <token>" -H "Content-Type: application/json" -d '{"status":"down"}' ${hookUrl(shownHook.id)}`}
            </code>
          </span>
        </div>
      ) : null}
      <ErrorNote error={hooks.error ?? toggle.error ?? rotate.error ?? removeHook.error} />
      {hooks.data?.items.length ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('api.name')}</th>
                <th>{t('api.url')}</th>
                <th>{t('api.received')}</th>
                <th className="end">{t('notifications.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {hooks.data.items.map((h) => (
                <tr key={h.id} data-hook={h.name}>
                  <td>
                    <strong>{h.name}</strong>
                    {!h.enabled ? (
                      <small className="colony-muted"> · {t('notifications.off')}</small>
                    ) : null}
                  </td>
                  <td>
                    <div className="colony-row">
                      <code>{`/api/v1/hooks/${h.id}`}</code>
                      <CopyButton text={hookUrl(h.id)} />
                    </div>
                  </td>
                  <td>
                    {h.lastReceivedAt
                      ? t('api.receivedCount', {
                          count: h.received,
                          when: fmt.relative(h.lastReceivedAt),
                        })
                      : t('api.never')}
                  </td>
                  <td className="end">
                    <div className="colony-row row-end">
                      <colony-button size="sm" variant="ghost" onClick={() => toggle.mutate(h)}>
                        {h.enabled ? t('api.turnOff') : t('api.turnOn')}
                      </colony-button>
                      <colony-button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          ask(
                            t('api.rotateTitle', { name: h.name }),
                            t('api.rotateBody'),
                            t('api.rotate'),
                            () => rotate.mutate(h.id),
                          )
                        }
                      >
                        {t('api.rotate')}
                      </colony-button>
                      <colony-button
                        size="sm"
                        variant="ghost"
                        label={t('notifications.deleteNamed', { name: h.name })}
                        onClick={() =>
                          ask(
                            t('notifications.deleteNamed', { name: h.name }),
                            t('api.deleteHookBody'),
                            t('api.delete'),
                            () => removeHook.mutate(h.id),
                          )
                        }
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
      ) : hooks.data ? (
        <p className="colony-muted">{t('api.noHooks')}</p>
      ) : null}

      {confirm ? (
        <colony-modal open heading={confirm.heading} oncolony-close={() => setConfirm(null)}>
          <p>{confirm.body}</p>
          <div slot="footer" className="colony-row">
            <colony-button variant="ghost" onClick={() => setConfirm(null)}>
              {t('common.cancel')}
            </colony-button>
            <colony-button variant="danger" onClick={confirm.run}>
              {confirm.action}
            </colony-button>
          </div>
        </colony-modal>
      ) : null}
      {adding ? (
        <KeyDialog
          onClose={() => setAdding(false)}
          onMade={(token) => {
            setAdding(false);
            setShownKey(token);
            refreshKeys();
          }}
        />
      ) : null}
      {addingHook ? (
        <HookDialog
          onClose={() => setAddingHook(false)}
          onMade={(id, token) => {
            setAddingHook(false);
            setShownHook({ id, token });
            refreshHooks();
          }}
        />
      ) : null}
    </div>
  );
}

function KeyDialog({ onClose, onMade }: { onClose: () => void; onMade: (token: string) => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<Scope[]>(['read']);
  const [expires, setExpires] = useState('90');
  const save = useMutation({
    mutationFn: () =>
      post<{ token: string }>('/api-keys', {
        name: name.trim(),
        scopes,
        expiresInDays: expires === 'never' ? null : Number(expires),
      }),
    onSuccess: (r) => onMade(r.token),
  });
  return (
    <colony-modal open heading={t('api.addKey')} oncolony-close={onClose}>
      <form
        className="colony-stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field
          label={t('api.name')}
          value={name}
          maxLength={100}
          placeholder={t('api.namePlaceholder')}
          onChange={(e) => setName(e.target.value)}
        />
        <fieldset className="schema-fieldset colony-stack">
          <legend>{t('api.scopes')}</legend>
          {SCOPES.map((s) => (
            <label key={s} className="check">
              <input
                type="checkbox"
                checked={scopes.includes(s)}
                onChange={(e) =>
                  setScopes((cur) => (e.target.checked ? [...cur, s] : cur.filter((x) => x !== s)))
                }
              />
              <span>
                {t(`api.scope.${s}`)} <span className="colony-hint">{t(`api.scopeHint.${s}`)}</span>
              </span>
            </label>
          ))}
          <span className="colony-hint">{t('api.neverAllowed')}</span>
        </fieldset>
        <SelectField
          label={t('api.expires')}
          value={expires}
          onChange={setExpires}
          options={[
            { value: '30', label: t('api.days', { count: 30 }) },
            { value: '90', label: t('api.days', { count: 90 }) },
            { value: '365', label: t('api.days', { count: 365 }) },
            { value: 'never', label: t('api.noExpiry') },
          ]}
        />
        <ErrorNote error={save.error} />
        <div className="colony-row">
          <colony-button type="submit" variant="primary" loading={save.isPending || undefined}>
            {t('api.create')}
          </colony-button>
          <colony-button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </colony-button>
        </div>
      </form>
    </colony-modal>
  );
}

function HookDialog({
  onClose,
  onMade,
}: {
  onClose: () => void;
  onMade: (id: string, token: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const save = useMutation({
    mutationFn: () => post<{ hook: Webhook; token: string }>('/webhooks', { name: name.trim() }),
    onSuccess: (r) => onMade(r.hook.id, r.token),
  });
  return (
    <colony-modal open heading={t('api.addHook')} oncolony-close={onClose}>
      <form
        className="colony-stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field
          label={t('api.name')}
          value={name}
          maxLength={100}
          placeholder={t('api.hookNamePlaceholder')}
          onChange={(e) => setName(e.target.value)}
        />
        <span className="colony-hint">{t('api.hookAlertHint')}</span>
        <ErrorNote error={save.error} />
        <div className="colony-row">
          <colony-button type="submit" variant="primary" loading={save.isPending || undefined}>
            {t('api.create')}
          </colony-button>
          <colony-button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </colony-button>
        </div>
      </form>
    </colony-modal>
  );
}
