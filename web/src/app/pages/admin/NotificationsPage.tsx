import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { del, get, patch, post, put, type Settings } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field, SelectField } from '../../components/Field.js';
import { useFormat } from '../../useFormat.js';

export type Severity = 'info' | 'warning' | 'critical';
export const SEVERITIES: Severity[] = ['info', 'warning', 'critical'];

export const CHANNEL_TYPES = ['discord', 'teams', 'slack', 'ntfy', 'email'] as const;
type ChannelType = (typeof CHANNEL_TYPES)[number];

export interface Channel {
  id: number;
  name: string;
  type: ChannelType;
  config: Record<string, unknown>;
  minSeverity: Severity;
  enabled: boolean;
  /** Gets alerts and modules' notifications for everyone. */
  alerts: boolean;
  /** Also gets this person's own reminders. */
  userId: string | null;
  secrets: Record<string, boolean>;
  lastSentAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
}

interface MaintenanceWindow {
  id: number;
  name: string;
  startsAt: string;
  endsAt: string;
  deviceIds: number[];
  active: boolean;
}

interface DeviceLite {
  id: number;
  name: string;
}

interface UserLite {
  id: string;
  username: string;
}

/**
 * On a public ntfy server the topic's name is all that keeps others from reading it, so Colony
 * proposes one nobody can guess.
 */
function randomTopic(): string {
  const chars = 'abcdefghijkmnpqrstuvwxyz23456789'; // 32: no bias
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  return `colony-${Array.from(bytes, (b) => chars[b % 32]).join('')}`;
}

