import type { ElementContext, PageElementContext } from '@colony/sdk';
import type { ListData, MonitorData, MonitorView, PageData } from './backend.ts';
import {
  describeUrl,
  fieldsOf,
  percent,
  urlOf,
  type Fields,
  type Incident,
  type Kind,
} from './monitors.ts';

/**
 * Pulse in the browser: the Uptime list, a single monitor with its response time, and the
 * Pulse page (every monitor, the last incidents, and for admins adding and removing).
 * Built from design-system elements and tokens; text goes in through textContent.
 */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  .pad { height: 100%; box-sizing: border-box; padding: var(--colony-space-2) var(--colony-space-3);
    display: flex; flex-direction: column; gap: var(--colony-space-2); overflow: hidden; }
  .scroll { overflow-y: auto; }
  .empty { color: var(--colony-color-text-muted); padding: var(--colony-space-3); margin: 0; }
  .row { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: var(--colony-weight-medium); }
  .num { font-variant-numeric: tabular-nums; white-space: nowrap; }
  .muted { color: var(--colony-color-text-muted); }
  .down { color: var(--colony-color-down); }
  .note { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); margin: 0; }
  .note.error { color: var(--colony-color-down); }
  .note a { color: var(--colony-color-accent); }
  .numbers { display: flex; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-5); font-variant-numeric: tabular-nums; }
  .n { display: flex; flex-direction: column; }
  .n .l { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em; }
  .n .v { font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); white-space: nowrap; }
  .chart { display: block; }
  .bars { display: flex; gap: 2px; align-items: stretch; height: 20px; flex: 1; min-width: 96px; max-width: 320px; }
  .bars i { flex: 1; border-radius: 2px; background: var(--colony-color-border); }
  .bars i.up { background: var(--colony-color-up); }
  .bars i.degraded { background: var(--colony-color-degraded); }
  .bars i.down { background: var(--colony-color-down); }
  h2 { margin: 0; font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); }
  h3 { margin: var(--colony-space-4) 0 var(--colony-space-1); font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium);
    color: var(--colony-color-text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
  .page { display: flex; flex-direction: column; gap: var(--colony-space-2); padding: var(--colony-space-4); max-width: 960px; }
  .card { border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); background: var(--colony-color-surface);
    padding: var(--colony-space-3); display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .card .row { flex-wrap: wrap; }
  .card .name { flex: 1 1 160px; }
  .url { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); overflow-wrap: anywhere; }
  form.card { display: flex; flex-direction: row; flex-wrap: wrap; gap: var(--colony-space-2); align-items: end; }
  label { display: flex; flex-direction: column; gap: var(--colony-space-1); font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); flex: 1 1 160px; }
  label[hidden] { display: none; }
  .hint { flex-basis: 100%; }
  label.narrow { flex: 0 1 150px; }
  input, select { font: inherit; font-size: var(--colony-text-sm); color: var(--colony-color-text); background: var(--colony-color-bg);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); padding: var(--colony-space-2) var(--colony-space-3); min-width: 0; }
  input:focus-visible, select:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 1px; }
