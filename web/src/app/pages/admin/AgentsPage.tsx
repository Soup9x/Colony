import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { del, get, patch, post, put } from '../../api.js';
import { CopyButton } from '../../components/CopyButton.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field } from '../../components/Field.js';
import {
  agentCommands,
  useAgents,
  useDevices,
  type Agent,
  type AgentConnection,
} from '../../devices/data.js';
import { agentVersion, isDevVersion } from '../../updates.js';
import { useFormat } from '../../useFormat.js';

export const useAgentConnection = () =>
  useQuery({
    queryKey: ['agents', 'connection'],
    queryFn: () => get<AgentConnection>('/agents/connection'),
  });

interface AddressCheck {
  url: string;
  resolves: boolean;
  responds: boolean;
  problem: string | null;
}

/** Candidate addresses for install commands: this page's, the LAN one, or typed in. */
function useAddressChoices(lanUrl: string | null | undefined) {
  const page = window.location.origin;
  return [
    { id: 'lan', url: lanUrl && lanUrl !== page ? lanUrl : null },
    { id: 'page', url: page },
  ].filter((c): c is { id: 'lan' | 'page'; url: string } => Boolean(c.url));
}

/**
 * Which address agents use. Hosts must reach it, which a public name that only resolves for
 * this browser (or not yet at all) doesn't guarantee, so the server checks it and says so.
 */
function AddressPicker({
  value,
  onChange,
  lanUrl,
}: {
  value: string;
  onChange: (url: string) => void;
  lanUrl: string | null | undefined;
}) {
  const { t } = useTranslation();
  const choices = useAddressChoices(lanUrl);
  const known = choices.some((c) => c.url === value);
  const [other, setOther] = useState(!known);
  const [typed, setTyped] = useState(known ? '' : value);
  const check = useQuery({
    queryKey: ['agents', 'check-address', value],
    queryFn: () => post<AddressCheck>('/agents/check-address', { url: value }),
    enabled: Boolean(value),
    staleTime: 30_000,
    retry: false,
  });
  return (
    <div className="colony-field">
      <label htmlFor="agent-address">{t('agents.address')}</label>
      <select
        id="agent-address"
        className="colony-select"
        value={other ? 'other' : value}
        onChange={(e) => {
          if (e.target.value === 'other') {
            setOther(true);
            if (typed) onChange(typed);
          } else {
            setOther(false);
            onChange(e.target.value);
          }
        }}
      >
        {choices.map((c) => (
          <option key={c.id} value={c.url}>
            {t(c.id === 'lan' ? 'agents.addressLan' : 'agents.addressPage', { url: c.url })}
          </option>
        ))}
        <option value="other">{t('agents.addressOther')}</option>
      </select>
      {other ? (
        <input
          className="colony-input"
          aria-label={t('agents.addressOther')}
          placeholder="http://192.168.1.10:8080"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onBlur={() => typed && onChange(typed.trim())}
        />
      ) : null}
      <small className="colony-muted">{t('agents.addressHint')}</small>
      {check.data && !check.data.responds ? (
        <div className="callout warn" role="alert">
          <colony-icon name="alert" size={18}></colony-icon>
          <p>
            {check.data.problem} {t('agents.addressProblem')}
          </p>
        </div>
      ) : check.data?.responds ? (
        <small className="colony-muted">
          <colony-icon name="check" size={12}></colony-icon> {t('agents.addressOk')}
        </small>
      ) : null}
    </div>
  );
}