/** Admin → Notifications: where notifications go, and when to hold them back. */
export function NotificationsPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const channels = useQuery({
    queryKey: ['notification-channels'],
    queryFn: () => get<{ items: Channel[] }>('/notification-channels'),
  });
  const windows = useQuery({
    queryKey: ['maintenance-windows'],
    queryFn: () => get<{ items: MaintenanceWindow[] }>('/maintenance-windows'),
  });
  const devices = useQuery({
    queryKey: ['devices'],
    queryFn: () => get<{ items: DeviceLite[] }>('/devices'),
  });
  const users = useQuery({
    queryKey: ['users'],
    queryFn: () => get<{ items: UserLite[] }>('/users'),
  });
  const [editing, setEditing] = useState<Channel | 'new' | null>(null);
  const [editingWindow, setEditingWindow] = useState<MaintenanceWindow | 'new' | null>(null);
  const [testResult, setTestResult] = useState<{ id: number; ok: boolean; error?: string } | null>(
    null,
  );
  const refresh = () => void qc.invalidateQueries({ queryKey: ['notification-channels'] });
  const refreshWindows = () => void qc.invalidateQueries({ queryKey: ['maintenance-windows'] });
  const test = useMutation({
    mutationFn: (id: number) =>
      post<{ ok: boolean; error?: string }>(`/notification-channels/${id}/test`),
    onSuccess: (r, id) => setTestResult({ id, ...r }),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: number) => del(`/notification-channels/${id}`),
    onSuccess: refresh,
  });
  const removeWindow = useMutation({
    mutationFn: (id: number) => del(`/maintenance-windows/${id}`),
    onSuccess: refreshWindows,
  });
  const deviceName = (id: number) => devices.data?.items.find((d) => d.id === id)?.name ?? `#${id}`;

  const receives = (c: Channel) => {
    const name = c.userId ? users.data?.items.find((u) => u.id === c.userId)?.username : null;
    return (
      [
        ...(c.alerts ? [t(`notifications.receivesAlerts.${c.minSeverity}`)] : []),
        ...(c.userId ? [t('notifications.receivesReminders', { name: name ?? '?' })] : []),
      ].join(' · ') || t('notifications.receivesNothing')
    );
  };

  return (
    <div className="colony-stack">
      <div className="colony-row page-head">
        <h2>{t('notifications.title')}</h2>
        <colony-button variant="primary" size="sm" onClick={() => setEditing('new')}>
          <colony-icon name="plus" size={14}></colony-icon>
          {t('notifications.add')}
        </colony-button>
      </div>
      <p className="colony-muted">{t('notifications.intro')}</p>
      <ErrorNote error={channels.error ?? test.error ?? remove.error} />
      {channels.data?.items.length ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('notifications.name')}</th>
                <th>{t('notifications.type')}</th>
                <th>{t('notifications.receives')}</th>
                <th>{t('notifications.lastResult')}</th>
                <th className="end">{t('notifications.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {channels.data.items.map((c) => (
                <tr key={c.id} data-channel={c.name}>
                  <td>
                    <strong>{c.name}</strong>
                    {!c.enabled ? (
                      <small className="colony-muted"> · {t('notifications.off')}</small>
                    ) : null}
                  </td>
                  <td>{t(`notifications.types.${c.type}`)}</td>
                  <td>{receives(c)}</td>
                  <td>
                    {c.lastError && (!c.lastSentAt || (c.lastErrorAt ?? '') > c.lastSentAt) ? (
                      <colony-status
                        state="down"
                        label={t('notifications.failed')}
                        reason={c.lastError}
                      ></colony-status>
                    ) : c.lastSentAt ? (
                      <colony-status
                        state="up"
                        label={t('notifications.sentAt', { when: fmt.relative(c.lastSentAt) })}
                      ></colony-status>
                    ) : (
                      <span className="colony-muted">{t('notifications.never')}</span>
                    )}
                    {testResult?.id === c.id ? (
                      <div className="colony-muted" role="status">
                        {testResult.ok
                          ? t('notifications.testSent')
                          : t('notifications.testFailed', { error: testResult.error })}
                      </div>
                    ) : c.lastError && (!c.lastSentAt || (c.lastErrorAt ?? '') > c.lastSentAt) ? (
                      <div className="colony-muted">{c.lastError}</div>
                    ) : null}
                  </td>
                  <td className="end">
                    <div className="colony-row row-end channel-actions">
                      <colony-button
                        size="sm"
                        variant="ghost"
                        loading={(test.isPending && test.variables === c.id) || undefined}
                        onClick={() => test.mutate(c.id)}
                      >
                        {t('notifications.test')}
                      </colony-button>
                      <colony-button size="sm" variant="ghost" onClick={() => setEditing(c)}>
                        {t('notifications.edit')}
                      </colony-button>
                      <colony-button
                        size="sm"
                        variant="ghost"
                        label={t('notifications.deleteNamed', { name: c.name })}
                        onClick={() => remove.mutate(c.id)}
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
      ) : channels.data ? (
        <p className="colony-muted">{t('notifications.none')}</p>
      ) : null}
      <LinkAddress />

      <div className="colony-row page-head">
        <h2>{t('maintenance.title')}</h2>
        <colony-button size="sm" onClick={() => setEditingWindow('new')}>
          <colony-icon name="plus" size={14}></colony-icon>
          {t('maintenance.add')}
        </colony-button>
      </div>
      <p className="colony-muted">{t('maintenance.intro')}</p>
      <ErrorNote error={windows.error ?? removeWindow.error} />
      {windows.data?.items.length ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('maintenance.name')}</th>
                <th>{t('maintenance.when')}</th>
                <th>{t('maintenance.covers')}</th>
                <th className="end">{t('notifications.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {windows.data.items.map((w) => (
                <tr key={w.id} data-window={w.name}>
                  <td>
                    <strong>{w.name}</strong>
                    {w.active ? (
                      <>
                        {' '}
                        <colony-badge tone="degraded">{t('maintenance.active')}</colony-badge>
                      </>
                    ) : Date.parse(w.endsAt) < Date.now() ? (
                      <small className="colony-muted"> · {t('maintenance.ended')}</small>
                    ) : null}
                  </td>
                  <td>
                    {fmt.dateTime(w.startsAt)} – {fmt.dateTime(w.endsAt)}
                  </td>
                  <td>
                    {w.deviceIds.length
                      ? w.deviceIds.map(deviceName).join(', ')
                      : t('maintenance.everything')}
                  </td>
                  <td className="end">
                    <div className="colony-row row-end">
                      <colony-button size="sm" variant="ghost" onClick={() => setEditingWindow(w)}>
                        {t('notifications.edit')}
                      </colony-button>
                      <colony-button
                        size="sm"
                        variant="ghost"
                        label={t('notifications.deleteNamed', { name: w.name })}
                        onClick={() => removeWindow.mutate(w.id)}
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
      ) : windows.data ? (
        <p className="colony-muted">{t('maintenance.none')}</p>
      ) : null}

      {editing ? (
        <ChannelDialog
          channel={editing === 'new' ? null : editing}
          users={users.data?.items ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      ) : null}
      {editingWindow ? (
        <WindowDialog
          window={editingWindow === 'new' ? null : editingWindow}
          devices={devices.data?.items ?? []}
          onClose={() => setEditingWindow(null)}
          onSaved={() => {
            setEditingWindow(null);
            refreshWindows();
          }}
        />
      ) : null}
    </div>
  );
}

