import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { get, post, put, type LookupHit, type Screen } from '../api.js';
import { ErrorNote } from '../components/ErrorNote.js';
import { Field, SelectField, type SelectOption } from '../components/Field.js';
import {
  SchemaForm,
  validateForm,
  withDefaults,
  type FormErrors,
} from '../components/SchemaForm.js';
import { SEVERITIES, type Severity } from '../pages/admin/NotificationsPage.js';
import {
  containerName,
  dayName,
  describeTrigger,
  filledFields,
  newStep,
  newTrigger,
  shownSchema,
  watchPicked,
  WEEK,
  type ActionOption,
  type Automation,
  type AutomationInput,
  type Known,
  type Step,
  type Trigger,
  type TriggerKind,
} from './automations.js';

const KINDS: TriggerKind[] = ['problem', 'status', 'event', 'alert', 'time'];
const STEP_KINDS = ['notify', 'action', 'screen'] as const;

/** Minutes as typed; anything else counts as none. */
const minutes = (v: string) => Math.min(1440, Math.max(0, Math.round(Number(v) || 0)));

type Errors = { trigger?: string | undefined; approve?: string; steps: Record<number, FormErrors> };

export function AutomationDialog({
  value,
  known,
  onClose,
  onSaved,
}: {
  /** One to change, or a draft to start from. */
  value: Automation | AutomationInput;
  known: Known;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const saved = 'id' in value ? value : null;
  const [name, setName] = useState(value.name);
  const [enabled, setEnabled] = useState(value.enabled);
  const [trigger, setTrigger] = useState<Trigger>(value.trigger);
  // A key of its own for each: they can be moved and removed.
  const [steps, setSteps] = useState(() => value.steps.map((step, key) => ({ key, step })));
  const [nextKey, setNextKey] = useState(value.steps.length);
  const [cooldownMin, setCooldownMin] = useState(String(value.cooldownMin));
  const [approved, setApproved] = useState(value.approved);
  const [errors, setErrors] = useState<Errors>({ steps: {} });
  const acts = steps.some((s) => s.step.kind === 'action');
  const described = describeTrigger(t, i18n.language, trigger, known);

  const save = useMutation({
    mutationFn: () => {
      const body: AutomationInput = {
        name: name.trim() || described.slice(0, 100),
        enabled,
        trigger,
        steps: steps.map((s) => s.step),
        cooldownMin: minutes(cooldownMin),
        approved: acts && approved,
      };
      return saved ? put(`/automations/${saved.id}`, body) : post('/automations', body);
    },
    onSuccess: onSaved,
  });

  const check = (): Errors => {
    const missing = t('automations.missing');
    const out: Errors = { steps: {} };
    if (
      (trigger.kind === 'status' && !trigger.subject) ||
      (trigger.kind === 'alert' && !trigger.ruleId) ||
      (trigger.kind === 'event' && !trigger.type) ||
      (trigger.kind === 'time' && (!trigger.at || !trigger.days.length))
    )
      out.trigger = missing;
    steps.forEach(({ key, step }) => {
      const e: FormErrors = {};
      if (step.kind === 'action') {
        const action = known.options.actions.find((a) => a.key === step.action);
        if (!step.action) e[''] = missing;
        else if (action) {
          if (action.target !== 'none' && !step.target) e[''] = missing;
          if (action.paramsSchema) {
            const filled = filledFields(action.paramsSchema);
            const found = validateForm(t, action.paramsSchema, step.params);
            for (const [path, message] of Object.entries(found)) {
              // Shown at the search box that fills it in.
              const by = filled.get(path.slice(1));
              e[by ? `/${by}` : path] ??= by ? t('schemaForm.lookupPick') : message;
            }
          }
        }
      }
      if (step.kind === 'screen' && !Object.values(step.show)[0]) e[''] = missing;
      if (Object.keys(e).length) out.steps[key] = e;
    });
    if (acts && !approved) out.approve = t('automations.approveNeeded');
    return out;
  };

  const change = (key: number, step: Step) => {
    const before = steps.find((s) => s.key === key)!.step;
    setTrigger((x) => watchPicked(x, before, step, known));
    setErrors((e) => ({ ...e, steps: { ...e.steps, [key]: {} } }));
    setSteps((all) => all.map((s) => (s.key === key ? { key, step } : s)));
  };

  // Save is at the bottom, what is missing may be further up.
  const [tries, setTries] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    form.current?.querySelector('.colony-error')?.scrollIntoView({ block: 'center' });
  }, [tries]);

  return (
    <colony-modal
      open
      width="620px"
      heading={saved ? t('automations.editTitle', { name: saved.name }) : t('automations.addTitle')}
      oncolony-close={onClose}
    >
      <form
        ref={form}
        className="colony-stack automation-form"
        noValidate
        onSubmit={(ev) => {
          ev.preventDefault();
          const found = check();
          setErrors(found);
          setTries(tries + 1);
          if (!found.trigger && !found.approve && !Object.keys(found.steps).length) save.mutate();
        }}
      >
        <fieldset className="schema-fieldset" data-part="when">
          <legend>{t('automations.whenTitle')}</legend>
          <SelectField
            label={t('automations.kind')}
            value={trigger.kind}
            onChange={(k) =>
              setTrigger(value.trigger.kind === k ? value.trigger : newTrigger[k as TriggerKind]())
            }
            options={KINDS.map((k) => ({ value: k, label: t(`automations.kinds.${k}`) }))}
          />
          <TriggerFields
            value={trigger}
            onChange={(x) => {
              setTrigger(x);
              setErrors((e) => ({ ...e, trigger: undefined }));
            }}
            known={known}
          />
          {errors.trigger ? <span className="colony-error">{errors.trigger}</span> : null}
        </fieldset>

        {steps.map(({ key, step }, n) => (
          <fieldset key={key} className="schema-fieldset automation-step" data-step={step.kind}>
            <legend>
              {n + 1}. {t(`automations.steps.${step.kind}`)}
            </legend>
            <div className="colony-row automation-step-tools">
              {n > 0 ? (
                <colony-button
                  size="sm"
                  variant="ghost"
                  label={t('automations.moveUp', { n: n + 1 })}
                  onClick={() =>
                    setSteps((all) => {
                      const next = [...all];
                      next.splice(n - 1, 0, ...next.splice(n, 1));
                      return next;
                    })
                  }
                >
                  <colony-icon name="chevron-up" size={14}></colony-icon>
                </colony-button>
              ) : null}
              {steps.length > 1 ? (
                <colony-button
                  size="sm"
                  variant="ghost"
                  label={t('automations.removeStep', { n: n + 1 })}
                  onClick={() => setSteps((all) => all.filter((s) => s.key !== key))}
                >
                  <colony-icon name="trash" size={14}></colony-icon>
                </colony-button>
              ) : null}
            </div>
            {step.kind === 'notify' ? (
              <NotifyFields
                value={step}
                onChange={(s) => change(key, s)}
                known={known}
                trigger={trigger}
              />
            ) : step.kind === 'action' ? (
              <ActionFields
                value={step}
                onChange={(s) => change(key, s)}
                known={known}
                errors={errors.steps[key] ?? {}}
              />
            ) : (
              <ScreenFields value={step} onChange={(s) => change(key, s)} known={known} />
            )}
            {errors.steps[key]?.[''] ? (
              <span className="colony-error">{errors.steps[key]['']}</span>
            ) : null}
          </fieldset>
        ))}
        {steps.length < 10 ? (
          <div className="colony-row automation-add">
            <span className="colony-muted">{t('automations.addStep')}</span>
            {STEP_KINDS.map((k) => (
              <colony-button
                key={k}
                size="sm"
                onClick={() => {
                  setSteps((all) => [...all, { key: nextKey, step: newStep[k]() }]);
                  setNextKey(nextKey + 1);
                }}
              >
                <colony-icon name="plus" size={14}></colony-icon>
                {t(`automations.steps.${k}`)}
              </colony-button>
            ))}
          </div>
        ) : null}

        {acts ? (
          <div className="colony-field">
            <label className="check">
              <input
                type="checkbox"
                checked={approved}
                onChange={(ev) => setApproved(ev.target.checked)}
              />
              <span>{t('automations.approve')}</span>
            </label>
            {errors.approve && !approved ? (
              <span className="colony-error">{errors.approve}</span>
            ) : null}
          </div>
        ) : null}
        <Field
          label={t('automations.name')}
          value={name}
          maxLength={100}
          placeholder={described}
          hint={t('automations.nameHint')}
          onChange={(ev) => setName(ev.target.value)}
        />
        {trigger.kind !== 'time' ? (
          <Field
            label={t('automations.cooldown')}
            type="number"
            min={0}
            max={1440}
            value={cooldownMin}
            hint={t('automations.cooldownHint')}
            onChange={(ev) => setCooldownMin(ev.target.value)}
          />
        ) : null}
        <label className="check">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(ev) => setEnabled(ev.target.checked)}
          />
          <span>{t('automations.enabled')}</span>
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

