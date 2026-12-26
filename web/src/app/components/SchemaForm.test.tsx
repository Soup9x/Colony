import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../../i18n/index.js';
import { ApiError, type JsonSchema, type LookupHit } from '../api.js';
import { errorText } from './ErrorNote.js';
import {
  SchemaForm,
  serverFormErrors,
  validateForm,
  withDefaults,
  type FormErrors,
} from './SchemaForm.js';
import { makeQueryClient } from '../queryClient.js';

// React's act() environment flag for jsdom.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const schema: JsonSchema = {
  type: 'object',
  required: ['host', 'port'],
  properties: {
    host: { type: 'string', title: 'Host name', description: 'Where it runs' },
    port: { type: 'integer', minimum: 1, maximum: 65535, default: 8080 },
    useTls: { type: 'boolean', default: false },
    mode: { type: 'string', enum: ['fast', 'safe'] },
    apiKey: { type: 'string', writeOnly: true },
    tags: { type: 'array', items: { type: 'string' } },
    days: { type: 'array', items: { type: 'string', enum: ['mon', 'tue', 'wed'] } },
    advanced: {
      type: 'object',
      title: 'Advanced',
      properties: {
        retries: { type: 'integer', default: 3, minimum: 0 },
        note: { type: 'string', pattern: '^[a-z]+$' },
      },
    },
  },
};

let root: Root | null = null;
let latest: Record<string, unknown> = {};
const container = () => document.body.firstElementChild as HTMLElement;

function Harness({
  initial,
  errors,
  secretSet,
  form = schema,
  lookup,
}: {
  initial: Record<string, unknown>;
  errors?: FormErrors;
  secretSet?: Record<string, boolean>;
  form?: JsonSchema;
  lookup?: (name: string, q: string) => Promise<LookupHit[]>;
}) {
  const [value, setValue] = useState(initial);
  latest = value;
  return (
    <SchemaForm
      schema={form}
      value={value}
      onChange={(v) => {
        latest = v;
        setValue(v);
      }}
      errors={errors ?? {}}
      secretSet={secretSet ?? {}}
      lookup={lookup}
    />
  );
}

function render(el: React.ReactElement) {
  document.body.innerHTML = '<div></div>';
  root = createRoot(container());
  act(() => root!.render(el));
}

const byLabel = (text: string) => {
  const label = [...container().querySelectorAll('label, legend')].find((l) =>
    l.textContent?.trim().startsWith(text),
  );
  if (!label) throw new Error(`no label "${text}"`);
  const id = label.getAttribute('for');
  return (id ? document.getElementById(id) : label.querySelector('input')) as HTMLInputElement;
};

/** Set a value the way React notices (it tracks the native setter). */
function type(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = Object.getPrototypeOf(el) as object;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  act(() =>
    el.dispatchEvent(
      new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }),
    ),
  );
}