/** Colony's own address, so that a notification can open the right page. */
function LinkAddress() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => get<Settings>('/settings') });
  const [draft, setDraft] = useState<string | null>(null);
  const stored = settings.data?.linkAddress ?? '';
  const save = useMutation({
    mutationFn: (v: string) => patch<Settings>('/settings', { linkAddress: v.trim() || null }),
    onSuccess: (s) => {
      qc.setQueryData(['settings'], s);
      setDraft(null);
    },
  });
  if (!settings.data) return null;
  return (
    <form
      className="colony-stack link-address"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate(draft ?? stored);
      }}
    >
      <Field
        label={t('notifications.linkAddress')}
        hint={t('notifications.linkAddressHint')}
        type="url"
        placeholder="https://colony.example.com"
        value={draft ?? stored}
        onChange={(e) => setDraft(e.target.value)}
      />
      <ErrorNote error={save.error} />
      {draft !== null && draft !== stored ? (
        <div>
          <colony-button type="submit" size="sm" loading={save.isPending || undefined}>
            {t('common.save')}
          </colony-button>
        </div>
      ) : null}
    </form>
  );
}

function SecretField({
  label,
  stored,
  value,
  onChange,
  hint,
}: {
  label: string;
  stored: boolean;
  value: string | null | undefined;
  onChange: (v: string | null | undefined) => void;
  hint?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="colony-stack secret-field">
      <Field
        label={label}
        type="password"
        autoComplete="new-password"
        placeholder={stored && value !== null ? t('schemaForm.secretStored') : ''}
        value={value ?? ''}
        hint={value === null ? t('schemaForm.secretWillClear') : hint}
        onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
      />
      {stored && value !== null && value === undefined ? (
        <div>
          <colony-button variant="ghost" size="sm" onClick={() => onChange(null)}>
            {t('schemaForm.clearSecret')}
          </colony-button>
        </div>
      ) : null}
    </div>
  );
}