function TriggerFields({
  value,
  onChange,
  known,
}: {
  value: Trigger;
  onChange: (t: Trigger) => void;
  known: Known;
}) {
  const { t, i18n } = useTranslation();
  const choose: SelectOption = { value: '', label: t('automations.choose') };
  const lasting = (v: Extract<Trigger, { forMin: number }>) => (
    <Field
      label={t('automations.forMin')}
      type="number"
      min={0}
      max={1440}
      value={String(v.forMin)}
      hint={t('automations.forMinHint')}
      onChange={(ev) => onChange({ ...v, forMin: minutes(ev.target.value) })}
    />
  );

  if (value.kind === 'problem') {
    // One picked earlier stays, also when its module is off now.
    const sources = [...new Set([...known.options.sources, value.source])].filter(Boolean);
    return (
      <>
        <div className="field-pair">
          <SelectField
            label={t('automations.source')}
            value={value.source}
            onChange={(source) => onChange({ ...value, source })}
            options={[
              { value: '', label: t('automations.anySource') },
              ...sources.map((s) => ({ value: s, label: s })),
            ]}
          />
          <SelectField
            label={t('automations.problemWhen')}
            value={value.when}
            onChange={(when) => onChange({ ...value, when: when as 'starts' | 'ends' })}
            options={[
              { value: 'starts', label: t('automations.problemStarts') },
              { value: 'ends', label: t('automations.problemEnds') },
            ]}
          />
        </div>
        <div className="colony-field">
          <span className="colony-hint">{t('automations.problemHint')}</span>
        </div>
        <div className="field-pair">
          <Field
            label={t('automations.contains')}
            value={value.contains}
            maxLength={200}
            hint={t('automations.containsHint')}
            onChange={(ev) => onChange({ ...value, contains: ev.target.value })}
          />
          {lasting(value)}
        </div>
      </>
    );
  }

  if (value.kind === 'status')
    return (
      <>
        <SelectField
          label={t('automations.subject')}
          value={value.subject}
          onChange={(subject) => onChange({ ...value, subject })}
          options={[
            choose,
            ...known.devices.map((d) => ({
              value: `device:${d.id}`,
              label: d.name,
              group: t('automations.devices'),
            })),
            ...known.integrations.map((i) => ({
              value: `integration:${i.id}`,
              label: i.name,
              group: t('automations.integrations'),
            })),
          ]}
        />
        <div className="field-pair">
          <SelectField
            label={t('automations.goes')}
            value={value.state}
            onChange={(state) => onChange({ ...value, state: state as 'down' | 'up' })}
            options={(['down', 'up'] as const).map((s) => ({
              value: s,
              label: t(`automations.${s}`),
            }))}
          />
          {lasting(value)}
        </div>
      </>
    );

  if (value.kind === 'alert')
    return known.rules.length ? (
      <div className="field-pair">
        <SelectField
          label={t('automations.rule')}
          value={String(value.ruleId || '')}
          onChange={(id) => onChange({ ...value, ruleId: Number(id) })}
          options={[choose, ...known.rules.map((r) => ({ value: String(r.id), label: r.name }))]}
        />
        <SelectField
          label={t('automations.goes')}
          value={value.when}
          onChange={(when) => onChange({ ...value, when: when as 'fired' | 'resolved' })}
          options={(['fired', 'resolved'] as const).map((s) => ({
            value: s,
            label: t(`automations.${s}`),
          }))}
        />
      </div>
    ) : (
      <p className="colony-muted">{t('automations.noRules')}</p>
    );

  if (value.kind === 'event') {
    const events = [...known.options.events].sort(
      (a, b) =>
        a.sourceName.localeCompare(b.sourceName) ||
        (a.description ?? a.type).localeCompare(b.description ?? b.type),
    );
    const event = events.find((e) => e.type === value.type);
    return (
      <>
        <SelectField
          label={t('automations.event')}
          value={value.type}
          onChange={(type) => onChange({ ...value, type, match: {} })}
          options={[
            choose,
            ...(value.type && !event ? [{ value: value.type, label: value.type }] : []),
            ...events.map((e) => ({
              value: e.type,
              label: e.description?.replace(/\.$/, '') ?? e.type,
              group: e.sourceName,
            })),
          ]}
        />
        {event?.fields.length ? (
          <div className="field-pair">
            {event.fields.map((f) => (
              <EventField
                key={`${event.type} ${f.key}`}
                label={t('automations.fieldIs', { field: f.title ?? f.key })}
                examples={f.examples ?? []}
                value={value.match[f.key] ?? ''}
                onChange={(v) => {
                  const match = { ...value.match };
                  if (v.trim()) match[f.key] = v;
                  else delete match[f.key];
                  onChange({ ...value, match });
                }}
              />
            ))}
          </div>
        ) : null}
      </>
    );
  }

  return (
    <>
      <Field
        label={t('automations.at')}
        type="time"
        value={value.at}
        onChange={(ev) => onChange({ ...value, at: ev.target.value.slice(0, 5) })}
      />
      <div className="colony-field" role="group" aria-label={t('automations.days')}>
        <span className="automation-label">{t('automations.days')}</span>
        <div className="colony-row automation-days">
          {WEEK.map((d) => (
            <label key={d} className="check">
              <input
                type="checkbox"
                aria-label={dayName(i18n.language, d, 'long')}
                checked={value.days.includes(d)}
                onChange={(ev) =>
                  onChange({
                    ...value,
                    days: ev.target.checked
                      ? [...value.days, d]
                      : value.days.filter((x) => x !== d),
                  })
                }
              />
              <span>{dayName(i18n.language, d)}</span>
            </label>
          ))}
        </div>
      </div>
    </>
  );
}

