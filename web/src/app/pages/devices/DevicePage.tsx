import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { del, get, post, type ActivityItem } from '../../api.js';
import { useMe } from '../../auth.js';
import { loadFrontend, runAction } from '../../board/modules.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { FullPageMessage } from '../../components/FullPageMessage.js';
import {
  useAgents,
  useDevices,
  useDeviceSections,
  useDeviceStatus,
  useDeviceTypes,
  type Agent,
  type Device,
  type DeviceSection,
} from '../../devices/data.js';
import { DeviceWindows, type DeviceWindow } from '../../devices/DeviceWindows.js';
import { AgentReads } from '../../devices/AgentReads.js';
import { agentVersion } from '../../updates.js';
import { useFormat } from '../../useFormat.js';
import { slimScrollbars } from '../../scrollbars.js';
import { AddAgentDialog, AgentState } from '../admin/AgentsPage.js';
import { DeviceDialog, typeIcon } from './DevicesPage.js';
import './devices.css';

/**
 * `/devices/:id`: one device. Its status, its agent, the devices under it, sections from
 * modules (manifest.deviceSections) and, for admins, a timeline of what happened to it.
 */
export function DevicePage() {
  const { id = '' } = useParams();
  // Another device starts afresh: nothing half-arranged carries over.
  return <DeviceView key={id} id={Number(id)} />;
}

