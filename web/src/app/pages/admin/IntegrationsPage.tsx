import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  del,
  get,
  patch,
  post,
  type Integration,
  type IntegrationType,
  type TestResult,
} from '../../api.js';
import { ErrorNote } from '../../components/ErrorNote.js';
import { Field, SelectField } from '../../components/Field.js';
import {
  SchemaForm,
  serverFormErrors,
  validateForm,
  withDefaults,
  type FormErrors,
} from '../../components/SchemaForm.js';
import { useFormat } from '../../useFormat.js';

interface DeviceLite {
  id: number;
  name: string;
}

/** Admin → Integrations: connections to services, created once and bound to widgets. */
export function IntegrationsPage() {
  const { t } = useTranslation();
  const fmt = useFormat();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ['integrations'],
    queryFn: () => get<{ items: Integration[] }>('/integrations'),
    // Health is checked in the background (right after a save, then on a timer): without this
    // the page keeps showing the state from before the check.
    refetchInterval: 10_000,
  });
  const types = useQuery({
    queryKey: ['integration-types'],
    queryFn: () => get<{ items: IntegrationType[] }>('/integration-types'),
  });
  const devices = useQuery({
    queryKey: ['devices'],
    queryFn: () => get<{ items: DeviceLite[] }>('/devices'),
  });
  const [editing, setEditing] = useState<Integration | 'new' | null>(null);
  const [removing, setRemoving] = useState<Integration | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['integrations'] });
  const test = useMutation({
    mutationFn: (id: number) => post<TestResult>(`/integrations/${id}/test`),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: number) => del(`/integrations/${id}`),
    onSuccess: () => {
      setRemoving(null);
      refresh();
    },
  });
  const items = list.data?.items ?? [];
  const deviceName = (id: number | null) =>
    devices.data?.items.find((d) => d.id === id)?.name ?? null;

  return (
    <div className="colony-stack">
      <div className="colony-row page-head">
        <h2>{t('integrations.title')}</h2>
        <colony-button
          variant="primary"
          size="sm"
          disabled={!types.data?.items.length || undefined}
          onClick={() => setEditing('new')}
        >
          <colony-icon name="plus" size={14}></colony-icon>
          {t('integrations.add')}
        </colony-button>
      </div>
      <p className="colony-muted">{t('integrations.intro')}</p>
      <ErrorNote error={list.error ?? test.error} />
      {types.data && !types.data.items.length ? (
        <p className="colony-muted">{t('integrations.noTypes')}</p>
      ) : null}
      {items.length ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>{t('integrations.name')}</th>
                <th>{t('integrations.type')}</th>
                <th>{t('integrations.health')}</th>
                <th>{t('integrations.device')}</th>
                <th className="end">{t('integrations.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((it) => (
                <tr key={it.id} data-integration={it.name}>
                  <td>
                    <strong>{it.name}</strong>
                    {it.usedBy ? (
                      <small className="colony-muted">
                        {' '}
                        · {t('integrations.usedBy', { count: it.usedBy })}
                      </small>
                    ) : null}
                  </td>
                  <td>
                    {it.typeName}
                    {!it.available ? (
                      <small className="colony-muted"> · {t('integrations.moduleOff')}</small>
                    ) : null}
                  </td>
                  <td>
                    <colony-status
                      state={it.status.state}
                      label={t(`status.${it.status.state}`)}
                      reason={it.status.reason ?? ''}
                    ></colony-status>
                    {it.status.checkedAt ? (
                      <small className="colony-muted"> {fmt.relative(it.status.checkedAt)}</small>
                    ) : null}
                    {it.status.reason ? (
                      <div className="colony-muted integration-reason">{it.status.reason}</div>
                    ) : null}
                  </td>
                  <td>{deviceName(it.deviceId) ?? '—'}</td>
                  <td className="end">
                    <div className="colony-row row-end">
                      <colony-button
                        size="sm"
                        variant="ghost"
                        disabled={!it.available || undefined}
                        loading={(test.isPending && test.variables === it.id) || undefined}
                        onClick={() => test.mutate(it.id)}
                      >
                        {t('integrations.test')}
                      </colony-button>
                      <colony-button size="sm" variant="ghost" onClick={() => setEditing(it)}>
                        {t('integrations.edit')}
                      </colony-button>
                      <colony-button
                        size="sm"
                        variant="ghost"
                        label={t('integrations.deleteNamed', { name: it.name })}
                        onClick={() => setRemoving(it)}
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
      ) : list.data ? (
        <p className="colony-muted">{t('integrations.none')}</p>
      ) : null}

      {editing ? (
        <IntegrationDialog
          integration={editing === 'new' ? null : editing}
          types={types.data?.items ?? []}
          devices={devices.data?.items ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            refresh();
          }}
        />
      ) : null}
      {removing ? (
        <colony-modal
          open
          heading={t('integrations.deleteTitle', { name: removing.name })}
          oncolony-close={() => setRemoving(null)}
        >
          <p>
            {t(removing.usedBy ? 'integrations.deleteUsed' : 'integrations.deleteBody', {
              count: removing.usedBy,
            })}
          </p>
          <ErrorNote error={remove.error} />
          <div slot="footer" className="colony-row">
            <colony-button variant="ghost" onClick={() => setRemoving(null)}>
              {t('common.cancel')}
            </colony-button>
            <colony-button
              variant="danger"
              loading={remove.isPending || undefined}
              onClick={() => remove.mutate(removing.id)}
            >
              {t('integrations.delete')}
            </colony-button>
          </div>
        </colony-modal>
      ) : null}
    </div>
  );
}