describe('SchemaForm', () => {
  beforeAll(async () => {
    await i18n.changeLanguage('en');
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = null;
  });

  it('fills defaults, including nested objects, but never for secrets', () => {
    expect(withDefaults(schema, { host: 'nas' })).toEqual({
      host: 'nas',
      port: 8080,
      useTls: false,
      advanced: { retries: 3 },
    });
  });

  it('renders a field per property with labels, hints and required marks', () => {
    render(<Harness initial={withDefaults(schema, {})} />);
    expect(byLabel('Host name *')).toBeInstanceOf(HTMLInputElement);
    expect(container().textContent).toContain('Where it runs');
    expect(byLabel('Port *').inputMode).toBe('numeric');
    expect(byLabel('Use tls').type).toBe('checkbox');
    expect(byLabel('Mode')).toBeInstanceOf(HTMLSelectElement);
    expect(byLabel('Api key').type).toBe('password');
    expect(container().querySelector('legend')?.textContent).toBe('Days');
    expect([...container().querySelectorAll('legend')].map((l) => l.textContent)).toContain(
      'Advanced',
    );
  });

  it('keeps the minus sign of a negative longitude, however it is typed or pasted', () => {
    const geo: JsonSchema = {
      type: 'object',
      properties: {
        latitude: { type: 'number', format: 'colony-latitude', minimum: -90, maximum: 90 },
        longitude: { type: 'number', format: 'colony-longitude', minimum: -180, maximum: 180 },
        offset: { type: 'number' },
      },
    };
    render(<Harness form={geo} initial={{ latitude: 43.2342, longitude: 86.2484 }} />);
    const lon = byLabel('Longitude');
    expect(lon.value).toBe('86.2484');
    // Typed over the old value one key at a time: the lone "-" stays.
    type(lon, '-');
    expect(lon.value).toBe('-');
    type(lon, '-86.2484');
    expect(latest.longitude).toBe(-86.2484);
    // Pasted from a map (typographic minus) or with a hemisphere.
    type(lon, '\u221286.2484');
    expect(latest.longitude).toBe(-86.2484);
    type(lon, '86.2484° W');
    expect(latest.longitude).toBe(-86.2484);
    expect(lon.value).toBe('86.2484° W');
    type(byLabel('Latitude'), '43.2342 N');
    expect(latest).toEqual({ latitude: 43.2342, longitude: -86.2484 });
    // Unreadable text is an error, never a silently changed number.
    type(lon, '86.2484 N');
    expect(latest.longitude).toBeNaN();
    expect(validateForm(i18n.t, geo, latest)).toEqual({ '/longitude': 'Enter a number.' });
    type(byLabel('Offset'), '\u22125');
    expect(latest.offset).toBe(-5);
  });

  it('lets a list field take a second line', () => {
    render(<Harness initial={{ host: 'nas', port: 1 }} />);
    const tags = byLabel('Tags') as unknown as HTMLTextAreaElement;
    type(tags, 'a\n');
    expect(tags.value).toBe('a\n');
    expect(latest.tags).toEqual(['a']);
    type(tags, 'a\nb');
    expect(latest.tags).toEqual(['a', 'b']);
    type(tags, '');
    expect(latest.tags).toBeUndefined();
  });

  it('searches a lookup field, clears stale values while typing and fills them on a pick', async () => {
    const geo: JsonSchema = {
      type: 'object',
      properties: {
        place: {
          type: 'string',
          'x-colony-lookup': 'place',
          'x-colony-lookup-fills': ['latitude', 'longitude'],
        },
        latitude: { type: 'number', format: 'colony-latitude' },
        longitude: { type: 'number', format: 'colony-longitude' },
      },
    };
    const asked: string[] = [];
    const lookup = (name: string, q: string) => {
      asked.push(`${name}:${q}`);
      return Promise.resolve([
        {
          label: 'North Muskegon, Michigan, US',
          detail: 'United States · 43.26, -86.27 · 49445',
          value: { place: 'North Muskegon, Michigan, US', latitude: 43.2561, longitude: -86.2676 },
        },
      ]);
    };
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <Harness
          form={geo}
          lookup={lookup}
          initial={{ place: 'Muskegon', latitude: 43.2342, longitude: 86.2484 }}
        />
      </QueryClientProvider>,
    );
    const box = byLabel('Place');
    expect(box.getAttribute('role')).toBe('combobox');
    type(box, '49445');
    // The old coordinates went with the old name.
    expect(latest).toEqual({ place: '49445' });
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(asked).toEqual(['place:49445']);
    await act(() => new Promise((r) => setTimeout(r, 20))); // the query settles
    const option = container().querySelector('[role=option] button') as HTMLButtonElement;
    expect(option.textContent).toContain('North Muskegon, Michigan, US');
    act(() => option.click());
    expect(latest).toEqual({
      place: 'North Muskegon, Michigan, US',
      latitude: 43.2561,
      longitude: -86.2676,
    });
    expect(byLabel('Longitude').value).toBe('-86.2676');
    expect(container().querySelector('[role=listbox]')).toBeNull();
    client.clear();
  });

  it('shows what a module says about a failed search at once, and asks for a pick', async () => {
    const geo: JsonSchema = {
      type: 'object',
      properties: {
        place: {
          type: 'string',
          'x-colony-lookup': 'place',
          'x-colony-lookup-fills': ['latitude'],
        },
        latitude: { type: 'number' },
      },
    };
    let asked = 0;
    const lookup = () => {
      asked++;
      return Promise.reject(new ApiError(502, 'module_failed', 'Add a key first.'));
    };
    const client = makeQueryClient();
    render(
      <QueryClientProvider client={client}>
        <Harness form={geo} lookup={lookup} initial={{ place: 'Springfield' }} />
      </QueryClientProvider>,
    );
    // Saved as typed earlier, without a pick.
    expect(container().textContent).toContain('Nothing was picked');
    type(byLabel('Latitude'), '1');
    expect(container().textContent).not.toContain('Nothing was picked');
    type(byLabel('Place'), 'Shelbyville');
    await act(() => new Promise((r) => setTimeout(r, 400)));
    await act(() => new Promise((r) => setTimeout(r, 20))); // the query settles
    expect(container().textContent).toContain('Add a key first.');
    expect(asked).toBe(1);
    client.clear();
  });

  it('edits values with the right types', () => {
    render(<Harness initial={withDefaults(schema, {})} />);
    type(byLabel('Host name'), 'nas.lan');
    type(byLabel('Port'), '9000');
    act(() => byLabel('Use tls').click());
    type(byLabel('Mode') as unknown as HTMLSelectElement, 'safe');
    type(byLabel('Tags') as unknown as HTMLTextAreaElement, 'a\n b \n\n c');
    // The "Days" checkboxes: tick "tue".
    act(() =>
      (
        container().querySelectorAll('fieldset input[type=checkbox]')[1] as HTMLInputElement
      ).click(),
    );
    type(byLabel('Retries'), '5');
    expect(latest).toEqual({
      host: 'nas.lan',
      port: 9000,
      useTls: true,
      mode: 'safe',
      tags: ['a', 'b', 'c'],
      days: ['tue'],
      advanced: { retries: 5 },
    });
    // Clearing an optional field removes it.
    type(byLabel('Mode') as unknown as HTMLSelectElement, '');
    expect('mode' in latest).toBe(false);
  });

  it('treats secrets as write-only: placeholder when stored, explicit clear', () => {
    render(<Harness initial={{ host: 'x', port: 1 }} secretSet={{ apiKey: true }} />);
    const key = byLabel('Api key');
    expect(key.value).toBe('');
    expect(key.placeholder).toMatch(/Stored/);
    const clear = [...container().querySelectorAll('colony-button')].find(
      (b) => b.textContent === 'Clear',
    ) as HTMLElement;
    act(() => clear.click());
    expect(latest.apiKey).toBeNull();
    expect(container().textContent).toContain('Will be cleared when you save.');
  });

  it('shows errors next to their fields', () => {
    render(
      <Harness
        initial={{}}
        errors={{ '/host': 'Required.', '/advanced/retries': 'At least 0.' }}
      />,
    );
    const host = byLabel('Host name');
    expect(host.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(host.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Required.',
    );
    expect(container().textContent).toContain('At least 0.');
  });
});