function DeviceView({ id }: { id: number }) {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = me.data?.user.role === 'admin';
  const navigate = useNavigate();
  const qc = useQueryClient();
  const devices = useDevices();
  const types = useDeviceTypes();
  const status = useDeviceStatus();
  const agents = useAgents();
  const device = devices.data?.items.find((d) => d.id === id);
  const agent = device?.agentId
    ? agents.data?.items.find((a) => a.id === device.agentId)
    : undefined;
  const [editing, setEditing] = useState(false);
  const [arranging, setArranging] = useState(false);
  const { sections, ready } = useSections(device);
  const [installing, setInstalling] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const refreshAgents = () => void qc.invalidateQueries({ queryKey: ['agents'] });
  const update = useMutation({
    mutationFn: (agentId: string) => post(`/agents/${agentId}/update`),
    onSuccess: refreshAgents,
  });
  const revoke = useMutation({
    mutationFn: (agentId: string) => post(`/agents/${agentId}/revoke`),
    onSuccess: () => {
      setRevoking(false);
      refreshAgents();
    },
  });
  const remove = useMutation({
    mutationFn: () => del(`/devices/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['devices'] });
      void navigate('/devices');
    },
  });

  useEffect(() => {
    if (device) document.title = `${device.name} · Colony`;
  }, [device]);

  if (!device) {
    return devices.isPending ? (
      <FullPageMessage loading />
    ) : (
      <FullPageMessage error={devices.error ?? new Error(t('devices.notFound'))} />
    );
  }
  const s = status.data?.items.find((x) => x.id === id);
  const type = types.data?.items.find((x) => x.id === device.typeId);
  const parent = devices.data?.items.find((d) => d.id === device.parentId);
  const children = devices.data?.items.filter((d) => d.parentId === id) ?? [];

  const windows: DeviceWindow[] = [
    {
      key: 'core.agent',
      title: t('devices.agentCard'),
      wide: false,
      empty: false,
      content: agent ? (
        <div className="colony-stack">
          <AgentDetails agent={agent} />
          {isAdmin ? (
            <>
              {agent.update?.state === 'failed' || agent.update?.state === 'rejected' ? (
                <small className="colony-error">
                  {t(
                    agent.update.state === 'failed'
                      ? 'agents.updateFailed'
                      : 'agents.updateRejected',
                    { version: agentVersion(agent.update.version, t) },
                  )}
                  {agent.update.error ? `: ${agent.update.error}` : ''}
                </small>
              ) : null}
              {agent.updateBlocked && agent.online ? (
                <small className="colony-muted">
                  {t(`agents.updateBlocked.${agent.updateBlocked}`)}
                </small>
              ) : null}
              <ErrorNote error={update.error} />
              <div className="colony-row">
                {agent.updateAvailable && agent.online ? (
                  <colony-button
                    size="sm"
                    variant="primary"
                    loading={update.isPending || undefined}
                    onClick={() => update.mutate(agent.id)}
                  >
                    {t('agents.updateTo', { version: agentVersion(agent.updateAvailable, t) })}
                  </colony-button>
                ) : null}
                <colony-button size="sm" onClick={() => setInstalling(true)}>
                  <colony-icon name="terminal" size={14}></colony-icon>
                  {t('devices.reinstallAgent')}
                </colony-button>
                {!agent.revokedAt ? (
                  <colony-button size="sm" variant="ghost" onClick={() => setRevoking(true)}>
                    {t('agents.revoke')}
                  </colony-button>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
      ) : (
        <div className="colony-stack">
          <p className="colony-muted">{t('devices.noAgent')}</p>
          {isAdmin ? (
            <div>
              <colony-button size="sm" onClick={() => setInstalling(true)}>
                <colony-icon name="terminal" size={14}></colony-icon>
                {t('devices.installAgent')}
              </colony-button>
            </div>
          ) : null}
        </div>
      ),
    },
    ...(agent && !agent.revokedAt
      ? [
          {
            key: 'core.reads',
            title: t('agents.reads.title'),
            wide: false,
            empty: false,
            content: <AgentReads agent={agent} admin={isAdmin} />,
          },
        ]
      : []),
    ...(children.length || device.notes
      ? [
          {
            key: 'core.details',
            title: t('devices.details'),
            wide: false,
            empty: false,
            content: (
              <div className="colony-stack">
                {device.notes ? <p className="device-notes">{device.notes}</p> : null}
                {children.length ? (
                  <div>
                    <div className="field-caption">{t('devices.children')}</div>
                    <ul className="device-children">
                      {children.map((c) => (
                        <li key={c.id}>
                          <colony-status
                            state={
                              status.data?.items.find((x) => x.id === c.id)?.state ?? 'unknown'
                            }
                          />
                          <Link to={`/devices/${c.id}`}>{c.name}</Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ),
          },
        ]
      : []),
    ...sections.map((s) => ({
      key: s.section.key,
      title: s.section.title,
      wide: s.section.wide ?? false,
      empty: s.empty,
      content: <SectionHost section={s.section} device={device} />,
    })),
    ...(isAdmin
      ? [
          {
            key: 'core.timeline',
            title: t('devices.timeline'),
            wide: true,
            empty: false,
            content: <Timeline device={device} />,
          },
        ]
      : []),
  ];

  return (
    <main className="page device-page" data-device={device.name}>
      <nav className="crumbs">
        <Link to="/devices">
          <colony-icon name="arrow-left" size={14}></colony-icon>
          {t('devices.title')}
        </Link>
      </nav>
      <header className="device-head">
        <colony-icon name={typeIcon(types.data?.items, device.typeId)} size={28}></colony-icon>
        <div className="device-title">
          <h1>{device.name}</h1>
          <div className="colony-row device-meta">
            <colony-status
              state={s?.state ?? 'unknown'}
              reason={s?.reason ?? undefined}
              variant="pill"
              label={t(`status.${s?.state ?? 'unknown'}`)}
            />
            <span className="colony-muted">{type?.name ?? t('devices.unknownType')}</span>
            {device.address ? <code>{device.address}</code> : null}
            {parent ? (
              <span className="colony-muted">
                {t('devices.inside')} <Link to={`/devices/${parent.id}`}>{parent.name}</Link>
              </span>
            ) : null}
            {device.tags.map((tag) => (
              <colony-badge key={tag}>{tag}</colony-badge>
            ))}
          </div>
          {s?.reason && s.state !== 'up' ? <p className="colony-muted">{s.reason}</p> : null}
        </div>
        {isAdmin ? (
          <div className="colony-row">
            {arranging ? null : (
              <colony-button size="sm" onClick={() => setArranging(true)}>
                <colony-icon name="grip" size={14}></colony-icon>
                {t('devices.layout.edit')}
              </colony-button>
            )}
            <colony-button size="sm" onClick={() => setEditing(true)}>
              <colony-icon name="edit" size={14}></colony-icon>
              {t('devices.edit')}
            </colony-button>
            <colony-button size="sm" variant="ghost" onClick={() => setRemoving(true)}>
              <colony-icon name="trash" size={14}></colony-icon>
              {t('devices.delete')}
            </colony-button>
          </div>
        ) : null}
      </header>

      {ready ? (
        <DeviceWindows
          device={device}
          windows={windows}
          editing={arranging}
          onDone={() => setArranging(false)}
        />
      ) : null}

      {editing ? <DeviceDialog device={device} onClose={() => setEditing(false)} /> : null}
      {installing ? (
        <AddAgentDialog deviceId={device.id} onClose={() => setInstalling(false)} />
      ) : null}
      {revoking && agent ? (
        <colony-modal
          open
          heading={t('agents.revokeTitle', { name: device.name })}
          oncolony-close={() => setRevoking(false)}
        >
          <div className="colony-stack">
            <p>{t('agents.revokeBody')}</p>
            <ErrorNote error={revoke.error} />
            <div className="colony-row">
              <colony-button
                variant="danger"
                loading={revoke.isPending || undefined}
                onClick={() => revoke.mutate(agent.id)}
              >
                {t('agents.revoke')}
              </colony-button>
              <colony-button variant="ghost" onClick={() => setRevoking(false)}>
                {t('common.cancel')}
              </colony-button>
            </div>
          </div>
        </colony-modal>
      ) : null}
      {removing ? (
        <colony-modal
          open
          heading={t('devices.deleteTitle', { name: device.name })}
          oncolony-close={() => setRemoving(false)}
        >
          <div className="colony-stack">
            <p>{t(agent ? 'devices.deleteBodyAgent' : 'devices.deleteBody')}</p>
            <ErrorNote error={remove.error} />
            <div className="colony-row">
              <colony-button
                variant="danger"
                loading={remove.isPending || undefined}
                onClick={() => remove.mutate()}
              >
                {t('devices.delete')}
              </colony-button>
              <colony-button variant="ghost" onClick={() => setRemoving(false)}>
                {t('common.cancel')}
              </colony-button>
            </div>
          </div>
        </colony-modal>
      ) : null}
    </main>
  );
}

function AgentDetails({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const rows: [string, React.ReactNode][] = [
    [t('agents.state'), <AgentState key="s" agent={agent} />],
    [
      t('agents.system'),
      `${agent.osName ?? agent.os ?? '—'}${agent.arch ? ` · ${agent.arch}` : ''}`,
    ],
    [t('agents.uptime'), agent.uptimeSec != null ? fmt.duration(agent.uptimeSec * 1000) : '—'],
    [t('agents.version'), agentVersion(agent.version, t)],
    [
      t('agents.runsAs'),
      agent.container
        ? t('agents.docker')
        : agent.platform
          ? t(`agents.platformNames.${agent.platform}`, { defaultValue: agent.platform })
          : '—',
    ],
    [t('agents.actions'), agent.allowActions ? t('agents.actionsAllowed') : t('agents.readOnly')],
    [
      t('agents.selfUpdateFact'),
      agent.container
        ? t('agents.selfUpdateDocker')
        : agent.selfUpdate && agent.canUpdate
          ? t('agents.selfUpdateOn')
          : t('agents.selfUpdateOff'),
    ],
    ...(agent.domainController
      ? ([[t('agents.role'), t('agents.domainController')]] as [string, string][])
      : []),
    [
      t('agents.lastSeen'),
      agent.online
        ? t('agents.now')
        : agent.lastSeenAt
          ? fmt.relative(agent.lastSeenAt)
          : t('agents.never'),
    ],
  ];
  return (
    <dl className="device-facts">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** How long the page waits for modules to say what they have before it shows without them. */
const SECTIONS_WAIT_MS = 1500;

/** A section's data for this device, from its module's provider. */
const sectionData = (section: DeviceSection, deviceId: number) => ({
  queryKey: ['device-sections', 'data', section.key, deviceId],
  queryFn: () =>
    get<{ data: unknown }>(
      `/device-sections/${encodeURIComponent(section.key)}/data?deviceId=${deviceId}`,
    ).then((r) => r.data),
  enabled: Boolean(section.provider),
  refetchInterval: 30_000,
});

/**
 * The sections modules add to this device's page (by device type and agent), and which have
 * nothing to show on it: the module said so (`empty: true` in its data), or hasn't answered.
 */
function useSections(device: Device | undefined) {
  const all = useDeviceSections();
  const mine = !device
    ? []
    : (all.data?.items ?? []).filter(
        (s) =>
          (!s.deviceTypes?.length || (device.typeId && s.deviceTypes.includes(device.typeId))) &&
          (!s.agentOnly || device.agentId),
      );
  const data = useQueries({ queries: mine.map((s) => sectionData(s, device!.id)) });
  const waiting = (i: number) => Boolean(mine[i]!.provider) && data[i]!.isPending;
  const settled = Boolean(device) && !all.isPending && !mine.some((_, i) => waiting(i));
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), SECTIONS_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  return {
    sections: mine.map((section, i) => ({
      section,
      empty:
        waiting(i) || (data[i]!.data as { empty?: unknown } | null | undefined)?.empty === true,
    })),
    ready: settled || waited,
  };
}

function SectionHost({ section, device }: { section: DeviceSection; device: Device }) {
  const { t, i18n } = useTranslation();
  const format = useFormat();
  const navigate = useNavigate();
  const me = useMe();
  const host = useRef<HTMLDivElement>(null);
  const [el, setEl] = useState<(HTMLElement & Record<string, unknown>) | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The module's data for this device, when the section has a provider.
  const data = useQuery(sectionData(section, device.id));

  useEffect(() => {
    let gone = false;
    loadFrontend(section.moduleId, section.script).then(
      () => {
        if (gone || !host.current) return;
        if (!customElements.get(section.element)) {
          setError(t('board.widget.notDefined', { element: section.element }));
          return;
        }
        const created = document.createElement(section.element) as HTMLElement &
          Record<string, unknown>;
        slimScrollbars(created);
        host.current.replaceChildren(created);
        setEl(created);
      },
      (err: unknown) => !gone && setError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      gone = true;
      host.current?.replaceChildren();
      setEl(null);
    };
  }, [section, t]);

  const context = useMemo(
    () => ({
      format,
      t: (key: string, vars: Record<string, unknown> = {}) => i18n.t(key, vars),
      navigate: (to: string) => void navigate(to),
      readOnly: me.data?.user.role !== 'admin',
      // Admins can run the module's actions here too, as on its own pages (confirmed, logged).
      ...(me.data?.user.role === 'admin' ? { runAction } : {}),
      load: (params: Record<string, string>) =>
        get<{ data: unknown }>(
          `/device-sections/${encodeURIComponent(section.key)}/data?deviceId=${device.id}&params=${encodeURIComponent(JSON.stringify(params))}`,
        ).then((r) => r.data),
      deviceId: device.id,
      device: {
        id: device.id,
        name: device.name,
        typeId: device.typeId,
        address: device.address,
        agentId: device.agentId,
        tags: device.tags,
      },
    }),
    [format, i18n, navigate, me.data, device, section.key],
  );
  useEffect(() => {
    if (!el) return;
    el.deviceId = device.id;
    el.context = context;
  }, [el, context, device.id]);
  useEffect(() => {
    if (el && data.data !== undefined) el.data = data.data;
  }, [el, data.data]);

  return (
    <>
      {data.error ? <ErrorNote error={data.error} /> : null}
      {error ? (
        <p className="error-note" role="alert">
          {t('board.widget.loadFailed')} <small>{error}</small>
        </p>
      ) : null}
      <div ref={host} />
    </>
  );
}

/** What happened to this device and its agent (admins: the activity log is theirs). */
function Timeline({ device }: { device: Device }) {
  const { t } = useTranslation();
  const fmt = useFormat();
  const subjects = [`device:${device.id}`, ...(device.agentId ? [`agent:${device.agentId}`] : [])];
  const activity = useQuery({
    queryKey: ['activity', 'device', device.id, device.agentId],
    queryFn: async () => {
      const pages = await Promise.all(
        subjects.map((s) =>
          get<{ items: ActivityItem[] }>(`/activity?subject=${encodeURIComponent(s)}&limit=30`),
        ),
      );
      return pages
        .flatMap((p) => p.items)
        .sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
        .slice(0, 30);
    },
  });
  return (
    <>
      <ErrorNote error={activity.error} />
      {activity.data?.length ? (
        <ol className="timeline">
          {activity.data.map((a) => (
            <li key={a.id} data-action={a.action}>
              <time dateTime={a.time} title={fmt.dateTime(a.time)}>
                {fmt.relative(a.time)}
              </time>
              <span>{describe(t, a)}</span>
            </li>
          ))}
        </ol>
      ) : activity.isSuccess ? (
        <p className="colony-muted">{t('devices.timelineEmpty')}</p>
      ) : null}
    </>
  );
}

function describe(t: TFunction, a: ActivityItem): string {
  const d = (a.details ?? {}) as Record<string, unknown>;
  const who = a.subject?.startsWith('agent:') ? t('devices.theAgent') : t('devices.theDevice');
  if (a.action === 'status.changed') {
    const to = ['up', 'down', 'degraded'].includes(String(d.to)) ? String(d.to) : 'unknown';
    const reason = typeof d.reason === 'string' ? ` (${d.reason})` : '';
    return t(`devices.events.status_${to}`, { who }) + reason;
  }
  const key = `devices.events.${a.action.replace(/\./g, '_')}`;
  return t(key, {
    who,
    version: d.version,
    name: d.name,
    error: d.error,
    defaultValue: `${who}: ${a.action}`,
  });
}