function EventField({
  label,
  examples,
  value,
  onChange,
}: {
  label: string;
  examples: string[];
  value: string;
  onChange: (v: string) => void;
}) {
  const { t } = useTranslation();
  const list = `examples-${label.replace(/\W+/g, '-')}`;
  return (
    <>
      <Field
        label={label}
        value={value}
        maxLength={200}
        placeholder={t('automations.any')}
        {...(examples.length ? { list } : {})}
        onChange={(ev) => onChange(ev.target.value)}
      />
      {examples.length ? (
        <datalist id={list}>
          {examples.map((x) => (
            <option key={x} value={x} />
          ))}
        </datalist>
      ) : null}
    </>
  );
}

function NotifyFields({
  value,
  onChange,
  known,
  trigger,
}: {
  value: Step & { kind: 'notify' };
  onChange: (s: Step) => void;
  known: Known;
  trigger: Trigger;
}) {
  const { t } = useTranslation();
  const channels = known.channels.filter((c) => c.alerts || value.channelIds.includes(c.id));
  const fields =
    trigger.kind === 'event'
      ? (known.options.events.find((e) => e.type === trigger.type)?.fields ?? [])
      : [];
  return (
    <>
      <Field
        label={t('automations.notifyTitle')}
        value={value.title}
        maxLength={200}
        hint={t('automations.notifyTitleHint')}
        onChange={(ev) => onChange({ ...value, title: ev.target.value })}
      />
      <Field
        label={t('automations.notifyBody')}
        value={value.body}
        maxLength={2000}
        hint={t('automations.notifyBodyHint', {
          fields: fields.map((f) => `, {${f.key}}`).join(''),
        })}
        onChange={(ev) => onChange({ ...value, body: ev.target.value })}
      />
      <SelectField
        label={t('automations.severity')}
        value={value.severity}
        onChange={(v) => onChange({ ...value, severity: v as Severity })}
        options={SEVERITIES.map((x) => ({ value: x, label: t(`notifications.severity.${x}`) }))}
      />
      <div className="colony-field" role="group" aria-label={t('automations.channels')}>
        <span className="automation-label">{t('automations.channels')}</span>
        <span className="colony-hint">
          {t(channels.length ? 'automations.channelsHint' : 'automations.noChannels')}
        </span>
        {channels.map((c) => (
          <label key={c.id} className="check">
            <input
              type="checkbox"
              checked={value.channelIds.includes(c.id)}
              onChange={(ev) =>
                onChange({
                  ...value,
                  channelIds: ev.target.checked
                    ? [...value.channelIds, c.id]
                    : value.channelIds.filter((x) => x !== c.id),
                })
              }
            />
            <span>{c.name}</span>
          </label>
        ))}
      </div>
    </>
  );
}

