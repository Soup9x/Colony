import type { ElementContext, PageElementContext } from '@colony/sdk';
import type { Bars, ListData, MonitorData, MonitorView, PageData } from './backend.ts';
import {
  blocksOf,
  describeUrl,
  fieldsOf,
  PAUSES,
  percent,
  PERIODS,
  REPEAT_AS_SET,
  REPEATS,
  schemeOf,
  urlOf,
  type Block,
  type Fields,
  type Incident,
  type Kind,
  type Period,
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

const STYLE = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  .pad { height: 100%; box-sizing: border-box; padding: var(--colony-space-2) var(--colony-space-3);
    display: flex; flex-direction: column; gap: var(--colony-space-2); overflow: hidden; }
  .scroll { overflow-y: auto; }
  .empty { color: var(--colony-color-text-muted); padding: var(--colony-space-3); margin: 0; }
  .row { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: var(--colony-weight-medium); }
  .num { font-variant-numeric: tabular-nums; white-space: nowrap; }
  .muted { color: var(--colony-color-text-muted); }
  .badge { color: var(--colony-color-text-muted); border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius);
    padding: 0 var(--colony-space-1); font-size: var(--colony-text-xs); white-space: nowrap; }
  .choose { display: flex; flex-wrap: wrap; align-items: center; gap: var(--colony-space-2); }
  .down { color: var(--colony-color-down); }
  .note { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); margin: 0; }
  .note.error { color: var(--colony-color-down); }
  .note a { color: var(--colony-color-accent); }
  .numbers { display: flex; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-5); font-variant-numeric: tabular-nums; }
  .n { display: flex; flex-direction: column; }
  .n .l { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em; }
  .n .v { font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); white-space: nowrap; }
  .chart { display: block; }
  .bars { display: flex; height: 22px; }
  .bars button { all: unset; flex: 1; min-width: 0; box-sizing: border-box; padding: 0 1px; display: flex; align-items: flex-end; cursor: pointer; }
  .bars i { flex: 1; height: 100%; box-sizing: border-box; border-radius: 3px; background: var(--c);
    transition: opacity var(--colony-motion-fast) var(--colony-ease); }
  .bars.picking i { opacity: 0.45; }
  .bars button.on i { opacity: 1; }
  .bars button:focus-visible i, .bars button[aria-pressed='true'] i { outline: 2px solid var(--colony-color-focus); outline-offset: 1px; }
  .s-up { --c: var(--colony-color-up); }
  .s-degraded { --c: var(--colony-color-degraded); }
  .s-down { --c: var(--colony-color-down); }
  .s-none { --c: var(--colony-color-border); }
  .bars .s-none i { height: 30%; }
  .under { display: flex; gap: var(--colony-space-3); font-size: var(--colony-text-xs); line-height: 1.5; color: var(--colony-color-text-muted); }
  .under .detail { flex: 1; min-width: 0; margin: 0; text-align: center; overflow-wrap: anywhere; }
  .detail.picked { color: var(--colony-color-text); }
  .detail strong { font-weight: var(--colony-weight-medium); }
  .tools { display: flex; flex-wrap: wrap; align-items: center; gap: var(--colony-space-2) var(--colony-space-4); }
  .tools .legend { flex: 1 1 260px; }
  .legend { display: flex; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-3); color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
  .legend span { display: inline-flex; align-items: center; gap: var(--colony-space-1); white-space: nowrap; }
  .legend i { width: 10px; height: 10px; border-radius: 3px; background: var(--c); }
  .seg { display: inline-flex; border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); overflow: hidden; }
  .seg button { all: unset; box-sizing: border-box; min-height: 30px; padding: 0 var(--colony-space-3); display: inline-flex; align-items: center;
    font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); cursor: pointer; white-space: nowrap; }
  .seg button:hover { color: var(--colony-color-text); }
  .seg button[aria-pressed='true'] { background: var(--colony-color-surface-raised); color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }
  .seg button:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: -2px; }
  h2 { margin: 0; font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); }
  h3 { margin: var(--colony-space-4) 0 var(--colony-space-1); font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium);
    color: var(--colony-color-text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
  .page { display: flex; flex-direction: column; gap: var(--colony-space-2); padding: var(--colony-space-4); max-width: 960px; }
  .list { display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .card { border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); background: var(--colony-color-surface);
    padding: var(--colony-space-3); display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .monitor { padding: var(--colony-space-2) var(--colony-space-3); gap: var(--colony-space-1); }
  .monitor .row { flex-wrap: wrap; gap: 0 var(--colony-space-3); }
  .monitor .who { flex: 1 1 180px; min-width: 0; display: flex; align-items: center; gap: var(--colony-space-2); }
  .monitor .name { flex: 0 1 auto; }
  .monitor .buttons { display: flex; align-items: center; }
  .url { flex: 0 1000 auto; min-width: 0; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  form.card { display: flex; flex-direction: row; flex-wrap: wrap; gap: var(--colony-space-2); align-items: end; }
  label { display: flex; flex-direction: column; gap: var(--colony-space-1); font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); flex: 1 1 160px; }
  label[hidden] { display: none; }
  .hint { flex-basis: 100%; }
  label.narrow { flex: 0 1 150px; }
  input, select { font: inherit; font-size: var(--colony-text-sm); color: var(--colony-color-text); background: var(--colony-color-bg);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); padding: var(--colony-space-2) var(--colony-space-3); min-width: 0; }
  @media (max-width: 640px) {
    .under { flex-wrap: wrap; justify-content: space-between; gap: 0 var(--colony-space-3); }
    .under .detail { order: 1; flex-basis: 100%; text-align: left; }
  }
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

const STATES: [Block['state'], string][] = [
  ['up', 'Every check passed'],
  ['degraded', 'Some checks failed'],
  ['down', 'Was down'],
  ['none', 'No checks'],
];

/** When a block was, in the person's own time format. */
function when(b: Block, period: Period, f: ElementContext['format'] | undefined) {
  const until = Math.min(b.to, Date.now());
  if (!f) return new Date(b.from).toISOString();
  if (period === '30d') return `${f.dateTime(b.from)} to ${f.dateTime(until)}`;
  return `${f.dateTime(b.from)} to ${f.time(until)}`;
}

/** What happened in a block, as a sentence or two. */
function whatHappened(b: Block, f: ElementContext['format'] | undefined) {
  const checks =
    b.up === null
      ? ''
      : b.up >= 1
        ? 'Every check passed'
        : b.up === 0
          ? 'No check passed'
          : `${percent(b.up)} of checks passed`;
  const speed = b.ms === null ? '' : `, ${ms(b.ms)} on average`;
  if (b.outages.length) {
    // Oldest first, as in the bar.
    const told = [...b.outages].reverse().map((o) => {
      const sameDay = f && f.date(o.from) === f.date(b.from);
      const since = f ? (sameDay ? f.time(o.from) : f.dateTime(o.from)) : o.from;
      const long = o.to
        ? f
          ? ` for ${f.duration(Date.parse(o.to) - Date.parse(o.from))}`
          : ''
        : ', still down';
      return `from ${since}${long}${o.reason ? ` (${o.reason})` : ''}`;
    });
    const more = told.length - 3;
    const list = told.slice(0, 3).join('; ') + (more > 0 ? `; and ${more} more` : '');
    return `Down ${list}. ${checks ? `${checks}${speed}.` : ''}`.trim();
  }
  if (b.up === null) return 'No checks.';
  if (b.up < 1) return `${checks}${speed}. Too few failed in a row to count as down.`;
  return `${checks}${speed}.`;
}

/** What the bar comes to, for the line under it; nothing when every check passed. */
function summary(blocks: Block[], period: Period) {
  const last = `in the last ${PERIODS[period].label}`;
  const outages = new Set(blocks.flatMap((b) => b.outages)).size;
  if (outages) return `Down ${outages === 1 ? 'once' : `${outages} times`} ${last}`;
  return blocks.some((b) => b.state === 'degraded') ? `Some checks failed ${last}` : '';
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

/** Whether a monitor's alerts are paused, and until when. */
function pauseText(m: MonitorView, ctx: ElementContext | null) {
  if (!m.pause) return '';
  if (!m.pause.until) return 'Alerts paused until someone resumes them';
  return `Alerts paused until ${ctx?.format ? ctx.format.dateTime(m.pause.until) : m.pause.until}`;
}

/** The state, and that nobody hears about it. */
const stateText = (m: MonitorView, ctx: ElementContext | null) =>
  [sinceText(m, ctx), pauseText(m, ctx)].filter(Boolean).join(' · ');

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
    style.textContent = STYLE;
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
      row.title = stateText(m, this.context);
      row.append(
        dot(m),
        el('span', 'name', m.name),
        ...(m.pause ? [el('span', 'badge', 'Paused')] : []),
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
    pad.append(el('p', m.state === 'down' ? 'note error' : 'note', stateText(m, this.context)));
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
  https: {
    option: 'HTTPS',
    label: 'Web address',
    placeholder: 'https://photos.example.com',
    hint: 'Up when it answers over HTTPS. Anything below HTTP 500 counts, so a login page is fine. A self-signed certificate is fine too.',
  },
  http: {
    option: 'HTTP',
    label: 'Web address',
    placeholder: 'http://nas.lan:5000',
    hint: 'Up when it answers over plain HTTP. Anything below HTTP 500 counts, so a login page is fine.',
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
/** In place of a monitor's id (which is never empty): every monitor. */
const ALL = '';
const RECORDS = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT'];

/**
 * The page. Its form is built once and kept: the list below it is redrawn whenever new data
 * arrives, and that mustn't wipe what someone is typing.
 */
class Page extends Base<PageData, PageElementContext> {
  #built = false;
  #list = el('div', 'list');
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
  #repeat = el('select');
  #submit = el('colony-button' as 'button', '', 'Add');
  #cancel = el('colony-button' as 'button', '', 'Cancel');
  #message = el('p', 'note');
  #dns = el('p', 'note');
  #editing: string | null = null;
  #period: Period = '24h';
  /** The block someone clicked, and the one under the pointer or the keyboard. */
  #picked: { id: string; from: number } | null = null;
  #over: { id: string; from: number } | null = null;
  /** Checks someone asked for: by monitor id, or ALL. */
  #checking = new Set<string>();
  /** Whose "pause for how long?" is open: a monitor's id, or ALL. */
  #pausing: string | null = null;
  #checked = new Map<string, { text: string; error: boolean }>();

  protected override render() {
    if (!this.#built) this.#build();
    const admin = !!this.context?.runAction && !this.context.readOnly;
    if (this.#form) this.#form.hidden = !admin;
    this.#showDns(admin);
    this.#showRepeat();
    // The list is drawn anew: whoever was on it with the keyboard stays where they were.
    const focused = (this.root.activeElement as HTMLElement | null)?.dataset.key;
    this.#list.replaceChildren(...this.#content(admin));
    if (!focused) return;
    const again = this.#list.querySelector<HTMLElement>(`[data-key="${CSS.escape(focused)}"]`);
    (again?.shadowRoot?.querySelector('button') ?? again)?.focus({ preventScroll: true });
  }

  #build() {
    this.#built = true;
    const style = el('style');
    style.textContent = STYLE;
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
    this.#kind.addEventListener('change', () => {
      // The address follows the choice between HTTPS and HTTP, and the other way around.
      const kind = this.#kindNow;
      if ((kind === 'https' || kind === 'http') && schemeOf(this.#address.value))
        this.#address.value = this.#address.value.trim().replace(/^https?/i, kind);
      this.#showKind();
    });
    this.#address.addEventListener('input', () => {
      const scheme = schemeOf(this.#address.value);
      if (!scheme || scheme === this.#kindNow) return;
      this.#kind.value = scheme;
      this.#showKind();
    });
    for (const [sec, label] of INTERVALS) {
      const o = el('option', '', label);
      o.value = String(sec);
      this.#interval.append(o);
    }
    this.#interval.value = '60';
    for (const [min, label] of [[REPEAT_AS_SET, ''] as [number, string], ...REPEATS]) {
      const o = el('option', '', label);
      o.value = String(min);
      this.#repeat.append(o);
    }
    this.#repeat.value = String(REPEAT_AS_SET);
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
      field('Notify while down', this.#repeat),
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

  /** The first choice of "Notify while down" says what the settings come to. */
  #showRepeat() {
    const d = this.data;
    const set = REPEATS.find(([min]) => min === d?.repeatMin)?.[1].toLowerCase();
    const o = this.#repeat.options[0]!;
    o.textContent =
      d?.notify === false ? 'As in the settings (off)' : `As in the settings (${set ?? 'once'})`;
    // With notifications off there's nothing to repeat.
    this.#repeat.disabled = d?.notify === false;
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
    this.#address.inputMode = kind === 'https' || kind === 'http' ? 'url' : 'text';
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
    this.#repeat.value = String(m?.repeatMin ?? REPEAT_AS_SET);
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
      repeatMin: Number(this.#repeat.value),
    };
    if (!params.name || !this.#address.value.trim()) return;
    this.#submit.setAttribute('loading', '');
    const ok = this.#editing
      ? await this.#run('update', { id: this.#editing, ...params })
      : await this.#run('add', params);
    this.#submit.removeAttribute('loading');
    if (ok) this.#edit(null);
  }

  /** Check one monitor now, or all of them; the answer shows where the button is. */
  async #check(id: string) {
    const run = this.context?.runAction;
    if (!run || this.#checking.has(id)) return;
    this.#checking.add(id);
    this.#checked.delete(id);
    this.queue();
    try {
      const r = await run('pulse.check', null, id === ALL ? {} : { monitor: id });
      if (r.status !== 'cancelled')
        this.#checked.set(id, { text: r.message ?? 'Checked.', error: false });
      this.context?.refresh?.();
    } catch (err) {
      this.#checked.set(id, { text: (err as Error).message, error: true });
    }
    this.#checking.delete(id);
    this.queue();
  }

  #checkButton(id: string, text: string) {
    const b = el('colony-button' as 'button', '', text);
    b.dataset.key = `check:${id}`;
    b.setAttribute('size', 'sm');
    if (id !== ALL) b.setAttribute('variant', 'ghost');
    if (this.#checking.has(id)) b.setAttribute('loading', '');
    b.addEventListener('click', () => void this.#check(id));
    return b;
  }

  /** "Pause alerts", which asks for how long, or "Resume alerts". */
  #pauseButton(id: string, paused: boolean) {
    const verb = paused ? 'Resume' : 'Pause';
    const b = el('colony-button' as 'button', '', id === ALL ? `${verb} all alerts` : verb);
    if (id !== ALL) {
      b.setAttribute('label', `${verb} alerts`);
      b.title = `${verb} alerts`;
    }
    b.dataset.key = `pause:${id}`;
    b.setAttribute('size', 'sm');
    b.setAttribute('variant', 'ghost');
    b.addEventListener('click', () => {
      if (paused) return void this.#setPause('resume', id);
      this.#pausing = this.#pausing === id ? null : id;
      this.queue();
    });
    return b;
  }

  async #setPause(action: 'pause' | 'resume', id: string, minutes?: number) {
    this.#pausing = null;
    this.queue();
    const run = this.context?.runAction;
    if (!run) return;
    try {
      const r = await run(`pulse.${action}`, null, {
        ...(id === ALL ? {} : { monitor: id }),
        ...(minutes === undefined ? {} : { minutes }),
      });
      // The badge and the line on each card say it; a message here would soon be out of date.
      if (r.status !== 'cancelled') this.#checked.delete(id);
      this.context?.refresh?.();
    } catch (err) {
      this.#checked.set(id, { text: (err as Error).message, error: true });
    }
    this.queue();
  }

  /** For how long, under the button that was pressed. */
  #pauseChoices(id: string): Node[] {
    if (this.#pausing !== id) return [];
    const box = el('div', 'choose');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Pause alerts for how long');
    box.append(el('span', 'note', 'Checks go on. Pause alerts for:'));
    for (const [minutes, label] of PAUSES) {
      const b = el('colony-button' as 'button', '', label);
      b.dataset.key = `pause:${id}:${minutes}`;
      b.setAttribute('size', 'sm');
      b.addEventListener('click', () => void this.#setPause('pause', id, minutes));
      box.append(b);
    }
    return [box];
  }

  /** What the last asked-for check said. */
  #checkedNote(id: string): Node[] {
    const c = this.#checked.get(id);
    if (!c) return [];
    const p = el('p', c.error ? 'note error' : 'note', c.text);
    p.setAttribute('role', 'status');
    return [p];
  }

  /** Above the monitors: the bars' period, what the colors mean, and checking them all. */
  #tools(admin: boolean): Node[] {
    const tools = el('div', 'tools');
    const seg = el('div', 'seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Period of the bars');
    for (const [p, { label }] of Object.entries(PERIODS) as [Period, { label: string }][]) {
      const b = el('button', '', label);
      b.type = 'button';
      b.dataset.key = `period:${p}`;
      b.setAttribute('aria-pressed', String(p === this.#period));
      b.addEventListener('click', () => {
        this.#period = p;
        this.#picked = this.#over = null;
        this.queue();
      });
      seg.append(b);
    }
    const legend = el('div', 'legend');
    for (const [state, text] of STATES) {
      const item = el('span', `s-${state}`);
      item.append(el('i'), text);
      legend.append(item);
    }
    tools.append(seg, legend);
    if (admin) {
      const allPaused = this.data!.monitors.every((m) => m.pause);
      tools.append(this.#checkButton(ALL, 'Check all now'), this.#pauseButton(ALL, allPaused));
    }
    return [tools, ...this.#pauseChoices(ALL), ...this.#checkedNote(ALL)];
  }

  /** The period as blocks to point at, tap or walk through with the arrow keys. */
  #bars(m: MonitorView, all: Bars): Node[] {
    // Under the bar: how the monitor is doing, or what happened in the block picked.
    const period = this.#period;
    const f = this.context?.format;
    const outages = this.data!.incidents.filter((i) => i.monitorId === m.id);
    const blocks = blocksOf(period, all[period], outages);
    const standing = [
      sinceText(m, this.context),
      summary(blocks, period),
      pauseText(m, this.context),
      m.checkedAt && f ? `Checked ${f.relative(m.checkedAt)}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const box = el('div', 'bars');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', `${m.name}, the last ${PERIODS[period].label}`);
    const detail = el('p', 'detail');
    const buttons = blocks.map((b, i) => {
      const button = el('button', `s-${b.state}`);
      button.type = 'button';
      button.dataset.key = `block:${m.id}:${b.from}`;
      button.setAttribute('aria-label', `${when(b, period, f)}: ${whatHappened(b, f)}`);
      button.append(el('i'));
      const over = () => {
        this.#over = { id: m.id, from: b.from };
        show();
      };
      const out = () => {
        this.#over = null;
        show();
      };
      button.addEventListener('pointerenter', over);
      button.addEventListener('focus', over);
      button.addEventListener('pointerleave', out);
      button.addEventListener('blur', out);
      button.addEventListener('click', () => {
        const same = this.#picked?.id === m.id && this.#picked.from === b.from;
        this.#picked = same ? null : { id: m.id, from: b.from };
        this.#over = null;
        this.queue();
      });
      button.addEventListener('keydown', (e) => {
        const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: blocks.length - 1 }[e.key];
        if (to === undefined || !buttons[to]) return;
        e.preventDefault();
        buttons[to].focus();
      });
      return button;
    });
    const show = () => {
      const at = (p: { id: string; from: number } | null) =>
        p?.id === m.id ? blocks.findIndex((b) => b.from === p.from) : -1;
      const picked = at(this.#picked);
      const shown = at(this.#over) >= 0 ? at(this.#over) : picked;
      box.classList.toggle('picking', shown >= 0);
      buttons.forEach((b, i) => {
        b.classList.toggle('on', i === shown);
        b.setAttribute('aria-pressed', String(i === picked));
        // One stop for the Tab key per bar; the arrows do the rest.
        b.tabIndex = i === (shown >= 0 ? shown : blocks.length - 1) ? 0 : -1;
      });
      const b = blocks[shown];
      detail.className = b ? 'detail picked' : m.state === 'down' ? 'detail down' : 'detail';
      if (b)
        detail.replaceChildren(el('strong', '', when(b, period, f)), `: ${whatHappened(b, f)}`);
      else detail.textContent = standing;
    };
    show();
    box.append(...buttons);
    const under = el('div', 'under');
    under.append(
      el('span', 'num', `${PERIODS[period].label} ago`),
      detail,
      el('span', 'num', 'Now'),
    );
    return [box, under];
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
    if (d.monitors.length) out.push(...this.#tools(admin));
    for (const m of d.monitors) out.push(this.#card(m, admin));
    if (d.incidents.length) {
      out.push(el('h3', '', 'Incidents'));
      for (const i of d.incidents.slice(0, 30)) out.push(this.#incident(i));
    }
    return out;
  }

  #card(m: MonitorView, admin: boolean) {
    const card = el('div', 'card monitor');
    const top = el('div', 'row');
    const who = el('div', 'who');
    const url = el('span', 'url', describeUrl(m.url));
    url.title = url.textContent;
    who.append(dot(m), el('span', 'name', m.name), url);
    if (m.pause) who.append(el('span', 'badge', 'Alerts paused'));
    const { label } = PERIODS[this.#period];
    const up = { '24h': m.uptime.d1, '7d': m.uptime.d7, '30d': m.uptime.d30 }[this.#period];
    const share = el('span', 'num', percent(up));
    share.title = `Uptime over the last ${label}`;
    const speed = el('span', 'num muted', ms(m.responseMs));
    speed.title = 'Response time of the last check';
    top.append(who, share, speed);
    if (admin) {
      const edit = el('colony-button' as 'button', '', 'Edit');
      edit.setAttribute('size', 'sm');
      edit.setAttribute('variant', 'ghost');
      edit.addEventListener('click', () => this.#edit(m));
      const remove = el('colony-button' as 'button', '', 'Remove');
      remove.setAttribute('size', 'sm');
      remove.setAttribute('variant', 'ghost');
      remove.addEventListener('click', () => {
        if (this.#editing === m.id) this.#edit(null);
        void this.#run('remove', { id: m.id });
      });
      const buttons = el('div', 'buttons');
      buttons.append(
        this.#checkButton(m.id, 'Check now'),
        this.#pauseButton(m.id, !!m.pause),
        edit,
        remove,
      );
      top.append(buttons);
    }
    const bars = this.data!.bars[m.id];
    card.append(
      top,
      ...this.#pauseChoices(m.id),
      ...this.#checkedNote(m.id),
      ...(bars ? this.#bars(m, bars) : []),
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
