import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { ApiError, get, issuesOf, type JsonSchema, type LookupHit } from '../api.js';
import { IconField } from '../icons/IconPicker.js';
import { retryQuery } from '../queryClient.js';
import { coordinateOf, parseNumberInput, type Coordinate } from './numberInput.js';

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
  /** Runs a settings lookup (`x-colony-lookup`); without it those fields are plain text. */
  lookup?: (name: string, query: string) => Promise<LookupHit[]>;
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
  lookup,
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
        lookup={lookup}
      />
    </div>
  );
}

type FieldsProps = Required<
  Pick<Props, 'schema' | 'value' | 'onChange' | 'errors' | 'secretSet'>
> & {
  path: string;
  disabled: boolean | undefined;
  lookup: Props['lookup'];
};

function ObjectFields({
  schema,
  value,
  onChange,
  path,
  errors,
  secretSet,
  disabled,
  lookup,
}: FieldsProps) {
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
          onMerge={(patch) => {
            const next = { ...value, ...patch };
            for (const [k, v] of Object.entries(patch)) if (v === undefined) delete next[k];
            onChange(next);
          }}
          path={path ? `${path}/${key}` : `/${key}`}
          errors={errors}
          secretSet={path === '' ? secretSet : {}}
          disabled={disabled}
          lookup={lookup}
          siblings={value}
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
  /** Change several fields of the enclosing object at once (undefined removes one). */
  onMerge: (patch: Record<string, unknown>) => void;
  lookup: Props['lookup'];
  /** The other values of the enclosing object (an icon field reads its app's address). */
  siblings: Record<string, unknown>;
};