function ActionFields({
  value,
  onChange,
  known,
  errors,
}: {
  value: Step & { kind: 'action' };
  onChange: (s: Step) => void;
  known: Known;
  errors: FormErrors;
}) {
  const { t } = useTranslation();
  const actions = known.options.actions
    .filter((a) => a.available || a.key === value.action)
    .sort((a, b) => a.moduleName.localeCompare(b.moduleName));
  const action = actions.find((a) => a.key === value.action);
  const boundTo = (a: ActionOption) =>
    known.integrations.filter((i) => i.type.startsWith(`${a.moduleId}.`));
  const choose = { value: '', label: t('automations.choose') };
  const bound = action?.target === 'integration' ? boundTo(action) : [];
  // With one integration there is nothing to choose (a suggestion names the action only).
  const only = bound.length === 1 && !value.target ? `integration:${bound[0]!.id}` : null;
  useEffect(() => {
    if (only) onChange({ ...value, target: only });
  });
  if (!actions.length) return <p className="colony-muted">{t('automations.noActions')}</p>;
  return (
    <>
      <SelectField
        label={t('automations.action')}
        value={value.action}
        onChange={(key) => {
          const next = actions.find((a) => a.key === key);
          onChange({
            kind: 'action',
            action: key,
            target: null,
            params: next?.paramsSchema ? withDefaults(next.paramsSchema, {}) : {},
          });
        }}
        options={[
          choose,
          ...(value.action && !action ? [{ value: value.action, label: value.action }] : []),
          ...actions.map((a) => ({ value: a.key, label: a.name, group: a.moduleName })),
        ]}
        hint={action?.description}
      />
      {action?.target === 'integration' ? (
        bound.length ? (
          <SelectField
            label={t('automations.on_integration')}
            value={value.target ?? ''}
            onChange={(target) => onChange({ ...value, target: target || null })}
            options={[
              choose,
              ...bound.map((i) => ({ value: `integration:${i.id}`, label: i.name })),
            ]}
          />
        ) : (
          <p className="colony-muted">{t('automations.noIntegration')}</p>
        )
      ) : null}
      {action?.target === 'device' ? (
        <SelectField
          label={t('automations.device')}
          value={value.target ?? ''}
          onChange={(target) => onChange({ ...value, target: target || null })}
          options={[
            choose,
            ...known.devices.map((d) => ({ value: `device:${d.id}`, label: d.name })),
          ]}
        />
      ) : null}
      {action?.target === 'container' && action.targetLookup ? (
        <ContainerField
          key={action.key}
          lookup={`${action.moduleId}.${action.targetLookup}`}
          value={value.target}
          onChange={(target) => onChange({ ...value, target })}
        />
      ) : null}
      {action?.paramsSchema ? (
        <SchemaForm
          schema={shownSchema(action.paramsSchema)}
          value={value.params}
          onChange={(params) => onChange({ ...value, params })}
          errors={errors}
          lookup={(name, q) => lookUp(`${action.moduleId}.${name}`, q)}
        />
      ) : null}
    </>
  );
}

