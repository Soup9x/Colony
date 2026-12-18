import { useQuery } from '@tanstack/react-query';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { get, type JsonSchema } from '../api.js';
import { IconField } from '../icons/IconPicker.js';

/**
 * Renders a settings form from a module's JSON Schema (object at the top). Supports strings
 * (enum or `oneOf` of `const`+`title` → select, password/writeOnly → password, long →
 * textarea, `format: "colony-icon"` → the icon picker), integers (`format: "colony-device"`
 * → a device from the inventory), numbers, booleans, string arrays, enum arrays and nested
 * objects. Anything else gets a JSON editor. The server validates again with the full
 * schema; this catches the common mistakes early.
 */

type Value = Record<string, unknown>;
export type FormErrors = Record<string, string>;

type Props = {
  schema: JsonSchema;
  value: Value;
  onChange: (v: Value) => void;
  errors?: FormErrors;
  /** Secret fields that already have a stored value. */
  secretSet?: Record<string, boolean>;
  disabled?: boolean;
};

/** `oneOf` of `{const, title}` as labelled choices; plain `enum` stays as it is. */
function choicesOf(s: JsonSchema): { value: unknown; label: string }[] | null {
  if (!s.oneOf?.length || !s.oneOf.every((o) => 'const' in o)) return null;
  return s.oneOf.map((o) => ({ value: o.const, label: o.title ?? String(o.const) }));
}

/** A device from the inventory, for `format: "colony-device"`. */
function DeviceSelect({
  common,
  required,
  value,
  onChange,
}: {
  common: Record<string, unknown>;
  required: boolean;
  value: number | undefined;
  onChange: (v: unknown) => void;
}) {
  const { t } = useTranslation();
  const devices = useQuery({
    queryKey: ['devices'],
    queryFn: () => get<{ items: { id: number; name: string }[] }>('/devices'),
  });
  return (
    <select
      {...common}
      className="colony-select"
      value={value === undefined ? '' : String(value)}
      onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
    >
      {!required || value === undefined ? <option value="">{t('schemaForm.none')}</option> : null}
      {(devices.data?.items ?? []).map((d) => (
        <option key={d.id} value={d.id}>
          {d.name}
        </option>
      ))}
    </select>
  );
}

const typeOf = (s: JsonSchema): string | undefined =>
  Array.isArray(s.type) ? s.type.find((x) => x !== 'null') : s.type;
const isSecret = (s: JsonSchema) => s.writeOnly === true || s.format === 'password';
/** Sentence-case label from a key when the schema has no title: "useTls" → "Use tls". */
const humanize = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());

export function SchemaForm({
  schema,
  value,
  onChange,
  errors = {},
  secretSet = {},
  disabled,
}: Props) {
  return (
    <div className="colony-stack schema-form">
      <ObjectFields
        schema={schema}
        value={value}
        onChange={onChange}
        path=""
        errors={errors}
        secretSet={secretSet}
        disabled={disabled}
      />
    </div>
  );
}

type FieldsProps = Required<
  Pick<Props, 'schema' | 'value' | 'onChange' | 'errors' | 'secretSet'>
> & {
  path: string;
  disabled: boolean | undefined;
};

function ObjectFields({ schema, value, onChange, path, errors, secretSet, disabled }: FieldsProps) {
  const required = new Set(schema.required ?? []);
  return (
    <>
      {Object.entries(schema.properties ?? {}).map(([key, prop]) => (
        <SchemaField
          key={key}
          name={key}
          schema={prop}
          required={required.has(key)}
          value={value[key]}
          onChange={(v) => {
            const next = { ...value };
            if (v === undefined) delete next[key];
            else next[key] = v;
            onChange(next);
          }}
          path={path ? `${path}/${key}` : `/${key}`}
          errors={errors}
          secretSet={path === '' ? secretSet : {}}
          disabled={disabled}
        />
      ))}
    </>
  );
}

type FieldProps = {
  name: string;
  schema: JsonSchema;
  required: boolean;
  value: unknown;
  onChange: (v: unknown) => void;
  path: string;
  errors: FormErrors;
  secretSet: Record<string, boolean>;
  disabled: boolean | undefined;
};