function IntegrationDialog({
  integration,
  types,
  devices,
  onClose,
  onSaved,
}: {
  integration: Integration | null;
  types: IntegrationType[];
  devices: DeviceLite[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [typeKey, setTypeKey] = useState(integration?.type ?? types[0]?.key ?? '');
  const type = types.find((x) => x.key === typeKey);
  const schema = useMemo(() => type?.configSchema ?? { type: 'object' as const }, [type]);
  const [name, setName] = useState(integration?.name ?? '');
  const [config, setConfig] = useState<Record<string, unknown>>(() =>
    withDefaults(schema, integration?.config ?? {}),
  );
  const [deviceId, setDeviceId] = useState<number | null>(integration?.deviceId ?? null);
  const [errors, setErrors] = useState<FormErrors>({});
  const secretSet = integration?.secrets ?? {};

  const tryIt = useMutation({
    mutationFn: () =>
      post<TestResult>('/integrations/test', {
        type: typeKey,
        config,
        ...(integration ? { id: integration.id } : {}),
      }),
  });
  const save = useMutation({
    mutationFn: () =>
      integration
        ? patch(`/integrations/${integration.id}`, { name: name.trim(), config, deviceId })
        : post('/integrations', { type: typeKey, name: name.trim(), config, deviceId }),
    onSuccess: onSaved,
  });
  // What the form itself found, else what the server refused the last save or test for.
  const failure = tryIt.error ?? save.error;
  const shown = Object.keys(errors).length ? errors : serverFormErrors(t, failure);
  const check = () => {
    const errs = validateForm(t, schema, config, secretSet);
    if (!name.trim()) errs['/name'] = t('schemaForm.required');
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  return (
    <colony-modal
      open
      heading={
        integration
          ? t('integrations.editTitle', { name: integration.name })
          : t('integrations.addTitle')
      }
      oncolony-close={onClose}
    >
      <form
        className="colony-stack"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (check()) save.mutate();
        }}
      >
        {integration ? (
          <p className="colony-muted">{integration.typeName}</p>
        ) : (
          <SelectField
            label={t('integrations.type')}
            value={typeKey}
            onChange={(v) => {
              setTypeKey(v);
              const next = types.find((x) => x.key === v);
              setConfig(next ? withDefaults(next.configSchema, {}) : {});
              tryIt.reset();
            }}
            options={types.map((x) => ({ value: x.key, label: `${x.name} (${x.moduleId})` }))}
          />
        )}
        <Field
          label={t('integrations.name')}
          value={name}
          maxLength={100}
          placeholder={t('integrations.namePlaceholder')}
          error={errors['/name']}
          onChange={(e) => setName(e.target.value)}
        />
        <SchemaForm
          schema={schema}
          value={config}
          onChange={(v) => {
            setConfig(v);
            tryIt.reset();
          }}
          errors={shown}
          secretSet={secretSet}
        />
        <SelectField
          label={t('integrations.device')}
          value={deviceId ? String(deviceId) : ''}
          onChange={(v) => setDeviceId(v ? Number(v) : null)}
          options={[
            { value: '', label: t('integrations.noDevice') },
            ...devices.map((d) => ({ value: String(d.id), label: d.name })),
          ]}
        />
        {tryIt.data ? (
          <p className="integration-result" role="status">
            <colony-status
              state={tryIt.data.state}
              label={t(`status.${tryIt.data.state}`)}
            ></colony-status>
            {tryIt.data.reason ? <span className="colony-muted"> {tryIt.data.reason}</span> : null}
          </p>
        ) : null}
        <ErrorNote error={failure} />
        <div className="colony-row">
          <colony-button type="submit" variant="primary" loading={save.isPending || undefined}>
            {t('common.save')}
          </colony-button>
          <colony-button
            variant="ghost"
            loading={tryIt.isPending || undefined}
            onClick={() => {
              if (check()) tryIt.mutate();
            }}
          >
            {t('integrations.testConnection')}
          </colony-button>
          <colony-button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </colony-button>
        </div>
      </form>
    </colony-modal>
  );
}