`;

const NO_MONITORS = 'No monitors yet. Add the first one on the Pulse page.';

/** A ping on the LAN often takes less than a millisecond. */
const ms = (v: number | null) => (v === null ? '—' : v < 1 ? '< 1 ms' : `${v} ms`);

function dot(m: MonitorView) {
  const d = document.createElement('colony-status');
  d.setAttribute('state', m.state);
  d.setAttribute('variant', 'dot');
  // No label: the name stands next to it. The reason shows on hover and to screen readers.
  if (m.state === 'down') d.setAttribute('reason', m.reason ?? 'no answer');
  return d;
}

/** The last 24 hours as one block per hour. */
function bars(m: MonitorView) {
  const box = el('div', 'bars');
  box.setAttribute('role', 'img');
  box.setAttribute('aria-label', `Uptime over the last 24 hours: ${percent(m.uptime.d1)}`);
  m.uptime.bars.forEach((v, i) => {
    const b = el('i', v === null ? '' : v >= 0.999 ? 'up' : v >= 0.5 ? 'degraded' : 'down');
    const ago = 23 - i;
    b.title = `${ago === 0 ? 'The last hour' : `${ago + 1} hours ago`}: ${v === null ? 'no checks' : percent(v)}`;
    box.append(b);
  });
  return box;
}

function number(label: string, value: string) {
  const n = el('div', 'n');
  n.append(el('span', 'l', label), el('span', 'v', value));
  return n;
}

function sinceText(m: MonitorView, ctx: ElementContext | null) {
  if (m.state === 'unknown' && m.failure) return `Last check failed: ${m.failure}. Checking again…`;
  if (m.state === 'unknown' && m.reason) return `Can't check this: ${m.reason}`;
  if (m.state === 'unknown' || !m.since) return 'Waiting for the first check…';
  const when = ctx?.format ? ctx.format.relative(m.since) : '';
  return m.state === 'down' ? `Down since ${when}: ${m.reason ?? 'no answer'}` : `Up since ${when}`;
}

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D, C extends ElementContext = ElementContext> extends HTMLElement {
  #data: D | null = null;
  #options: Record<string, unknown> = {};
  #context: C | null = null;
  #queued = false;
  protected readonly root = this.attachShadow({ mode: 'open' });

  get data(): D | null {
    return this.#data;
  }
  set data(v: D | null) {
    this.#data = v;
    this.queue();
  }
  get options() {
    return this.#options;
  }
  set options(v: Record<string, unknown>) {
    this.#options = v ?? {};
    this.queue();
  }
  get context(): C | null {
    return this.#context;
  }
  set context(v: C | null) {
    this.#context = v;
    this.queue();
  }
  set size(_v: string) {
    this.queue();
  }
  connectedCallback() {
    this.queue();
  }
  protected queue() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      this.render();
    });
  }
  protected render() {
    const style = el('style');
    style.textContent = CSS;
    this.root.replaceChildren(style, ...this.view());
  }
  protected view(): Node[] {
    return [];
  }
}

class List extends Base<ListData> {
  protected override view() {
    if (!this.data) return [el('p', 'empty', 'Loading…')];
    if (!this.data.monitors.length) return [el('p', 'empty', NO_MONITORS)];
    const pad = el('div', 'pad scroll');
    for (const m of this.data.monitors) {
      const row = el('div', 'row');
      row.title = sinceText(m, this.context);
      row.append(
        dot(m),
        el('span', 'name', m.name),
        el('span', 'num muted', percent(m.uptime.d1)),
        el(
          'span',
          m.state === 'down' ? 'num down' : 'num',
          m.state === 'down' ? 'down' : ms(m.responseMs),
        ),
      );
      pad.append(row);
    }
    return [pad];
  }
}