export function ChannelDialog({
  channel,
  users,
  onClose,
  onSaved,
}: {
  channel: Channel | null;
  users: UserLite[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const c = channel?.config ?? {};
  const [type, setType] = useState<Channel['type']>(channel?.type ?? 'discord');
  const [name, setName] = useState(channel?.name ?? '');
  const [minSeverity, setMinSeverity] = useState<Severity>(channel?.minSeverity ?? 'info');
  const [enabled, setEnabled] = useState(channel?.enabled ?? true);
  const [alerts, setAlerts] = useState(channel?.alerts ?? true);
  const [userId, setUserId] = useState(channel?.userId ?? '');
  const [server, setServer] = useState(String(c.server ?? 'https://ntfy.sh'));
  const [topic, setTopic] = useState(() => String(c.topic ?? randomTopic()));
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [url, setUrl] = useState<string | null | undefined>(undefined);
  const [password, setPassword] = useState<string | null | undefined>(undefined);
  const [host, setHost] = useState(String(c.host ?? ''));
  const [port, setPort] = useState(String(c.port ?? '587'));
  const [security, setSecurity] = useState(String(c.security ?? 'starttls'));
  const [username, setUsername] = useState(String(c.username ?? ''));
  const [from, setFrom] = useState(String(c.from ?? ''));
  const [to, setTo] = useState(Array.isArray(c.to) ? (c.to as string[]).join(', ') : '');

  const save = useMutation({
    mutationFn: () => {
      const config =
        type === 'email'
          ? {
              host: host.trim(),
              port: Number(port),
              security,
              ...(username.trim() ? { username: username.trim() } : {}),
              from: from.trim(),
              to: to
                .split(/[,\s]+/)
                .map((x) => x.trim())
                .filter(Boolean),
            }
          : type === 'ntfy'
            ? { server: server.trim(), topic: topic.trim() }
            : {};
      const secrets: Record<string, string | null> = {};
      if (type === 'email') {
        if (password !== undefined) secrets.password = password;
      } else if (type === 'ntfy') {
        if (token !== undefined) secrets.token = token;
      } else if (url !== undefined) secrets.url = url;
      const body = {
        name: name.trim(),
        config,
        secrets,
        minSeverity,
        enabled,
        alerts,
        userId: userId || null,
      };
      return channel
        ? patch(`/notification-channels/${channel.id}`, body)
        : post('/notification-channels', { ...body, type });
    },
    onSuccess: onSaved,
  });

  return (
    <colony-modal
      open
      heading={
        channel ? t('notifications.editTitle', { name: channel.name }) : t('notifications.addTitle')
      }
      oncolony-close={onClose}
    >
      <form
        className="colony-stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {channel ? null : (
          <SelectField
            label={t('notifications.type')}
            value={type}
            onChange={(v) => setType(v as Channel['type'])}
            options={CHANNEL_TYPES.map((x) => ({
              value: x,
              label: t(`notifications.types.${x}`),
            }))}
          />
        )}
        <Field
          label={t('notifications.name')}
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
        />
        {type === 'ntfy' ? (
          <>
            <Field
              label={t('notifications.topic')}
              hint={t('notifications.topicHint')}
              value={topic}
              maxLength={64}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setTopic(e.target.value)}
            />
            <Field
              label={t('notifications.server')}
              hint={t('notifications.serverHint')}
              type="url"
              value={server}
              onChange={(e) => setServer(e.target.value)}
            />
            <SecretField
              label={t('notifications.token')}
              hint={t('notifications.tokenHint')}
              stored={channel?.secrets.token === true}
              value={token}
              onChange={setToken}
            />
          </>
        ) : type !== 'email' ? (
          <SecretField
            label={t('notifications.webhookUrl')}
            hint={t(`notifications.webhookHints.${type}`)}
            stored={channel?.secrets.url === true}
            value={url}
            onChange={setUrl}
          />
        ) : (
          <>
            <div className="field-pair">
              <Field
                label={t('notifications.host')}
                value={host}
                onChange={(e) => setHost(e.target.value)}
              />
              <Field
                label={t('notifications.port')}
                type="number"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </div>
            <SelectField
              label={t('notifications.security')}
              value={security}
              onChange={setSecurity}
              options={['starttls', 'tls', 'none'].map((s) => ({
                value: s,
                label: t(`notifications.securities.${s}`),
              }))}
            />
            <Field
              label={t('notifications.username')}
              value={username}
              autoComplete="off"
              hint={t('notifications.usernameHint')}
              onChange={(e) => setUsername(e.target.value)}
            />
            <SecretField
              label={t('notifications.password')}
              stored={channel?.secrets.password === true}
              value={password}
              onChange={setPassword}
            />
            <Field
              label={t('notifications.from')}
              type="email"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
            <Field
              label={t('notifications.to')}
              value={to}
              hint={t('notifications.toHint')}
              onChange={(e) => setTo(e.target.value)}
            />
          </>
        )}
        <label className="check">
          <input type="checkbox" checked={alerts} onChange={(e) => setAlerts(e.target.checked)} />
          <span>{t('notifications.alerts')}</span>
        </label>
        {alerts ? (
          <SelectField
            label={t('notifications.minSeverity')}
            value={minSeverity}
            onChange={(v) => setMinSeverity(v as Severity)}
            hint={t('notifications.minSeverityHint')}
            options={SEVERITIES.map((s) => ({ value: s, label: t(`notifications.severity.${s}`) }))}
          />
        ) : null}
        <SelectField
          label={t('notifications.reminders')}
          value={userId}
          onChange={setUserId}
          hint={t('notifications.remindersHint')}
          options={[
            { value: '', label: t('notifications.remindersNobody') },
            ...users.map((u) => ({ value: u.id, label: u.username })),
          ]}
        />
        <label className="check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <span>{t('notifications.enabled')}</span>
        </label>
        <ErrorNote error={save.error} />
        <div className="colony-row">
          <colony-button type="submit" variant="primary" loading={save.isPending || undefined}>
            {t('common.save')}
          </colony-button>
          <colony-button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </colony-button>
        </div>
      </form>
    </colony-modal>
  );
}