/** Online / offline / revoked, as a status dot with a label. */
export function AgentState({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  if (agent.revokedAt) return <colony-status state="unknown" label={t('agents.revoked')} />;
  if (!agent.online) return <colony-status state="down" label={t('agents.offline')} />;
  if (!agent.compatible) return <colony-status state="degraded" label={t('agents.needsUpdate')} />;
  return <colony-status state="up" label={t('agents.online')} />;
}

/**
 * Admin → Agents: enrolled agents, their state, updates, revoke; and the install-command
 * generator (SPEC: install one-liners in the UI for each OS).
 */
export function AgentsPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const agents = useAgents();
  const conn = useAgentConnection();
  const refresh = () => void qc.invalidateQueries({ queryKey: ['agents'] });
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState<Agent | null>(null);
  const [removing, setRemoving] = useState<Agent | null>(null);

  const update = useMutation({
    mutationFn: (id: string) => post(`/agents/${id}/update`),
    onSuccess: refresh,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => post(`/agents/${id}/revoke`),
    onSuccess: () => {
      setRemoving(null);
      refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => del(`/agents/${id}`),
    onSuccess: () => {
      setRemoving(null);
      refresh();
      void qc.invalidateQueries({ queryKey: ['devices'] });
    },
  });
  const autoUpdate = useMutation({
    mutationFn: (on: boolean) => put('/agents/settings', { autoUpdate: on }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['agents', 'connection'] }),
  });

  const items = agents.data?.items ?? [];
  return (
    <div className="colony-stack">
      <div className="colony-row page-head">
        <h2>{t('agents.title')}</h2>
        <colony-button variant="primary" size="sm" onClick={() => setAdding(true)}>
          <colony-icon name="plus" size={14}></colony-icon>
          {t('agents.add')}
        </colony-button>
      </div>
      <p className="colony-muted">{t('agents.intro')}</p>
      <p className="colony-muted">{t('agents.fleetHint')}</p>
      <ErrorNote error={agents.error ?? update.error} />

      {items.length ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('agents.name')}</th>
                <th>{t('agents.state')}</th>
                <th>{t('agents.system')}</th>
                <th>{t('agents.version')}</th>
                <th>{t('agents.reads.column')}</th>
                <th>{t('agents.lastSeen')}</th>
                <th className="end">{t('users.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((a) => (
                <tr key={a.id} data-agent={a.name}>
                  <td>
                    {a.deviceId ? (
                      <Link to={`/devices/${a.deviceId}`}>
                        <strong>{a.name}</strong>
                      </Link>
                    ) : (
                      <strong>{a.name}</strong>
                    )}
                    {a.hostname && a.hostname !== a.name ? (
                      <small className="colony-muted"> · {a.hostname}</small>
                    ) : null}
                  </td>
                  <td>
                    <AgentState agent={a} />
                  </td>
                  <td>
                    {a.osName ?? a.os ?? '—'}
                    {a.arch ? <small className="colony-muted"> · {a.arch}</small> : null}
                    {a.container ? (
                      <small className="colony-muted"> · {t('agents.docker')}</small>
                    ) : null}
                  </td>
                  <td>
                    <span title={isDevVersion(a.version) ? t('agents.devBuildHint') : undefined}>
                      {agentVersion(a.version, t)}
                    </span>
                    {a.update?.state === 'failed' || a.update?.state === 'rejected' ? (
                      <div>
                        <small className="colony-error" title={a.update.error}>
                          {t(
                            a.update.state === 'failed'
                              ? 'agents.updateFailed'
                              : 'agents.updateRejected',
                            { version: agentVersion(a.update.version, t) },
                          )}
                        </small>
                      </div>
                    ) : null}
                  </td>
                  <td>
                    <ReadsSummary agent={a} />
                  </td>
                  <td>
                    {a.online
                      ? a.uptimeSec != null
                        ? t('agents.upFor', { time: fmt.duration(a.uptimeSec * 1000) })
                        : t('agents.now')
                      : a.lastSeenAt
                        ? fmt.relative(a.lastSeenAt)
                        : t('agents.never')}
                  </td>
                  <td className="end">
                    <div className="colony-row row-end">
                      {a.updateBlocked && a.online ? (
                        <span className="colony-muted">
                          {t(`agents.updateBlocked.${a.updateBlocked}`)}
                        </span>
                      ) : null}
                      {a.updateAvailable && a.online ? (
                        <colony-button
                          size="sm"
                          loading={(update.isPending && update.variables === a.id) || undefined}
                          onClick={() => update.mutate(a.id)}
                        >
                          {t('agents.updateTo', { version: agentVersion(a.updateAvailable, t) })}
                        </colony-button>
                      ) : null}
                      {/* A host is named on its device page; only an agent without one is named here. */}
                      {!a.revokedAt && !a.deviceId ? (
                        <colony-button size="sm" variant="ghost" onClick={() => setRenaming(a)}>
                          {t('agents.rename')}
                        </colony-button>
                      ) : null}
                      <colony-button size="sm" variant="ghost" onClick={() => setRemoving(a)}>
                        {a.revokedAt ? t('agents.delete') : t('agents.revoke')}
                      </colony-button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : agents.isSuccess ? (
        <div className="callout">
          <colony-icon name="server" size={18}></colony-icon>
          <p>{t('agents.empty')}</p>
        </div>
      ) : null}

      {conn.data ? (
        <label className="check">
          <input
            type="checkbox"
            checked={conn.data.autoUpdate}
            disabled={autoUpdate.isPending}
            onChange={(e) => autoUpdate.mutate(e.target.checked)}
          />
          <span>
            {t('agents.autoUpdate')}
            <small className="colony-muted">
              {' '}
              {conn.data.builds
                ? t('agents.autoUpdateHint', { version: conn.data.builds.version })
                : t('agents.noBuilds')}
            </small>
          </span>
        </label>
      ) : null}
      <ErrorNote error={autoUpdate.error} />

      {adding ? <AddAgentDialog onClose={() => setAdding(false)} /> : null}
      {renaming ? (
        <RenameDialog
          agent={renaming}
          onClose={() => setRenaming(null)}
          onDone={() => {
            setRenaming(null);
            refresh();
          }}
        />
      ) : null}
      {removing ? (
        <colony-modal
          open
          heading={t(removing.revokedAt ? 'agents.deleteTitle' : 'agents.revokeTitle', {
            name: removing.name,
          })}
          oncolony-close={() => setRemoving(null)}
        >
          <div className="colony-stack">
            <p>{t(removing.revokedAt ? 'agents.deleteBody' : 'agents.revokeBody')}</p>
            <ErrorNote error={revoke.error ?? remove.error} />
            <div className="colony-row">
              {removing.revokedAt ? (
                <colony-button
                  variant="danger"
                  loading={remove.isPending || undefined}
                  onClick={() => remove.mutate(removing.id)}
                >
                  {t('agents.delete')}
                </colony-button>
              ) : (
                <colony-button
                  variant="danger"
                  loading={revoke.isPending || undefined}
                  onClick={() => revoke.mutate(removing.id)}
                >
                  {t('agents.revoke')}
                </colony-button>
              )}
              <colony-button variant="ghost" onClick={() => setRemoving(null)}>
                {t('common.cancel')}
              </colony-button>
            </div>
          </div>
        </colony-modal>
      ) : null}
    </div>
  );
}

/** In the list: what the agent reads, and how many things are waiting on the host. */
function ReadsSummary({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  if (agent.revokedAt) return <>—</>;
  const name = (n: string) => t(`agents.reads.names.${n}`, { defaultValue: n });
  // A speed test that is switched off here isn't read, and isn't waiting for anything either.
  const on = agent.reads.filter(
    (r) => r.state === 'on' && !(r.name === 'speedtest' && agent.speedtest?.enabled === false),
  );
  const waiting = agent.reads.filter(
    (r) => r.state !== 'on' && !r.locked && !r.unassigned && r.modules.length > 0,
  );
  return (
    <>
      {on.length ? on.map((r) => name(r.name)).join(', ') : '—'}
      {waiting.length ? (
        <div>
          <small className="colony-error">
            {t('agents.reads.waiting', { what: waiting.map((r) => name(r.name)).join(', ') })}
          </small>
        </div>
      ) : null}
    </>
  );
}

function RenameDialog({
  agent,
  onClose,
  onDone,
}: {
  agent: Agent;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(agent.name);
  const save = useMutation({
    mutationFn: () => patch(`/agents/${agent.id}`, { name }),
    onSuccess: onDone,
  });
  return (
    <colony-modal open heading={t('agents.renameTitle')} oncolony-close={onClose}>
      <form
        className="colony-stack"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field
          label={t('agents.name')}
          value={name}
          maxLength={100}
          required
          onChange={(e) => setName(e.target.value)}
        />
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

type Platform = 'linux' | 'windows' | 'docker';

/** Generates a one-time token and shows the install commands; reused by device pages. */
export function AddAgentDialog({
  deviceId,
  onClose,
}: {
  /** Link the new agent to this device instead of creating one. */
  deviceId?: number;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <colony-modal open heading={t('agents.addTitle')} oncolony-close={onClose}>
      <AgentInstaller deviceId={deviceId} />
      <div slot="footer" className="colony-row">
        <colony-button variant="ghost" onClick={onClose}>
          {t('common.close')}
        </colony-button>
      </div>
    </colony-modal>
  );
}

/** The command generator itself (also used inline by the first-run wizard). */
export function AgentInstaller({
  deviceId,
  onConnected,
}: {
  deviceId?: number;
  onConnected?: (agent: Agent) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const conn = useAgentConnection();
  const devices = useDevices();
  const agents = useAgents();
  const [platform, setPlatform] = useState<Platform>('linux');
  const [allowActions, setAllowActions] = useState(false);
  const [selfUpdate, setSelfUpdate] = useState(true);
  const [linkTo, setLinkTo] = useState<number | ''>(deviceId ?? '');
  // Default: the LAN address when the installer recorded one (hosts on the LAN can reach it
  // even when a public name doesn't resolve yet), else this page's address.
  const [address, setAddress] = useState<string | null>(null);
  const chosen = address ?? conn.data?.lanUrl ?? window.location.origin;
  const token = useMutation({
    mutationFn: () =>
      post<{ token: string; expiresAt: string }>('/agents/tokens', {
        deviceId: linkTo === '' ? null : linkTo,
      }),
  });
  const known = useRef<Set<string> | null>(null);

  // Remember who was there when the token was made; the newcomer is "ours".
  useEffect(() => {
    if (token.data && agents.data && !known.current) {
      known.current = new Set(agents.data.items.map((a) => a.id));
    }
  }, [token.data, agents.data]);
  const joined = useMemo(
    () =>
      known.current && agents.data
        ? (agents.data.items.find((a) => !known.current!.has(a.id)) ?? null)
        : null,
    [agents.data],
  );
  // While waiting for the new agent, ask again every few seconds: the live updates that
  // refresh the list elsewhere aren't running in the first-run wizard.
  const waiting = Boolean(token.data) && !joined;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void qc.invalidateQueries({ queryKey: ['agents'] }), 3000);
    return () => clearInterval(timer);
  }, [waiting, qc]);
  useEffect(() => {
    if (joined) {
      void qc.invalidateQueries({ queryKey: ['devices'] });
      onConnected?.(joined);
    }
    // onConnected is a prop callback; only a new agent should fire it.
  }, [joined]);

  const cmds =
    conn.data && token.data
      ? agentCommands(chosen, conn.data, token.data.token, allowActions, selfUpdate)
      : null;
  const free = (devices.data?.items ?? []).filter((d) => !d.agentId || d.id === deviceId);

  if (conn.data && !conn.data.builds) {
    return (
      <div className="colony-stack">
        <p className="colony-muted">{t('agents.noBuilds')}</p>
      </div>
    );
  }
  return (
    <div className="colony-stack agent-installer">
      {!token.data ? (
        <>
          <p className="colony-muted">{t('agents.addIntro')}</p>
          {conn.data ? (
            <AddressPicker value={chosen} onChange={setAddress} lanUrl={conn.data.lanUrl} />
          ) : null}
          <label className="check">
            <input
              type="checkbox"
              checked={allowActions}
              onChange={(e) => setAllowActions(e.target.checked)}
            />
            <span>
              {t('agents.allowActions')}
              <small className="colony-muted"> {t('agents.allowActionsHint')}</small>
            </span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={selfUpdate}
              onChange={(e) => setSelfUpdate(e.target.checked)}
            />
            <span>
              {t('agents.selfUpdate')}
              <small className="colony-muted"> {t('agents.selfUpdateHint')}</small>
            </span>
          </label>
          {deviceId === undefined ? (
            <div className="colony-field">
              <label htmlFor="agent-link-device">{t('agents.linkDevice')}</label>
              <select
                id="agent-link-device"
                className="colony-select"
                value={linkTo}
                onChange={(e) => setLinkTo(e.target.value ? Number(e.target.value) : '')}
              >
                <option value="">{t('agents.newDevice')}</option>
                {free.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <ErrorNote error={conn.error ?? token.error} />
          <div className="colony-row">
            <colony-button
              variant="primary"
              loading={token.isPending || conn.isPending || undefined}
              onClick={() => token.mutate()}
            >
              {t('agents.showCommands')}
            </colony-button>
          </div>
        </>
      ) : cmds ? (
        <>
          <div className="tab-row" role="tablist">
            {(['linux', 'windows', 'docker'] as const).map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={platform === k}
                onClick={() => setPlatform(k)}
              >
                {t(`agents.platforms.${k}`)}
              </button>
            ))}
          </div>
          <AddressPicker value={chosen} onChange={setAddress} lanUrl={conn.data?.lanUrl} />
          <p className="colony-muted">{t(`agents.howTo.${platform}`)}</p>
          {platform === 'docker' && cmds.dockerSocket ? (
            <div className="callout warn">
              <colony-icon name="alert" size={18}></colony-icon>
              <p>{t('agents.dockerSocket')}</p>
            </div>
          ) : null}
          {platform === 'docker' && conn.data?.localBuild ? (
            <div className="callout">
              <colony-icon name="info" size={18}></colony-icon>
              <p>{t('agents.localImage', { image: conn.data.dockerImage })}</p>
            </div>
          ) : null}
          <pre className="command-block" aria-label={t('agents.command')}>
            <code>{cmds[platform]}</code>
          </pre>
          <div className="colony-row">
            <CopyButton text={cmds[platform]} />
            <small className="colony-muted">{t('agents.tokenExpires')}</small>
          </div>
          {joined ? (
            <div className="callout ok" role="status">
              <colony-icon name="check" size={18}></colony-icon>
              <p>
                {t('agents.connected', { name: joined.name })}{' '}
                {joined.deviceId ? (
                  <Link to={`/devices/${joined.deviceId}`}>{t('agents.openDevice')}</Link>
                ) : null}
              </p>
            </div>
          ) : (
            <p className="colony-muted waiting" role="status">
              {t('agents.waiting')}
            </p>
          )}
          {!cmds.pinned ? null : <small className="colony-muted">{t('agents.pinnedHint')}</small>}
        </>
      ) : null}
    </div>
  );
}