class Single extends Base<MonitorData> {
  protected override view() {
    const d = this.data;
    if (!d) return [el('p', 'empty', 'Loading…')];
    const m = d.monitor;
    if (!m) return [el('p', 'empty', d.any ? 'That monitor is gone.' : NO_MONITORS)];
    const pad = el('div', 'pad');
    const head = el('div', 'row');
    head.append(dot(m), el('span', 'name', m.name));
    const numbers = el('div', 'numbers');
    numbers.append(
      number('24 hours', percent(m.uptime.d1)),
      number('7 days', percent(m.uptime.d7)),
      number('30 days', percent(m.uptime.d30)),
      number('Response', ms(m.responseMs)),
    );
    pad.append(head, numbers);
    pad.append(el('p', m.state === 'down' ? 'note error' : 'note', sinceText(m, this.context)));
    if (d.response && d.response.x.length >= 2) {
      const c = document.createElement('colony-chart') as HTMLElement & { data: unknown };
      c.className = 'chart';
      c.setAttribute('height', String(this.#chartHeight));
      c.data = {
        x: d.response.x,
        series: [{ label: 'Response', values: d.response.ms, unit: ' ms' }],
      };
      pad.append(c);
      this.#chart = c;
    }
    return [pad];
  }

  // The chart has a fixed height: give it what the widget has left under the numbers.
  #chart: HTMLElement | null = null;
  #chartHeight = 120;
  #observer: ResizeObserver | null = null;

  protected override render() {
    this.#chart = null;
    super.render();
    this.#fit();
  }

  #fit() {
    const c = this.#chart;
    if (!c || !this.clientHeight) return;
    const top = c.getBoundingClientRect().top - this.getBoundingClientRect().top;
    // The legend sits under the plot and is not part of its height.
    const free = Math.max(60, Math.floor(this.clientHeight - top - 36));
    if (Math.abs(free - this.#chartHeight) < 4) return;
    this.#chartHeight = free;
    c.setAttribute('height', String(free));
  }

  override connectedCallback() {
    super.connectedCallback();
    this.#observer = new ResizeObserver(() => this.#fit());
    this.#observer.observe(this);
  }
  disconnectedCallback() {
    this.#observer?.disconnect();
    this.#observer = null;
  }
}

const INTERVALS: [number, string][] = [
  [30, 'Every 30 seconds'],
  [60, 'Every minute'],
  [300, 'Every 5 minutes'],
  [900, 'Every 15 minutes'],
  [3600, 'Every hour'],
];

/** The kinds of check: the option's text, and how the address field reads for it. */
const KINDS: Record<Kind, { option: string; label: string; placeholder: string; hint: string }> = {
  http: {
    option: 'Web address',
    label: 'Address',
    placeholder: 'https://photos.example.com',
    hint: 'Up when it answers. Anything below HTTP 500 counts, so a login page is fine.',
  },
  ping: {
    option: 'Ping',
    label: 'Host or IP address',
    placeholder: '192.168.1.1',
    hint: 'Up when the host answers a ping (ICMP). Some devices and firewalls ignore pings.',
  },
  tcp: {
    option: 'TCP port',
    label: 'Host or IP address',
    placeholder: 'nas.lan',
    hint: 'Up when the port accepts a connection: SSH, a database, a game server on TCP.',
  },
  dns: {
    option: 'DNS',
    label: 'Name to look up',
    placeholder: 'example.com',
    hint: 'Up when the name has a record. Enter your own DNS server to check that it answers.',
  },
};
const RECORDS = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT'];

/**
 * The page. Its form is built once and kept: the list below it is redrawn whenever new data
 * arrives, and that mustn't wipe what someone is typing.
 */
class Page extends Base<PageData, PageElementContext> {
  #built = false;
  #list = el('div');
  #form: HTMLFormElement | null = null;
  #name = el('input');
  #kind = el('select');
  #address = el('input');
  #addressLabel = el('span');
  #port = el('input');
  #record = el('select');
  #server = el('input');
  #kindFields: [Kind, HTMLElement][] = [];
  #hint = el('p', 'note hint');
  #interval = el('select');
  #submit = el('colony-button' as 'button', '', 'Add');
  #cancel = el('colony-button' as 'button', '', 'Cancel');
  #message = el('p', 'note');
  #dns = el('p', 'note');
  #editing: string | null = null;

  protected override render() {
    if (!this.#built) this.#build();
    const admin = !!this.context?.runAction && !this.context.readOnly;
    if (this.#form) this.#form.hidden = !admin;
    this.#showDns(admin);
    this.#list.replaceChildren(...this.#content(admin));
  }

  #build() {
    this.#built = true;
    const style = el('style');
    style.textContent = CSS;
    const page = el('div', 'page');
    page.append(el('h2', '', 'Pulse'));
    page.append(
      el('p', 'note', 'Colony checks each monitor on its interval, from the Colony server.'),
      this.#dns,
    );

    const form = el('form', 'card');
    this.#form = form;
    this.#name.required = true;
    this.#name.maxLength = 60;
    this.#name.placeholder = 'Photos';
    this.#address.required = true;
    this.#address.maxLength = 1900;
    this.#address.autocapitalize = 'off';
    this.#address.spellcheck = false;
    this.#port.type = 'number';
    this.#port.min = '1';
    this.#port.max = '65535';
    this.#port.placeholder = '22';
    this.#server.maxLength = 260;
    this.#server.placeholder = "Colony's own";
    this.#server.autocapitalize = 'off';
    this.#server.spellcheck = false;
    for (const [kind, k] of Object.entries(KINDS)) {
      const o = el('option', '', k.option);
      o.value = kind;
      this.#kind.append(o);
    }
    for (const type of RECORDS) this.#record.append(el('option', '', type));
    this.#kind.addEventListener('change', () => this.#showKind());
    for (const [sec, label] of INTERVALS) {
      const o = el('option', '', label);
      o.value = String(sec);
      this.#interval.append(o);
    }
    this.#interval.value = '60';
    const field = (label: string | HTMLElement, input: HTMLElement, cls = '') => {
      const l = el('label', cls);
      l.append(label, input);
      return l;
    };
    this.#submit.setAttribute('variant', 'primary');
    this.#submit.setAttribute('type', 'submit');
    this.#cancel.setAttribute('variant', 'ghost');
    this.#cancel.setAttribute('type', 'button');
    this.#cancel.hidden = true;
    this.#cancel.addEventListener('click', () => this.#edit(null));
    const port = field('Port', this.#port, 'narrow');
    const record = field('Record', this.#record, 'narrow');
    const server = field('DNS server (optional)', this.#server);
    this.#kindFields = [
      ['tcp', port],
      ['dns', record],
      ['dns', server],
    ];
    form.append(
      field('Name', this.#name),
      field('Check', this.#kind, 'narrow'),
      field(this.#addressLabel, this.#address),
      port,
      record,
      server,
      field('How often', this.#interval, 'narrow'),
      this.#submit,
      this.#cancel,
      this.#hint,
    );
    this.#showKind();
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.#save();
    });
    page.append(form, this.#message, this.#list);
    this.root.replaceChildren(style, page);
  }

  /** Which DNS servers the names are looked up at, and for admins where to change it. */
  #showDns(admin: boolean) {
    const d = this.data;
    this.#dns.hidden = !d;
    if (!d) return;
    this.#dns.className = d.dnsInvalid ? 'note error' : 'note';
    const own = "the Colony server's own DNS";
    this.#dns.replaceChildren(
      d.dnsInvalid
        ? `The DNS servers in Pulse's settings aren't all IP addresses, so names are looked up by ${own}. `
        : `Names are looked up by ${d.dnsServer ?? own}. `,
    );
    this.#server.placeholder = d.dnsServer ?? "Colony's own";
    if (!admin) return;
    const change = el('a', '', 'Change DNS servers');
    change.href = '/admin/modules/pulse';
    change.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      this.context?.navigate('/admin/modules/pulse');
    });
    this.#dns.append(change);
  }

  get #kindNow() {
    return this.#kind.value as Kind;
  }

  /** Show the fields this kind of check needs. */
  #showKind() {
    const kind = this.#kindNow;
    const k = KINDS[kind];
    this.#addressLabel.textContent = k.label;
    this.#address.placeholder = k.placeholder;
    this.#address.inputMode = kind === 'http' ? 'url' : 'text';
    this.#hint.textContent = k.hint;
    this.#port.required = kind === 'tcp';
    for (const [of, field] of this.#kindFields) field.hidden = of !== kind;
    // A hidden field with a bad value would keep the form from being sent.
    this.#port.disabled = kind !== 'tcp';
  }

  #edit(m: MonitorView | null) {
    this.#editing = m?.id ?? null;
    this.#name.value = m?.name ?? '';
    // After adding one, the next is often of the same kind.
    const f: Fields = m ? fieldsOf(m.url) : { ...fieldsOf(''), kind: this.#kindNow };
    this.#kind.value = f.kind;
    this.#address.value = f.address;
    this.#port.value = f.port;
    this.#record.value = f.record;
    this.#server.value = f.server;
    this.#showKind();
    this.#interval.value = String(
      INTERVALS.some(([s]) => s === m?.intervalSec) ? m!.intervalSec : 60,
    );
    this.#submit.textContent = m ? 'Save' : 'Add';
    this.#cancel.hidden = !m;
    if (m) this.#name.focus();
  }

  #say(text: string, error = false) {
    this.#message.className = error ? 'note error' : 'note';
    this.#message.textContent = text;
  }

  async #run(action: string, params: Record<string, unknown>): Promise<boolean> {
    const run = this.context?.runAction;
    if (!run) return false;
    try {
      const r = await run(`pulse.${action}`, null, params);
      if (r.status === 'cancelled') return false;
      this.#say(r.message ?? 'Done.');
      this.context?.refresh?.();
      return true;
    } catch (err) {
      this.#say((err as Error).message, true);
      return false;
    }
  }

  async #save() {
    const params = {
      name: this.#name.value.trim(),
      url: urlOf({
        kind: this.#kindNow,
        address: this.#address.value,
        port: this.#port.value,
        record: this.#record.value,
        server: this.#server.value,
      }),
      intervalSec: Number(this.#interval.value),
    };
    if (!params.name || !this.#address.value.trim()) return;
    this.#submit.setAttribute('loading', '');
    const ok = this.#editing
      ? await this.#run('update', { id: this.#editing, ...params })
      : await this.#run('add', params);
    this.#submit.removeAttribute('loading');
    if (ok) this.#edit(null);
  }

  #content(admin: boolean): Node[] {
    const d = this.data;
    if (!d) return [el('p', 'empty', 'Loading…')];
    const out: Node[] = [];
    if (!d.monitors.length) {
      out.push(
        el(
          'p',
          'empty',
          admin
            ? 'No monitors yet. Add the first one above.'
            : 'No monitors yet. An admin can add them here.',
        ),
      );
    }
    for (const m of d.monitors) out.push(this.#card(m, admin));
    if (d.incidents.length) {
      out.push(el('h3', '', 'Incidents'));
      for (const i of d.incidents) out.push(this.#incident(i));
    }
    return out;
  }

  #card(m: MonitorView, admin: boolean) {
    const card = el('div', 'card');
    const top = el('div', 'row');
    top.append(dot(m), el('span', 'name', m.name), bars(m));
    if (admin) {
      const edit = el('colony-button' as 'button', '', 'Edit');
      edit.setAttribute('size', 'sm');
      edit.setAttribute('variant', 'ghost');
      edit.addEventListener('click', () => this.#edit(m));
      const remove = el('colony-button' as 'button', '', 'Remove');
      remove.setAttribute('size', 'sm');
      remove.setAttribute('variant', 'danger');
      remove.addEventListener('click', () => {
        if (this.#editing === m.id) this.#edit(null);
        void this.#run('remove', { id: m.id });
      });
      top.append(edit, remove);
    }
    const numbers = el('div', 'numbers');
    numbers.append(
      number('24 hours', percent(m.uptime.d1)),
      number('7 days', percent(m.uptime.d7)),
      number('30 days', percent(m.uptime.d30)),
      number('Response', ms(m.responseMs)),
    );
    card.append(
      top,
      el('span', 'url', describeUrl(m.url)),
      numbers,
      el('p', m.state === 'down' ? 'note error' : 'note', sinceText(m, this.context)),
    );
    return card;
  }

  #incident(i: Incident) {
    const f = this.context?.format;
    const row = el('div', 'row');
    const from = f ? f.dateTime(i.from) : i.from;
    const length = i.to
      ? f
        ? `for ${f.duration(Date.parse(i.to) - Date.parse(i.from))}`
        : ''
      : 'still down';
    row.append(
      el('span', 'name', i.name),
      el('span', 'muted', i.reason ?? ''),
      el('span', i.to ? 'num muted' : 'num down', `${from}, ${length}`),
    );
    return row;
  }
}

export function register() {
  customElements.define('colony-pulse-list', List);
  customElements.define('colony-pulse-monitor', Single);
  customElements.define('colony-pulse-page', Page);
}