/** `datetime-local` value (this browser's time zone) for an ISO time. */
function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const off = d.getTimezoneOffset() * 60_000;
  return new Date(d.getTime() - off).toISOString().slice(0, 16);
}

function WindowDialog({
  window: w,
  devices,
  onClose,
  onSaved,
}: {
  window: MaintenanceWindow | null;
  devices: DeviceLite[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(w?.name ?? '');
  const [startsAt, setStartsAt] = useState(toLocalInput(w?.startsAt ?? new Date().toISOString()));
  const [endsAt, setEndsAt] = useState(
    toLocalInput(w?.endsAt ?? new Date(Date.now() + 2 * 3_600_000).toISOString()),
  );
  const [deviceIds, setDeviceIds] = useState<number[]>(w?.deviceIds ?? []);
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(),
        startsAt: new Date(startsAt).toISOString(),
        endsAt: new Date(endsAt).toISOString(),
        deviceIds,
      };
      return w ? put(`/maintenance-windows/${w.id}`, body) : post('/maintenance-windows', body);
    },
    onSuccess: onSaved,
  });
  return (
    <colony-modal
      open
      heading={w ? t('maintenance.editTitle', { name: w.name }) : t('maintenance.addTitle')}
      oncolony-close={onClose}
    >
      <form
        className="colony-stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field
          label={t('maintenance.name')}
          value={name}
          maxLength={100}
          placeholder={t('maintenance.namePlaceholder')}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="field-pair">
          <Field
            label={t('maintenance.startsAt')}
            type="datetime-local"
            value={startsAt}
            onChange={(e) => setStartsAt(e.target.value)}
          />
          <Field
            label={t('maintenance.endsAt')}
            type="datetime-local"
            value={endsAt}
            onChange={(e) => setEndsAt(e.target.value)}
          />
        </div>
        <span className="colony-hint">{t('maintenance.timeHint')}</span>
        <fieldset className="schema-fieldset colony-stack">
          <legend>{t('maintenance.covers')}</legend>
          <span className="colony-hint">{t('maintenance.coversHint')}</span>
          {devices.map((d) => (
            <label key={d.id} className="check">
              <input
                type="checkbox"
                checked={deviceIds.includes(d.id)}
                onChange={(e) =>
                  setDeviceIds((ids) =>
                    e.target.checked ? [...ids, d.id] : ids.filter((x) => x !== d.id),
                  )
                }
              />
              <span>{d.name}</span>
            </label>
          ))}
        </fieldset>
        <ErrorNote error={save.error} />
        <div className="colony-row">
          <colony-button type="submit" variant="primary" loading={save.isPending || undefined}>
            {t('common.save')}
          </colony-button>
          <colony-button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </colony-button>
        </div>
      </form>
    </colony-modal>
  );
}
