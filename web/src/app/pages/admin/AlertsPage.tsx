import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { del, get, post, put } from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field, SelectField } from '../../components/Field.js';
import { useFormat } from '../../useFormat.js';
import { SEVERITIES, type Channel, type Severity } from './NotificationsPage.js';

type Scope =
  | { kind: 'all' }
  | { kind: 'device'; deviceId: number }
  | { kind: 'tag'; tag: string }
  | { kind: 'module'; moduleId: string };

type Rule = {
  id: number;
  name: string;
  enabled: boolean;
  scope: Scope;
  severity: Severity;
  channelIds: number[];
} & (
  | {
      kind: 'metric';
      condition: { key: string; op: 'above' | 'below'; threshold: number; forMin: number };
    }
  | { kind: 'status'; condition: { state: 'down' | 'degraded'; forMin: number } }
  | {
      kind: 'event';
      condition: { type: string; match: Record<string, string | number | boolean> };
    }
);

/** A rule not saved yet: a suggestion the form starts from. */
type Draft = Rule extends infer R ? (R extends Rule ? Omit<R, 'id'> : never) : never;

/**
 * Rules worth having once hosts report their stats (the Host stats module's metrics): offered
 * when the metric has data and no rule watches it yet. They open the form, to pick channels.
 */
const SUGGESTED: { id: string; key: string; threshold: number; forMin: number }[] = [
  { id: 'disk', key: 'host.disk', threshold: 90, forMin: 5 },
  { id: 'mem', key: 'host.mem', threshold: 90, forMin: 10 },
  { id: 'cpu', key: 'host.cpu', threshold: 90, forMin: 15 },
];

interface Alert {
  ruleId: number;
  rule: string;
  severity: Severity;
  subject: string;
  subjectName: string;
  state: 'pending' | 'firing';
  since: string;
  firedAt: string | null;
  value: number | null;
  notified: boolean;
  reason: string | null;
}

interface DeviceLite {
  id: number;
  name: string;
  tags: string[];
}

const TONE: Record<Severity, 'accent' | 'degraded' | 'down'> = {
  info: 'accent',
  warning: 'degraded',
  critical: 'down',
};