function SchemaField({
  name,
  schema,
  required,
  value,
  onChange,
  path,
  errors,
  secretSet,
  disabled,
}: FieldProps) {
  const { t } = useTranslation();
  const id = useId();
  const label = (schema.title ?? humanize(name)) + (required ? ' *' : '');
  const error = errors[path];
  const type = typeOf(schema);
  const describedBy = error || schema.description ? `${id}-d` : undefined;
  const note = error ? (
    <span id={`${id}-d`} className="colony-error">
      {error}
    </span>
  ) : schema.description ? (
    <span id={`${id}-d`} className="colony-hint">
      {schema.description}
    </span>
  ) : null;
  const common = {
    id,
    disabled,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy,
  };

  if (type === 'object' && schema.properties) {
    return (
      <fieldset className="schema-fieldset">
        <legend>{label}</legend>
        {schema.description ? <p className="colony-hint">{schema.description}</p> : null}
        <ObjectFields
          schema={schema}
          value={(value as Value | undefined) ?? {}}
          onChange={onChange}
          path={path}
          errors={errors}
          secretSet={secretSet}
          disabled={disabled}
        />
      </fieldset>
    );
  }

  if (type === 'boolean') {
    return (
      <div className="colony-field">
        <label className="check" htmlFor={id}>
          <input
            {...common}
            type="checkbox"
            checked={value === true}
            onChange={(e) => onChange(e.target.checked)}
          />
          <span>{label}</span>
        </label>
        {note}
      </div>
    );
  }

  if (type === 'string' && schema.format === 'colony-icon') {
    return (
      <div className="colony-field">
        <IconField
          label={label}
          value={typeof value === 'string' ? value : null}
          onChange={(icon) => onChange(icon ?? undefined)}
        />
        {note}
      </div>
    );
  }

  const choices = choicesOf(schema);
  let control;
  if (type === 'integer' && schema.format === 'colony-device') {
    control = (
      <DeviceSelect
        common={common}
        required={required}
        value={typeof value === 'number' ? value : undefined}
        onChange={onChange}
      />
    );
  } else if (choices && type !== 'array') {
    const options = choices;
    control = (
      <select
        {...common}
        className="colony-select"
        value={value === undefined ? '' : String(value)}
        onChange={(e) => {
          const hit = options.find((o) => String(o.value) === e.target.value);
          onChange(e.target.value === '' ? undefined : hit?.value);
        }}
      >
        {!required || value === undefined ? <option value="">{t('schemaForm.none')}</option> : null}
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
    );
  } else if (schema.enum && type !== 'array') {
    const options = schema.enum;
    control = (
      <select
        {...common}
        className="colony-select"
        value={value === undefined ? '' : String(value)}
        onChange={(e) => {
          const hit = options.find((o) => String(o) === e.target.value);
          onChange(e.target.value === '' ? undefined : hit);
        }}
      >
        {!required || value === undefined ? <option value="">{t('schemaForm.none')}</option> : null}
        {options.map((o) => (
          <option key={String(o)} value={String(o)}>
            {String(o)}
          </option>
        ))}
      </select>
    );
  } else if (type === 'string' && isSecret(schema)) {
    const stored = secretSet[name] === true;
    control = (
      <div className="colony-row secret-row">
        <input
          {...common}
          className="colony-input grow"
          type="password"
          autoComplete="new-password"
          placeholder={stored ? t('schemaForm.secretStored') : ''}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
        />
        {stored && value !== null ? (
          <colony-button
            variant="ghost"
            size="sm"
            disabled={disabled || undefined}
            onClick={() => onChange(null)}
          >
            {t('schemaForm.clearSecret')}
          </colony-button>
        ) : null}
        {value === null ? (
          <span className="colony-muted">{t('schemaForm.secretWillClear')}</span>
        ) : null}
      </div>
    );
  } else if (
    type === 'string' &&
    (schema.maxLength ?? 0) > 200 &&
    schema.format !== 'uri' &&
    schema.format !== 'email'
  ) {
    control = (
      <textarea
        {...common}
        className="colony-input"
        rows={4}
        value={typeof value === 'string' ? value : ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
      />
    );
  } else if (type === 'string') {
    const inputType =
      schema.format === 'uri' ? 'url' : schema.format === 'email' ? 'email' : 'text';
    control = (
      <input
        {...common}
        className="colony-input"
        type={inputType}
        value={typeof value === 'string' ? value : ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : e.target.value)}
      />
    );
  } else if (type === 'number' || type === 'integer') {
    control = (
      <input
        {...common}
        className="colony-input"
        type="number"
        step={type === 'integer' ? 1 : 'any'}
        min={schema.minimum}
        max={schema.maximum}
        value={typeof value === 'number' ? value : ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
      />
    );
  } else if (type === 'array' && schema.items?.enum) {
    const selected = new Set(Array.isArray(value) ? value : []);
    return (
      <fieldset className="schema-fieldset">
        <legend>{label}</legend>
        <div className="colony-row">
          {schema.items.enum.map((o) => (
            <label key={String(o)} className="check">
              <input
                type="checkbox"
                disabled={disabled}
                checked={selected.has(o)}
                onChange={(e) => {
                  const next = schema.items!.enum!.filter((x) =>
                    x === o ? e.target.checked : selected.has(x),
                  );
                  onChange(next.length ? next : undefined);
                }}
              />
              <span>{String(o)}</span>
            </label>
          ))}
        </div>
        {note}
      </fieldset>
    );
  } else if (
    type === 'array' &&
    ['string', 'number', 'integer'].includes(typeOf(schema.items ?? {}) ?? '')
  ) {
    const numeric = typeOf(schema.items ?? {}) !== 'string';
    control = (
      <textarea
        {...common}
        className="colony-input"
        rows={3}
        placeholder={t('schemaForm.onePerLine')}
        value={Array.isArray(value) ? value.join('\n') : ''}
        onChange={(e) => {
          const items = e.target.value
            .split('\n')
            .map((x) => x.trim())
            .filter(Boolean);
          onChange(items.length ? items.map((x) => (numeric ? Number(x) : x)) : undefined);
        }}
      />
    );
  } else {
    control = <JsonField common={common} value={value} onChange={onChange} />;
  }

  return (
    <div className="colony-field">
      <label htmlFor={id}>{label}</label>
      {control}
      {note}
    </div>
  );
}

/** Fallback for shapes the form doesn't know: edit as JSON. */
function JsonField({
  common,
  value,
  onChange,
}: {
  common: Record<string, unknown>;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  return (
    <textarea
      {...common}
      className="colony-input mono"
      rows={4}
      defaultValue={value === undefined ? '' : JSON.stringify(value, null, 2)}
      onBlur={(e) => {
        if (e.target.value.trim() === '') return onChange(undefined);
        try {
          onChange(JSON.parse(e.target.value));
        } catch {
          /* leave as is; the server reports the error */
        }
      }}
    />
  );
}

/** Fill in schema defaults for missing values (top level and nested objects). */
export function withDefaults(schema: JsonSchema, value: Value): Value {
  const out: Value = { ...value };
  for (const [k, p] of Object.entries(schema.properties ?? {})) {
    if (out[k] === undefined && p.default !== undefined && !isSecret(p))
      out[k] = structuredClone(p.default);
    if (
      typeOf(p) === 'object' &&
      p.properties &&
      (out[k] === undefined || typeof out[k] === 'object')
    ) {
      const nested = withDefaults(p, (out[k] as Value | undefined) ?? {});
      if (Object.keys(nested).length) out[k] = nested;
    }
  }
  return out;
}

/** Client-side checks for the common rules. Paths are JSON pointers ("/port"). */
export function validateForm(
  t: TFunction,
  schema: JsonSchema,
  value: Value,
  secretSet: Record<string, boolean> = {},
  path = '',
): FormErrors {
  const errors: FormErrors = {};
  for (const [k, p] of Object.entries(schema.properties ?? {})) {
    const v = value[k];
    const at = `${path}/${k}`;
    const missing = v === undefined || v === null || v === '';
    if (missing) {
      const storedSecret = path === '' && isSecret(p) && secretSet[k] && v !== null;
      if (schema.required?.includes(k) && !storedSecret) errors[at] = t('schemaForm.required');
      continue;
    }
    const type = typeOf(p);
    if ((type === 'number' || type === 'integer') && typeof v === 'number') {
      if (Number.isNaN(v)) errors[at] = t('schemaForm.number');
      else if (type === 'integer' && !Number.isInteger(v)) errors[at] = t('schemaForm.integer');
      else if (p.minimum !== undefined && v < p.minimum)
        errors[at] = t('schemaForm.min', { min: p.minimum });
      else if (p.maximum !== undefined && v > p.maximum)
        errors[at] = t('schemaForm.max', { max: p.maximum });
    }
    if (type === 'string' && typeof v === 'string') {
      if (p.minLength !== undefined && v.length < p.minLength)
        errors[at] = t('schemaForm.minLength', { n: p.minLength });
      else if (p.maxLength !== undefined && v.length > p.maxLength)
        errors[at] = t('schemaForm.maxLength', { n: p.maxLength });
      else if (p.pattern && !safeTest(p.pattern, v)) errors[at] = t('schemaForm.pattern');
    }
    if (type === 'object' && p.properties && typeof v === 'object') {
      Object.assign(errors, validateForm(t, p, v as Value, {}, at));
    }
  }
  return errors;
}

function safeTest(pattern: string, v: string) {
  try {
    return new RegExp(pattern, 'u').test(v);
  } catch {
    return true;
  }
}
