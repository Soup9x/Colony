import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../../i18n/index.js';
import type { JsonSchema } from '../api.js';
import { SchemaForm, validateForm, withDefaults, type FormErrors } from './SchemaForm.js';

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
}: {
  initial: Record<string, unknown>;
  errors?: FormErrors;
  secretSet?: Record<string, boolean>;
}) {
  const [value, setValue] = useState(initial);
  latest = value;
  return (
    <SchemaForm
      schema={schema}
      value={value}
      onChange={(v) => {
        latest = v;
        setValue(v);
      }}
      errors={errors ?? {}}
      secretSet={secretSet ?? {}}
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
    expect(byLabel('Port *').type).toBe('number');
    expect(byLabel('Use tls').type).toBe('checkbox');
    expect(byLabel('Mode')).toBeInstanceOf(HTMLSelectElement);
    expect(byLabel('Api key').type).toBe('password');
    expect(container().querySelector('legend')?.textContent).toBe('Days');
    expect([...container().querySelectorAll('legend')].map((l) => l.textContent)).toContain(
      'Advanced',
    );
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