function SchemaField({
  name,
  schema,
  required,
  value,
  onChange,
  onMerge,
  path,
  errors,
  secretSet,
  disabled,
  lookup,
  siblings,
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
          lookup={lookup}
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

  const lookupName = schema['x-colony-lookup'];
  if (type === 'string' && lookupName && lookup) {
    return (
      <div className="colony-field">
        <label htmlFor={id}>{label}</label>
        <LookupField
          common={common}
          name={name}
          lookupName={lookupName}
          fills={schema['x-colony-lookup-fills'] ?? []}
          filled={(schema['x-colony-lookup-fills'] ?? []).some((f) => siblings[f] !== undefined)}
          value={value}
          lookup={lookup}
          onMerge={onMerge}
        />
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
          site={siteOf(siblings, schema['x-colony-icon-site'])}
          appName={typeof siblings.name === 'string' ? siblings.name : undefined}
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
      <NumberField
        common={common}
        integer={type === 'integer'}
        coordinate={coordinateOf(schema.format)}
        value={value}
        onChange={onChange}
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
    control = (
      <ListField
        common={common}
        numeric={typeOf(schema.items ?? {}) !== 'string'}
        placeholder={t('schemaForm.onePerLine')}
        value={value}
        onChange={onChange}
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
/**
 * A search box backed by a module's settings lookup. Typing changes the field (free text
 * still works) and clears what an earlier pick filled in, so the name and the values it came
 * with never disagree; picking a result fills in the field and those values.
 */
function LookupField({
  common,
  name,
  lookupName,
  fills,
  filled,
  value,
  lookup,
  onMerge,
}: {
  common: Record<string, unknown> & { id: string };
  name: string;
  lookupName: string;
  fills: string[];
  /** A pick filled in other fields, or someone typed them. */
  filled: boolean;
  value: unknown;
  lookup: NonNullable<Props['lookup']>;
  onMerge: (patch: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState<string | null>(null); // null: not searching
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setDebounced(query?.trim() ?? ''), 300);
    return () => clearTimeout(id);
  }, [query]);
  const searching = query !== null && debounced.length >= 2;
  const results = useQuery({
    queryKey: ['lookup', lookupName, debounced],
    queryFn: () => lookup(lookupName, debounced),
    enabled: searching,
    staleTime: 60_000,
    // The module says what is wrong ("add a key first"): show that now, not after more tries.
    retry: (failures, err) =>
      !(err instanceof ApiError && err.code === 'module_failed') && retryQuery(failures, err),
  });
  const listId = `${common.id}-results`;
  const items = searching ? (results.data ?? []) : [];
  // Saved as typed, without a pick: the fields it should have filled in are empty.
  const typed = query === null && typeof value === 'string' && value !== '';
  return (
    <div className="lookup">
      <input
        {...common}
        className="colony-input"
        type="search"
        role="combobox"
        autoComplete="off"
        aria-autocomplete="list"
        aria-expanded={items.length > 0}
        aria-controls={listId}
        placeholder={t('schemaForm.lookupPlaceholder')}
        value={query ?? (typeof value === 'string' ? value : '')}
        onChange={(e) => {
          setQuery(e.target.value);
          onMerge({
            [name]: e.target.value === '' ? undefined : e.target.value,
            ...Object.fromEntries(fills.map((f) => [f, undefined])),
          });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setQuery(null);
        }}
      />
      {searching ? (
        <div className="lookup-results" role="status" aria-live="polite">
          {results.isPending ? (
            <span className="colony-muted">{t('schemaForm.lookupSearching')}</span>
          ) : results.error ? (
            <span className="colony-error">{(results.error as Error).message}</span>
          ) : items.length === 0 ? (
            <span className="colony-muted">{t('schemaForm.lookupNone')}</span>
          ) : null}
          {items.length ? (
            <ul id={listId} role="listbox" aria-label={t('schemaForm.lookupResults')}>
              {items.map((r, i) => (
                <li key={`${r.label}-${i}`} role="option" aria-selected={false}>
                  <button
                    type="button"
                    onClick={() => {
                      onMerge({
                        ...Object.fromEntries(fills.map((f) => [f, undefined])),
                        ...r.value,
                      });
                      setQuery(null);
                    }}
                  >
                    <strong>{r.label}</strong>
                    {r.detail ? <span className="colony-muted">{r.detail}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : typed && fills.length > 0 && !filled ? (
        <div className="lookup-results">
          <span className="colony-muted">{t('schemaForm.lookupPick')}</span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * A number as text: what was typed stays as typed (a lone "-" included) and is parsed by
 * parseNumberInput. Unreadable text becomes NaN, which validateForm reports.
 */
function NumberField({
  common,
  integer,
  coordinate,
  value,
  onChange,
}: {
  common: Record<string, unknown>;
  integer: boolean;
  coordinate: Coordinate | undefined;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const shown = typeof value === 'number' && !Number.isNaN(value) ? String(value) : '';
  const [text, setText] = useState(shown);
  // Follow changes from outside (defaults, a place search), not our own parse of `text`.
  // (Object.is: NaN, our own "unreadable", equals itself.)
  if (!Object.is(parseNumberInput(text, coordinate), value)) setText(shown);
  return (
    <input
      {...common}
      className="colony-input"
      type="text"
      inputMode={integer ? 'numeric' : 'decimal'}
      autoComplete="off"
      spellCheck={false}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parseNumberInput(e.target.value, coordinate));
      }}
    />
  );
}

const parseList = (text: string, numeric: boolean): unknown[] | undefined => {
  const items = text
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);
  return items.length ? items.map((x) => (numeric ? Number(x) : x)) : undefined;
};

/** One value per line. Keeps what was typed: the line break before the next value too. */
function ListField({
  common,
  numeric,
  placeholder,
  value,
  onChange,
}: {
  common: Record<string, unknown>;
  numeric: boolean;
  placeholder: string;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  const shown = Array.isArray(value) ? value.join('\n') : '';
  const [text, setText] = useState(shown);
  // Follow changes from outside, not our own parse of `text`.
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a ?? null, (_k, v: unknown) => (Number.isNaN(v) ? 'NaN' : v)) ===
    JSON.stringify(b ?? null, (_k, v: unknown) => (Number.isNaN(v) ? 'NaN' : v));
  if (!same(parseList(text, numeric), value)) setText(shown);
  return (
    <textarea
      {...common}
      className="colony-input"
      rows={3}
      placeholder={placeholder}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parseList(e.target.value, numeric));
      }}
    />
  );
}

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

/**
 * What the server found wrong with a form it refused, by field: the same JSON pointers as
 * validateForm, so SchemaForm shows each message under its field. The server's schema check
 * knows rules this form doesn't (formats, combined rules, a module's own). Issues that
 * belong to no single field (the path is the whole form) are left to the form's error text.
 */
export function serverFormErrors(t: TFunction, err: unknown): FormErrors {
  if (!(err instanceof ApiError)) return {};
  const errors: FormErrors = {};
  const add = (path: string, message: string) => {
    // "/hosts/0": the list is one field here.
    const at = path.replace(/(\/\d+)+$/, '');
    if (at && at !== '/') errors[at] ??= message;
  };
  let issues = issuesOf(err);
  // Module settings come back as text only: "Invalid settings: /port must be >= 1; …".
  if (!issues.length && err.code === 'module_invalid_settings') {
    issues = err.message
      .replace(/^[^:]*:\s*/, '')
      .split('; ')
      .flatMap((part) => {
        const m = /^(\/\S*|settings) (.+)$/.exec(part);
        return m ? [{ path: m[1] === 'settings' ? '' : m[1]!, message: m[2]! }] : [];
      });
  }
  for (const { path, message } of issues) {
    // A missing required value is reported on the object that lacks it.
    const missing = /^must have required property '(.+)'$/.exec(message);
    const base = path === '/' ? '' : path;
    if (missing) add(`${base}/${missing[1]!}`, t('schemaForm.required'));
    else add(base, message);
  }
  // integration_secret_required: the secrets to type again.
  const fields = (err.details as { fields?: unknown } | undefined)?.fields;
  if (Array.isArray(fields)) {
    for (const f of fields) if (typeof f === 'string') add(`/${f}`, t('schemaForm.required'));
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

/** The app address an icon field may take its icon from (an http(s) sibling value). */
function siteOf(values: Record<string, unknown>, key: string | undefined): string | undefined {
  const v = key ? values[key] : undefined;
  return typeof v === 'string' && /^https?:\/\/\S+$/i.test(v.trim()) ? v.trim() : undefined;
}