describe('validateForm', () => {
  const t = i18n.t.bind(i18n);
  it('checks required, ranges, lengths, patterns and nested objects', () => {
    expect(validateForm(t, schema, { port: 0, advanced: { retries: -1, note: 'ABC' } })).toEqual({
      '/host': 'Required.',
      '/port': 'At least 1.',
      '/advanced/retries': 'At least 0.',
      '/advanced/note': "Doesn't match the expected format.",
    });
    expect(validateForm(t, schema, { host: 'a', port: 2.5 })).toEqual({
      '/port': 'Enter a whole number.',
    });
    expect(validateForm(t, schema, { host: 'a', port: 80 })).toEqual({});
  });

  it('accepts a required secret that is already stored, unless it is being cleared', () => {
    const s: JsonSchema = {
      type: 'object',
      required: ['token'],
      properties: { token: { type: 'string', format: 'password' } },
    };
    expect(validateForm(t, s, {}, { token: true })).toEqual({});
    expect(validateForm(t, s, { token: null }, { token: true })).toEqual({ '/token': 'Required.' });
    expect(validateForm(t, s, {}, {})).toEqual({ '/token': 'Required.' });
  });
});

describe('serverFormErrors', () => {
  const t = i18n.t;
  it('puts the issues an integration was refused for on their fields', () => {
    const err = new ApiError(
      400,
      'integration_invalid',
      "The settings don't match the type: /url must match format \"uri\"; / must have required property 'host'",
      undefined,
      {
        issues: [
          { path: '/url', message: 'must match format "uri"' },
          { path: '/', message: "must have required property 'host'" },
          { path: '/advanced', message: "must have required property 'note'" },
          { path: '/tags/1', message: 'must NOT have fewer than 2 characters' },
          { path: '/', message: 'must match "then" schema' },
        ],
      },
    );
    expect(serverFormErrors(t, err)).toEqual({
      '/url': 'must match format "uri"',
      '/host': 'Required.',
      '/advanced/note': 'Required.',
      '/tags': 'must NOT have fewer than 2 characters',
    });
    // The form's error text says what is wrong too, not just that something is.
    expect(errorText(t, err)).toContain('/url must match format "uri"');
  });

  it("reads a module's refused settings from the message", () => {
    const err = new ApiError(
      400,
      'module_invalid_settings',
      "Invalid settings: /port must be >= 1; settings must have required property 'host'",
    );
    expect(serverFormErrors(t, err)).toEqual({ '/port': 'must be >= 1', '/host': 'Required.' });
    expect(errorText(t, err)).toContain('/port must be >= 1');
  });

  it('marks the secrets to enter again; errors without issues mark nothing', () => {
    const secret = new ApiError(400, 'integration_secret_required', 'x', undefined, {
      fields: ['apiKey'],
    });
    expect(serverFormErrors(t, secret)).toEqual({ '/apiKey': 'Required.' });
    expect(serverFormErrors(t, new ApiError(500, 'internal', 'x'))).toEqual({});
    expect(serverFormErrors(t, new TypeError('offline'))).toEqual({});
  });
});