/** Admin → Alerts: rules that turn metrics, status and events into notifications. */
export function AlertsPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const rules = useQuery({
    queryKey: ['alert-rules'],
    queryFn: () => get<{ items: Rule[] }>('/alert-rules'),
  });
  const current = useQuery({
    queryKey: ['alerts'],
    queryFn: () => get<{ items: Alert[] }>('/alerts'),
    refetchInterval: 30_000,
  });
  const devices = useQuery({
    queryKey: ['devices'],
    queryFn: () => get<{ items: DeviceLite[] }>('/devices'),
  });
  const [editing, setEditing] = useState<Rule | Draft | 'new' | null>(null);
  const options = useQuery({
    queryKey: ['alert-rule-options'],
    queryFn: () =>
      get<{ metricKeys: string[]; eventTypes: { type: string; source: string }[] }>(
        '/alert-rules/options',
      ),
  });
  const watched = new Set(
    (rules.data?.items ?? []).flatMap((r) => (r.kind === 'metric' ? [r.condition.key] : [])),
  );
  const suggestions = SUGGESTED.filter(
    (s) => options.data?.metricKeys.includes(s.key) && !watched.has(s.key),
  );
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['alert-rules'] });
    void qc.invalidateQueries({ queryKey: ['alerts'] });
  };
  const remove = useMutation({
    mutationFn: (id: number) => del(`/alert-rules/${id}`),
    onSuccess: refresh,
  });
  const deviceName = (id: number) => devices.data?.items.find((d) => d.id === id)?.name ?? `#${id}`;

  const describe = (r: Rule): string => {
    if (r.kind === 'metric')
      return t(`alerts.describe.metric_${r.condition.op}`, {
        key: r.condition.key,
        threshold: r.condition.threshold,
        count: r.condition.forMin,
      });
    if (r.kind === 'status')
      return t(`alerts.describe.status_${r.condition.state}`, { count: r.condition.forMin });
    return t('alerts.describe.event', { type: r.condition.type });
  };
  const scopeText = (s: Scope): string =>
    s.kind === 'all'
      ? t('alerts.scopes.all')
      : s.kind === 'device'
        ? deviceName(s.deviceId)
        : s.kind === 'tag'
          ? t('alerts.scopeTag', { tag: s.tag })
          : t('alerts.scopeModule', { module: s.moduleId });

  return (
    <div className="colony-stack">
      <h2>{t('alerts.currentTitle')}</h2>
      <ErrorNote error={current.error} />
      {current.data?.items.length ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('alerts.subject')}</th>
                <th>{t('alerts.rule')}</th>
                <th>{t('alerts.state')}</th>
                <th>{t('alerts.since')}</th>
              </tr>
            </thead>
            <tbody>
              {current.data.items.map((a) => (
                <tr key={`${a.ruleId}|${a.subject}`} data-alert={a.subjectName}>
                  <td>
                    <strong>{a.subjectName}</strong>
                    {a.value !== null ? (
                      <small className="colony-muted"> · {fmt.number(a.value)}</small>
                    ) : null}
                  </td>
                  <td>{a.rule}</td>
                  <td>
                    <colony-badge tone={a.state === 'firing' ? TONE[a.severity] : 'neutral'}>
                      {t(`alerts.states.${a.state}`)}
                    </colony-badge>
                    {a.reason ? <div className="colony-muted">{a.reason}</div> : null}
                  </td>
                  <td>{fmt.relative(a.firedAt ?? a.since)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : current.data ? (
        <p className="colony-muted">{t('alerts.allClear')}</p>
      ) : null}

      <div className="colony-row page-head">
        <h2>{t('alerts.rulesTitle')}</h2>
        <colony-button variant="primary" size="sm" onClick={() => setEditing('new')}>
          <colony-icon name="plus" size={14}></colony-icon>
          {t('alerts.add')}
        </colony-button>
      </div>
      <p className="colony-muted">{t('alerts.intro')}</p>
      {rules.data && suggestions.length ? (
        <div className="colony-row alert-suggestions" data-suggestions>
          <span className="colony-muted">{t('alerts.suggested.title')}</span>
          {suggestions.map((s) => (
            <colony-button
              key={s.id}
              size="sm"
              onClick={() =>
                setEditing({
                  name: t(`alerts.suggested.${s.id}`),
                  enabled: true,
                  scope: { kind: 'all' },
                  severity: 'warning',
                  channelIds: [],
                  kind: 'metric',
                  condition: { key: s.key, op: 'above', threshold: s.threshold, forMin: s.forMin },
                })
              }
            >
              <colony-icon name="plus" size={14}></colony-icon>
              {t(`alerts.suggested.${s.id}`)}
            </colony-button>
          ))}
        </div>
      ) : null}
      <ErrorNote error={rules.error ?? remove.error} />
      {rules.data?.items.length ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('alerts.name')}</th>
                <th>{t('alerts.when')}</th>
                <th>{t('alerts.scope')}</th>
                <th>{t('alerts.severity')}</th>
                <th className="end">{t('notifications.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {rules.data.items.map((r) => (
                <tr key={r.id} data-rule={r.name}>
                  <td>
                    <strong>{r.name}</strong>
                    {!r.enabled ? (
                      <small className="colony-muted"> · {t('notifications.off')}</small>
                    ) : null}
                  </td>
                  <td>{describe(r)}</td>
                  <td>{scopeText(r.scope)}</td>
                  <td>
                    <colony-badge tone={TONE[r.severity]}>
                      {t(`notifications.severity.${r.severity}`)}
                    </colony-badge>
                  </td>
                  <td className="end">
                    <div className="colony-row row-end">
                      <colony-button size="sm" variant="ghost" onClick={() => setEditing(r)}>
                        {t('notifications.edit')}
                      </colony-button>
                      <colony-button
                        size="sm"
                        variant="ghost"
                        label={t('notifications.deleteNamed', { name: r.name })}
                        onClick={() => remove.mutate(r.id)}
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
      ) : rules.data ? (
        <p className="colony-muted">{t('alerts.none')}</p>
      ) : null}

      {editing ? (
        <RuleDialog
          rule={editing === 'new' ? null : editing}
          key={editing === 'new' ? 'new' : 'id' in editing ? editing.id : editing.name}
          devices={devices.data?.items ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      ) : null}
    </div>
  );
}

function RuleDialog({
  rule,
  devices,
  onClose,
  onSaved,
}: {
  /** A saved rule to edit, a draft to start from (a suggestion), or null for a blank form. */
  rule: Rule | Draft | null;
  devices: DeviceLite[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const options = useQuery({
    queryKey: ['alert-rule-options'],
    queryFn: () =>
      get<{ metricKeys: string[]; eventTypes: { type: string; source: string }[] }>(
        '/alert-rules/options',
      ),
  });
  const channels = useQuery({
    queryKey: ['notification-channels'],
    queryFn: () => get<{ items: Channel[] }>('/notification-channels'),
  });
  const modules = useQuery({
    queryKey: ['modules'],
    queryFn: () => get<{ items: { id: string; name: string }[] }>('/modules'),
  });
  const [name, setName] = useState(rule?.name ?? '');
  const [kind, setKind] = useState<Rule['kind']>(rule?.kind ?? 'status');
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [severity, setSeverity] = useState<Severity>(rule?.severity ?? 'warning');
  const [channelIds, setChannelIds] = useState<number[]>(rule?.channelIds ?? []);
  // One picked earlier stays visible even if it no longer gets alerts, so it can be unticked.
  const alertChannels = (channels.data?.items ?? []).filter(
    (c) => c.alerts || channelIds.includes(c.id),
  );
  const [scope, setScope] = useState<Scope>(rule?.scope ?? { kind: 'all' });
  const m = rule?.kind === 'metric' ? rule.condition : null;
  const s = rule?.kind === 'status' ? rule.condition : null;
  const e = rule?.kind === 'event' ? rule.condition : null;
  const [key, setKey] = useState(m?.key ?? '');
  const [op, setOp] = useState<'above' | 'below'>(m?.op ?? 'above');
  const [threshold, setThreshold] = useState(String(m?.threshold ?? ''));
  const [forMin, setForMin] = useState(String(m?.forMin ?? s?.forMin ?? 5));
  const [state, setState] = useState<'down' | 'degraded'>(s?.state ?? 'down');
  const [eventType, setEventType] = useState(e?.type ?? '');
  const [match, setMatch] = useState(
    e
      ? Object.entries(e.match)
          .map(([k, v]) => `${k}=${String(v)}`)
          .join('\n')
      : '',
  );
  const tags = [...new Set(devices.flatMap((d) => d.tags))].sort();

  const save = useMutation({
    mutationFn: () => {
      const condition =
        kind === 'metric'
          ? { key: key.trim(), op, threshold: Number(threshold), forMin: Number(forMin) }
          : kind === 'status'
            ? { state, forMin: Number(forMin) }
            : {
                type: eventType.trim(),
                match: Object.fromEntries(
                  match
                    .split('\n')
                    .map((l) => l.trim())
                    .filter(Boolean)
                    .map((l) => {
                      const i = l.indexOf('=');
                      const k = i < 0 ? l : l.slice(0, i).trim();
                      const v = i < 0 ? '' : l.slice(i + 1).trim();
                      return [k, v === 'true' ? true : v === 'false' ? false : v];
                    }),
                ),
              };
      const body = { name: name.trim(), enabled, kind, condition, scope, severity, channelIds };
      return rule && 'id' in rule
        ? put(`/alert-rules/${rule.id}`, body)
        : post('/alert-rules', body);
    },
    onSuccess: onSaved,
  });

  const scopeValue =
    scope.kind === 'all'
      ? 'all'
      : scope.kind === 'device'
        ? `device:${scope.deviceId}`
        : scope.kind === 'tag'
          ? `tag:${scope.tag}`
          : `module:${scope.moduleId}`;
  const setScopeValue = (v: string) => {
    const [k, ...rest] = v.split(':');
    const val = rest.join(':');
    setScope(
      k === 'device'
        ? { kind: 'device', deviceId: Number(val) }
        : k === 'tag'
          ? { kind: 'tag', tag: val }
          : k === 'module'
            ? { kind: 'module', moduleId: val }
            : { kind: 'all' },
    );
  };

  return (
    <colony-modal
      open
      heading={
        rule && 'id' in rule ? t('alerts.editTitle', { name: rule.name }) : t('alerts.addTitle')
      }
      oncolony-close={onClose}
    >
      <form
        className="colony-stack"
        noValidate
        onSubmit={(ev) => {
          ev.preventDefault();
          save.mutate();
        }}
      >
        <Field
          label={t('alerts.name')}
          value={name}
          maxLength={100}
          placeholder={t('alerts.namePlaceholder')}
          onChange={(ev) => setName(ev.target.value)}
        />
        <SelectField
          label={t('alerts.kind')}
          value={kind}
          onChange={(v) => setKind(v as Rule['kind'])}
          options={(['status', 'metric', 'event'] as const).map((k) => ({
            value: k,
            label: t(`alerts.kinds.${k}`),
          }))}
        />
        {kind === 'metric' ? (
          <>
            <Field
              label={t('alerts.metricKey')}
              value={key}
              list="alert-metric-keys"
              placeholder="cpu.percent"
              onChange={(ev) => setKey(ev.target.value)}
            />
            <datalist id="alert-metric-keys">
              {options.data?.metricKeys.map((k) => (
                <option key={k} value={k} />
              ))}
            </datalist>
            <div className="field-pair">
              <SelectField
                label={t('alerts.op')}
                value={op}
                onChange={(v) => setOp(v as 'above' | 'below')}
                options={[
                  { value: 'above', label: t('alerts.ops.above') },
                  { value: 'below', label: t('alerts.ops.below') },
                ]}
              />
              <Field
                label={t('alerts.threshold')}
                type="number"
                step="any"
                value={threshold}
                onChange={(ev) => setThreshold(ev.target.value)}
              />
            </div>
          </>
        ) : kind === 'status' ? (
          <SelectField
            label={t('alerts.statusState')}
            value={state}
            onChange={(v) => setState(v as 'down' | 'degraded')}
            options={[
              { value: 'down', label: t('alerts.statusStates.down') },
              { value: 'degraded', label: t('alerts.statusStates.degraded') },
            ]}
          />
        ) : (
          <>
            <Field
              label={t('alerts.eventType')}
              value={eventType}
              list="alert-event-types"
              placeholder="container.stopped"
              hint={t('alerts.eventTypeHint')}
              onChange={(ev) => setEventType(ev.target.value)}
            />
            <datalist id="alert-event-types">
              {options.data?.eventTypes.map((x) => (
                <option key={x.type} value={x.type} />
              ))}
            </datalist>
            <div className="colony-field">
              <label htmlFor="alert-match">{t('alerts.match')}</label>
              <textarea
                id="alert-match"
                className="colony-input mono"
                rows={3}
                value={match}
                placeholder="name=web"
                onChange={(ev) => setMatch(ev.target.value)}
              />
              <span className="colony-hint">{t('alerts.matchHint')}</span>
            </div>
          </>
        )}
        {kind !== 'event' ? (
          <Field
            label={t('alerts.forMin')}
            type="number"
            min={0}
            max={1440}
            value={forMin}
            hint={t('alerts.forMinHint')}
            onChange={(ev) => setForMin(ev.target.value)}
          />
        ) : null}
        <SelectField
          label={t('alerts.scope')}
          value={scopeValue}
          onChange={setScopeValue}
          hint={kind === 'status' ? t('alerts.scopeStatusHint') : undefined}
          options={[
            { value: 'all', label: t('alerts.scopes.all') },
            ...devices.map((d) => ({
              value: `device:${d.id}`,
              label: t('alerts.scopeDevice', { name: d.name }),
            })),
            ...tags.map((tag) => ({ value: `tag:${tag}`, label: t('alerts.scopeTag', { tag }) })),
            ...(modules.data?.items ?? []).map((x) => ({
              value: `module:${x.id}`,
              label: t('alerts.scopeModule', { module: x.name }),
            })),
          ]}
        />
        <SelectField
          label={t('alerts.severity')}
          value={severity}
          onChange={(v) => setSeverity(v as Severity)}
          options={SEVERITIES.map((x) => ({ value: x, label: t(`notifications.severity.${x}`) }))}
        />
        <fieldset className="schema-fieldset colony-stack">
          <legend>{t('alerts.channels')}</legend>
          <span className="colony-hint">{t('alerts.channelsHint')}</span>
          {alertChannels.length ? (
            alertChannels.map((c) => (
              <label key={c.id} className="check">
                <input
                  type="checkbox"
                  checked={channelIds.includes(c.id)}
                  onChange={(ev) =>
                    setChannelIds((ids) =>
                      ev.target.checked ? [...ids, c.id] : ids.filter((x) => x !== c.id),
                    )
                  }
                />
                <span>{c.name}</span>
              </label>
            ))
          ) : (
            <p className="colony-muted">{t('alerts.noChannels')}</p>
          )}
        </fieldset>
        <label className="check">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(ev) => setEnabled(ev.target.checked)}
          />
          <span>{t('alerts.enabled')}</span>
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
