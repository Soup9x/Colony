import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { patch, post } from '../../api.js';
import { useMe } from '../../auth.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field } from '../../components/Field.js';
import {
  useAgents,
  useDeviceColumns,
  useDevices,
  useDeviceStatus,
  useDeviceTypes,
  type Device,
  type DeviceCell,
} from '../../devices/data.js';
import { AddAgentDialog, AgentState } from '../admin/AgentsPage.js';
import './devices.css';

/** Device type icon, falling back to a generic box. */
export function typeIcon(
  types: { id: string; icon: string | null }[] | undefined,
  id: string | null,
) {
  return types?.find((x) => x.id === id)?.icon ?? 'box';
}

/**
 * Devices: the shared inventory (SPEC: device inventory linked to agents). Everyone signed in
 * can browse; admins add, edit and install agents.
 */
export function DevicesPage() {
  const { t } = useTranslation();
  const me = useMe();
  const isAdmin = me.data?.user.role === 'admin';
  const devices = useDevices();
  const status = useDeviceStatus();
  const types = useDeviceTypes();
  const agents = useAgents();
  const columns = useDeviceColumns();
  const extra = columns.data?.columns ?? [];
  const [editing, setEditing] = useState<Device | 'new' | null>(null);
  const [installing, setInstalling] = useState(false);
  const [q, setQ] = useState('');

  useEffect(() => {
    document.title = `${t('devices.title')} · Colony`;
  }, [t]);

  const stateOf = useMemo(
    () => new Map((status.data?.items ?? []).map((s) => [s.id, s])),
    [status.data],
  );
  const agentOf = useMemo(
    () => new Map((agents.data?.items ?? []).map((a) => [a.id, a])),
    [agents.data],
  );
  const lower = q.trim().toLowerCase();
  const items = (devices.data?.items ?? []).filter(
    (d) => !lower || [d.name, d.address, ...d.tags].some((x) => x?.toLowerCase().includes(lower)),
  );

  return (
    <main className="page devices-page">
      <div className="colony-row page-head">
        <h1>{t('devices.title')}</h1>
        {isAdmin ? (
          <div className="colony-row">
            <colony-button size="sm" onClick={() => setInstalling(true)}>
              <colony-icon name="terminal" size={14}></colony-icon>
              {t('agents.add')}
            </colony-button>
            <colony-button variant="primary" size="sm" onClick={() => setEditing('new')}>
              <colony-icon name="plus" size={14}></colony-icon>
              {t('devices.add')}
            </colony-button>
          </div>
        ) : null}
      </div>
      <p className="colony-muted">{t('devices.intro')}</p>
      <ErrorNote error={devices.error} />
      {devices.data?.items.length ? (
        <>
          <input
            className="colony-input devices-filter"
            type="search"
            value={q}
            placeholder={t('devices.filter')}
            aria-label={t('devices.filter')}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('devices.name')}</th>
                  <th>{t('devices.status')}</th>
                  <th>{t('devices.type')}</th>
                  <th>{t('devices.address')}</th>
                  <th>{t('devices.agent')}</th>
                  {extra.map((c) => (
                    <th key={c.key} className={c.wide ? 'device-col wide' : 'device-col'}>
                      {c.title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((d) => {
                  const s = stateOf.get(d.id);
                  const a = d.agentId ? agentOf.get(d.agentId) : undefined;
                  const type = types.data?.items.find((x) => x.id === d.typeId);
                  return (
                    <tr key={d.id} data-device={d.name}>
                      <td>
                        <Link to={`/devices/${d.id}`} className="device-link">
                          <colony-icon
                            name={typeIcon(types.data?.items, d.typeId)}
                            size={16}
                          ></colony-icon>
                          <strong>{d.name}</strong>
                        </Link>
                        {d.tags.length ? (
                          <span className="device-tags">
                            {d.tags.map((tag) => (
                              <colony-badge key={tag}>{tag}</colony-badge>
                            ))}
                          </span>
                        ) : null}
                      </td>
                      <td>
                        <colony-status
                          state={s?.state ?? 'unknown'}
                          reason={s?.reason ?? undefined}
                          label={t(`status.${s?.state ?? 'unknown'}`)}
                        />
                      </td>
                      <td>{type?.name ?? (d.typeId ? t('devices.unknownType') : '—')}</td>
                      <td>{d.address ?? '—'}</td>
                      <td>
                        {a ? <AgentState agent={a} /> : <span className="colony-muted">—</span>}
                      </td>
                      {extra.map((c) => (
                        <td key={c.key} className={c.wide ? 'device-col wide' : 'device-col'}>
                          <Cell cell={columns.data?.cells[c.key]?.[d.id]} />
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : devices.isSuccess ? (
        <div className="callout">
          <colony-icon name="server" size={18}></colony-icon>
          <p>{t(isAdmin ? 'devices.emptyAdmin' : 'devices.empty')}</p>
        </div>
      ) : null}

      {editing ? (
        <DeviceDialog
          device={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {installing ? <AddAgentDialog onClose={() => setInstalling(false)} /> : null}
    </main>
  );
}

/** A module's cell: its text, after a slim bar when it has one (amber/red past its limits). */
function Cell({ cell }: { cell: DeviceCell | undefined }) {
  if (!cell) return <span className="colony-muted">—</span>;
  const m = cell.meter;
  if (!m) {
    return (
      <span className={cell.stale ? 'device-cell stale' : 'device-cell'} title={cell.title}>
        {cell.text}
      </span>
    );
  }
  const max = m.max && m.max > 0 ? m.max : 100;
  const pct = Math.max(0, Math.min(100, (m.value / max) * 100));
  const level =
    m.crit !== undefined && m.value >= m.crit
      ? 'crit'
      : m.warn !== undefined && m.value >= m.warn
        ? 'warn'
        : 'ok';
  return (
    <span
      className={`device-cell meter ${level}${cell.stale ? ' stale' : ''}`}
      title={cell.title}
      role="meter"
      aria-valuenow={m.value}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuetext={cell.text}
    >
      <span className="track">
        <span className="fill" style={{ width: `${pct}%` }} />
      </span>
      <span className="v">{cell.text}</span>
    </span>
  );
}

/** Add or edit a device. */
export function DeviceDialog({
  device,
  onClose,
  onSaved,
}: {
  device: Device | null;
  onClose: () => void;
  onSaved?: (d: Device) => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const types = useDeviceTypes();
  const devices = useDevices();
  const [name, setName] = useState(device?.name ?? '');
  const [typeId, setTypeId] = useState(device?.typeId ?? 'core.server');
  const [address, setAddress] = useState(device?.address ?? '');
  const [parentId, setParentId] = useState<number | ''>(device?.parentId ?? '');
  const [tags, setTags] = useState((device?.tags ?? []).join(', '));
  const [notes, setNotes] = useState(device?.notes ?? '');
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name,
        typeId: typeId || null,
        address: address.trim() || null,
        parentId: parentId === '' ? null : parentId,
        tags: tags
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
        notes: notes.trim() || null,
      };
      return device ? patch<Device>(`/devices/${device.id}`, body) : post<Device>('/devices', body);
    },
    onSuccess: (d) => {
      void qc.invalidateQueries({ queryKey: ['devices'] });
      onSaved?.(d);
      onClose();
    },
  });
  const parents = (devices.data?.items ?? []).filter((d) => d.id !== device?.id);
  return (
    <colony-modal
      open
      heading={device ? t('devices.editTitle', { name: device.name }) : t('devices.addTitle')}
      oncolony-close={onClose}
    >
      <form
        className="colony-stack"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field
          label={t('devices.name')}
          value={name}
          maxLength={100}
          required
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        <div className="field-pair">
          <div className="colony-field">
            <label htmlFor="device-type">{t('devices.type')}</label>
            <select
              id="device-type"
              className="colony-select"
              value={typeId}
              onChange={(e) => setTypeId(e.target.value)}
            >
              {(types.data?.items ?? []).map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </div>
          <Field
            label={t('devices.address')}
            hint={t('devices.addressHint')}
            value={address}
            maxLength={255}
            onChange={(e) => setAddress(e.target.value)}
          />
        </div>
        <div className="colony-field">
          <label htmlFor="device-parent">{t('devices.parent')}</label>
          <select
            id="device-parent"
            className="colony-select"
            value={parentId}
            onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : '')}
          >
            <option value="">{t('devices.noParent')}</option>
            {parents.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <span className="colony-hint">{t('devices.parentHint')}</span>
        </div>
        <Field
          label={t('devices.tags')}
          hint={t('devices.tagsHint')}
          value={tags}
          onChange={(e) => setTags(e.target.value)}
        />
        <div className="colony-field">
          <label htmlFor="device-notes">{t('devices.notes')}</label>
          <textarea
            id="device-notes"
            className="colony-input"
            rows={3}
            value={notes}
            maxLength={5000}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>
        <ErrorNote error={save.error} />
        <div className="colony-row">
          <colony-button type="submit" variant="primary" loading={save.isPending || undefined}>
            {device ? t('common.save') : t('devices.create')}
          </colony-button>
          <colony-button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </colony-button>
        </div>
      </form>
    </colony-modal>
  );
}