const lookUp = (key: string, q: string) =>
  get<{ items: LookupHit[] }>(`/lookups/${key}?q=${encodeURIComponent(q)}`).then((r) => r.items);

/** A search box for a container; what it saves is the target of the one picked. */
function ContainerField({
  lookup,
  value,
  onChange,
}: {
  lookup: string;
  value: string | null;
  onChange: (target: string | null) => void;
}) {
  const { t } = useTranslation();
  const [label, setLabel] = useState(containerName(value));
  return (
    <SchemaForm
      schema={{
        type: 'object',
        properties: {
          label: {
            type: 'string',
            title: t('automations.container'),
            description: t('automations.containerHint'),
            'x-colony-lookup': lookup,
            'x-colony-lookup-fills': ['target'],
          },
        },
      }}
      value={{ label, ...(value ? { target: value } : {}) }}
      onChange={(v) => {
        setLabel(typeof v.label === 'string' ? v.label : '');
        onChange(typeof v.target === 'string' ? v.target : null);
      }}
      lookup={lookUp}
    />
  );
}

function ScreenFields({
  value,
  onChange,
  known,
}: {
  value: Step & { kind: 'screen' };
  onChange: (s: Step) => void;
  known: Known;
}) {
  const { t } = useTranslation();
  const screens = useQuery({
    queryKey: ['screens'],
    queryFn: () => get<{ items: Screen[] }>('/screens'),
  });
  const names = [...new Set((screens.data?.items ?? []).map((s) => s.name).filter(Boolean))];
  const shown =
    'boardId' in value.show
      ? value.show.boardId && `board:${value.show.boardId}`
      : `playlist:${value.show.playlistId}`;
  return (
    <>
      <SelectField
        label={t('automations.show')}
        value={shown || ''}
        onChange={(v) => {
          const [kind, id] = v.split(':');
          onChange({
            ...value,
            show: kind === 'playlist' ? { playlistId: Number(id) } : { boardId: Number(id ?? 0) },
          });
        }}
        options={[
          { value: '', label: t('automations.choose') },
          ...known.boards.map((b) => ({
            value: `board:${b.id}`,
            label: b.name,
            group: t('automations.boards'),
          })),
          ...known.playlists.map((p) => ({
            value: `playlist:${p.id}`,
            label: p.name,
            group: t('automations.playlists'),
          })),
        ]}
      />
      <Field
        label={t('automations.screen')}
        value={value.screen}
        maxLength={60}
        list="automation-screens"
        placeholder={t('automations.everyScreen')}
        hint={t('automations.screenHint')}
        onChange={(ev) => onChange({ ...value, screen: ev.target.value })}
      />
      <datalist id="automation-screens">
        {names.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
    </>
  );
}
