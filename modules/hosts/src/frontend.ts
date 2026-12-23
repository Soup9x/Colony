import type { DeviceSectionContext, ElementContext, Format } from '@colony/sdk';
import { CRIT, WARN, type HostView } from './hosts.ts';

/**
 * Host stats in the browser: the Hosts widget (a row of bars per host, like
 * Beszel), a one-host card, and a device section with history charts. Built from
 * design-system elements (<colony-meter>, <colony-chart>) and tokens; text goes in through
 * textContent.
 */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function make(tag: string, attrs: Record<string, string> = {}, text?: string) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

const CSS = `
  :host { display: block; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  .muted { color: var(--colony-color-text-muted); }
  .faint { color: var(--colony-color-text-faint); font-size: var(--colony-text-xs); }
  .empty { color: var(--colony-color-text-muted); padding: var(--colony-space-3) 0; }
  .note { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); margin: var(--colony-space-1) 0; }
  .note.error { color: var(--colony-color-down); }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th { text-align: start; font-weight: var(--colony-weight-medium); color: var(--colony-color-text-muted);
    font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em; white-space: nowrap; }
  th, td { padding: var(--colony-space-2) var(--colony-space-3); border-bottom: 1px solid var(--colony-color-border); vertical-align: middle; }
  tbody tr:last-child td { border-bottom: none; }
  tbody tr:hover { background: var(--colony-color-surface-raised); }
  td.bar { min-width: 9ch; width: 16%; }
  td.num { white-space: nowrap; color: var(--colony-color-text-muted); }
  .hostname { display: flex; align-items: center; gap: var(--colony-space-2); white-space: nowrap; }
  .hostname a { color: inherit; text-decoration: none; font-weight: var(--colony-weight-medium); }
  .hostname a:hover { text-decoration: underline; }
  .mini { display: flex; align-items: center; gap: var(--colony-space-2); }
  .mini .track { flex: 1; height: 6px; min-width: 3ch; border-radius: var(--colony-radius-pill);
    background: var(--colony-color-surface-raised); overflow: hidden; }
  .mini .fill { height: 100%; border-radius: inherit; background: var(--c, var(--colony-color-meter, var(--colony-color-accent)));
    transition: width var(--colony-motion-slow) var(--colony-ease); }
  .mini .v { width: 5ch; text-align: end; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
  .scroll { overflow-x: auto; }
  .meters { display: grid; gap: var(--colony-space-3); }
  .facts { display: flex; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-4); color: var(--colony-color-text-muted);
    font-size: var(--colony-text-xs); font-variant-numeric: tabular-nums; }
  @media (max-width: 720px) { .wide { display: none; } }
`;

/** A slim bar with its value, for table cells (the full <colony-meter> has a label row). */
function miniBar(value: number | null, kind: keyof typeof WARN, stale: boolean) {
  const wrap = el('div', 'mini');
  if (value === null) {
    wrap.append(el('span', 'faint', '—'));
    return wrap;
  }
  const track = el('div', 'track');
  const fill = el('div', 'fill');
  fill.style.width = `${Math.max(0, Math.min(100, value))}%`;
  const c =
    value >= CRIT[kind]
      ? 'var(--colony-color-down)'
      : value >= WARN[kind]
        ? 'var(--colony-color-degraded)'
        : 'var(--colony-color-meter, var(--colony-color-accent))';
  fill.style.setProperty('--c', c);
  if (stale) fill.style.opacity = '0.45';
  track.append(fill);
  wrap.setAttribute('role', 'meter');
  wrap.setAttribute('aria-valuenow', String(value));
  wrap.setAttribute('aria-valuemin', '0');
  wrap.setAttribute('aria-valuemax', '100');
  wrap.append(track, el('span', 'v', `${value.toFixed(value < 10 ? 1 : 0)}%`));
  return wrap;
}

const rate = (f: Format | undefined, bps: number | null) =>
  bps === null || !f ? '—' : `${f.bytes(bps)}/s`;

function net(h: HostView, f: Format | undefined) {
  return h.netRx === null ? '—' : `↓ ${rate(f, h.netRx)}  ↑ ${rate(f, h.netTx)}`;
}

const load = (h: HostView) => (h.load ? h.load.map((x) => x.toFixed(2)).join(' ') : '—');
const uptime = (h: HostView, f: Format | undefined) =>
  h.uptimeSec === null || !f ? '—' : f.duration(h.uptimeSec * 1000);

function statusDot(h: HostView) {
  const state = !h.online ? 'down' : h.stale ? 'degraded' : 'up';
  const label = !h.online ? 'offline' : h.stale ? 'no recent data' : 'online';
  return make('colony-status', { state, label, variant: 'dot' });
}

/** A host clock this far off gets a note (readings still count: Colony uses its own time). */
const CLOCK_SKEW_NOTE_SEC = 60;

/** Notes under a host: offline, stale, errors, waiting. */
function notes(h: HostView, f: Format | undefined): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (h.error) out.push(el('p', 'note error', `The agent couldn't read this: ${h.error}`));
  if (!h.online)
    out.push(
      el(
        'p',
        'note',
        `The agent is offline${h.at && f ? `; last report ${f.relative(h.at)}` : ''}.`,
      ),
    );
  else if (!h.at) out.push(el('p', 'note', 'Waiting for the first report from this host…'));
  else if (h.stale && f) out.push(el('p', 'note', `Last report ${f.relative(h.at)}.`));
  const skew = h.clockSkewSec;
  if (skew !== null && Math.abs(skew) >= CLOCK_SKEW_NOTE_SEC && f)
    out.push(
      el(
        'p',
        'note',
        `This host's clock is ${f.duration(Math.abs(skew) * 1000)} ${skew < 0 ? 'behind' : 'ahead of'} Colony's. Check its time sync.`,
      ),
    );
  return out;
}

/** Every host, one row of bars each (the Hosts widget). */
function hostTable(list: HostView[], ctx: ElementContext | null) {
  const f = ctx?.format;
  const table = el('table');
  const head = el('tr');
  for (const [label, cls] of [
    ['Host', ''],
    ['CPU', ''],
    ['Memory', ''],
    ['Disk', ''],
    ['Network', 'wide'],
    ['Load', 'wide'],
    ['Uptime', 'wide'],
  ] as const) {
    const th = el('th', cls, label);
    th.scope = 'col';
    head.append(th);
  }
  const thead = el('thead');
  thead.append(head);
  const body = el('tbody');
  for (const h of list) {
    const tr = el('tr');
    const name = el('td');
    const line = el('div', 'hostname');
    const link = el('a', '', h.name);
    if (h.deviceId !== null) link.href = `/devices/${h.deviceId}`;
    line.append(statusDot(h), link);
    name.append(line);
    if (h.os) name.append(el('div', 'faint', h.os + (h.cpus ? ` · ${h.cpus} CPUs` : '')));
    const cell = (node: Node, cls: string) => {
      const td = el('td', cls);
      td.append(node);
      return td;
    };
    const stale = h.stale || !h.online;
    tr.append(
      name,
      cell(miniBar(h.cpu, 'cpu', stale), 'bar'),
      cell(miniBar(h.mem, 'mem', stale), 'bar'),
      cell(miniBar(h.disk, 'disk', stale), 'bar'),
      el('td', 'num wide', net(h, f)),
      el('td', 'num wide', load(h)),
      el('td', 'num wide', uptime(h, f)),
    );
    body.append(tr);
  }
  table.append(thead, body);
  const wrap = el('div', 'scroll');
  wrap.append(table);
  return wrap;
}

/** Full meters for one host: CPU, memory, swap or page file, each disk; then network, load, uptime. */
function hostMeters(h: HostView, f: Format | undefined) {
  const box = el('div', 'meters');
  const meter = (
    label: string,
    value: number | null,
    kind: keyof typeof WARN,
    hint = '',
    title = '',
  ) => {
    if (value === null) return;
    const m = make('colony-meter', {
      label: hint ? `${label} · ${hint}` : label,
      value: value.toFixed(1),
      max: '100',
      unit: '%',
      warn: String(WARN[kind]),
      crit: String(CRIT[kind]),
    });
    if (title) m.title = title;
    if (h.stale || !h.online) m.setAttribute('stale', '');
    box.append(m);
  };
  meter('CPU', h.cpu, 'cpu', h.cpus ? `${h.cpus} CPUs` : '');
  meter(
    'Memory',
    h.mem,
    'mem',
    h.memUsed !== null && h.memTotal !== null && f
      ? `${f.bytes(h.memUsed)} of ${f.bytes(h.memTotal)}`
      : '',
  );
  if (h.swap !== null) meter('Swap', h.swap, 'mem');
  if (h.pageFile)
    meter(
      'Page file',
      h.pageFile.percent,
      'mem',
      f ? `${f.bytes(h.pageFile.used)} of ${f.bytes(h.pageFile.total)}` : '',
      'Disk space Windows uses as extra memory',
    );
  for (const d of h.disks)
    meter(
      `Disk ${d.mount}`,
      d.percent,
      'disk',
      f ? `${f.bytes(d.used)} of ${f.bytes(d.total)}` : '',
    );
  const facts = el('div', 'facts');
  facts.append(el('span', '', `Network ${net(h, f)}`));
  if (h.load) facts.append(el('span', '', `Load ${load(h)}`));
  if (h.uptimeSec !== null) facts.append(el('span', '', `Up ${uptime(h, f)}`));
  box.append(facts);
  return box;
}

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D> extends HTMLElement {
  #data: D | null = null;
  #options: Record<string, unknown> = {};
  #context: ElementContext | null = null;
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
  get context(): ElementContext | null {
    return this.#context;
  }
  set context(v: ElementContext | null) {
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
      const style = el('style');
      style.textContent = CSS + this.css();
      // A refresh must not take the keyboard focus from a control (marked with data-key).
      const focused = (this.root.activeElement as HTMLElement | null)?.dataset.key;
      this.root.replaceChildren(style, ...this.view());
      if (focused) this.root.querySelector<HTMLElement>(`[data-key="${focused}"]`)?.focus();
    });
  }
  protected css() {
    return '';
  }
  protected abstract view(): Node[];
}

const NO_HOSTS =
  'No hosts yet. Hosts appear once an agent with the system collector (agent 1.1 or later) connects.';

class Overview extends Base<{ hosts: HostView[] }> {
  protected override css() {
    return `:host { height: 100%; } .pad { height: 100%; overflow: auto; padding: 0 var(--colony-space-1); box-sizing: border-box; }`;
  }
  protected view() {
    const d = this.data;
    if (!d) return [el('p', 'empty', 'Loading…')];
    if (!d.hosts.length) return [el('p', 'empty', NO_HOSTS)];
    const pad = el('div', 'pad');
    pad.append(hostTable(d.hosts, this.context));
    return [pad];
  }
}

class HostCard extends Base<{ host: HostView | null }> {
  protected override css() {
    return `:host { height: 100%; } .pad { height: 100%; overflow: auto; padding: var(--colony-space-2) var(--colony-space-3); box-sizing: border-box; }
      .head { display: flex; align-items: center; gap: var(--colony-space-2); margin-bottom: var(--colony-space-2); font-weight: var(--colony-weight-medium); }`;
  }
  protected view() {
    const d = this.data;
    if (!d) return [el('p', 'empty', 'Loading…')];
    const pad = el('div', 'pad');
    const h = d.host;
    if (!h) {
      pad.append(el('p', 'empty', this.options.host ? 'That host is gone.' : NO_HOSTS));
      return [pad];
    }
    const head = el('div', 'head');
    head.append(statusDot(h), el('span', '', h.name));
    pad.append(head, ...notes(h, this.context?.format), hostMeters(h, this.context?.format));
    return [pad];
  }
}

interface History {
  range: string;
  x: number[];
  cpu: (number | null)[];
  mem: (number | null)[];
  /** The fullest disk. */
  disk: (number | null)[];
  rx: (number | null)[];
  tx: (number | null)[];
  /** Each disk, on hosts with several (the fullest four). */
  disks: { mount: string; values: (number | null)[] }[];
}
interface DeviceData {
  host: HostView | null;
  history: History | null;
}

const RANGES = [
  ['1h', 'Last hour'],
  ['24h', 'Last 24 hours'],
  ['7d', 'Last 7 days'],
] as const;

/** What <colony-chart> takes as `data` (web/src/design-system/components/chart.ts). */
interface ChartData {
  x: number[];
  series: { label: string; values: (number | null)[]; fill?: boolean }[];
  max?: number;
  zero?: boolean;
  binary?: boolean;
  format?: (v: number) => string;
}

/** A chart with what it shows: a title, the reading now, a sentence, the graph. */
function chartBlock(title: string, now: string, about: string, data: ChartData) {
  const box = el('section', 'chart');
  const head = el('div', 'chart-head');
  head.append(el('h4', '', title), el('span', 'now', now));
  const chart = document.createElement('colony-chart') as HTMLElement & { data: unknown };
  chart.setAttribute('height', '240');
  chart.setAttribute('role', 'img');
  chart.setAttribute('aria-label', `${title}: ${now}. ${about}`);
  chart.data = data;
  box.append(head, el('p', 'note', about), chart);
  return box;
}

const asPercent = (v: number) => `${Number(v.toFixed(1))}%`;

/** The four charts. CPU, memory and disk run up to all the host has; network has no total. */
function charts(h: HostView, hist: History, f: Format) {
  const { x } = hist;
  const out: HTMLElement[] = [];
  out.push(
    chartBlock(
      'CPU',
      h.cpu === null ? '—' : asPercent(h.cpu),
      `How busy the processor is. The top, 100%, is ${h.cpus && h.cpus > 1 ? `all ${h.cpus} CPUs` : 'the CPU'} fully busy.`,
      { x, series: [{ label: 'CPU', values: hist.cpu, fill: true }], max: 100, format: asPercent },
    ),
  );

  // Kept as a percentage; drawn in bytes when the total is known.
  const sized = (label: string, values: (number | null)[], total: number): ChartData => ({
    x,
    series: [
      { label, values: values.map((v) => (v === null ? null : (v / 100) * total)), fill: true },
    ],
    max: total,
    format: (v) => f.bytes(v),
  });
  const total = h.memTotal;
  if (h.mem !== null && total)
    out.push(
      chartBlock(
        'Memory',
        `${f.bytes(h.memUsed ?? 0)} of ${f.bytes(total)}`,
        `Memory (RAM) in use. The top is all this host has, ${f.bytes(total)}.`,
        sized('Memory', hist.mem, total),
      ),
    );

  const only = h.disks.length === 1 ? h.disks[0]! : null;
  if (only)
    out.push(
      chartBlock(
        'Disk space',
        `${f.bytes(only.used)} of ${f.bytes(only.total)}`,
        `Space used on ${only.mount}. The top is a full disk, ${f.bytes(only.total)}.`,
        sized(only.mount, hist.disk, only.total),
      ),
    );
  else if (h.disks.length)
    out.push(
      chartBlock(
        'Disk space',
        `fullest ${asPercent(h.disk ?? 0)}`,
        `How full each disk is. The top, 100%, is a full disk.${h.disks.length > hist.disks.length ? ` Showing the ${hist.disks.length} fullest of ${h.disks.length}.` : ''}`,
        {
          x,
          series: hist.disks.map((d) => ({ label: d.mount, values: d.values })),
          max: 100,
          format: asPercent,
        },
      ),
    );

  if (h.netRx !== null)
    out.push(
      chartBlock(
        'Network',
        net(h, f),
        'Data received and sent each second. There is no fixed total, so the top follows the busiest moment.',
        {
          x,
          series: [
            { label: 'Received', values: hist.rx },
            { label: 'Sent', values: hist.tx },
          ],
          zero: true,
          binary: f.prefs?.dataUnit !== 'si',
          format: (v) => `${f.bytes(v)}/s`,
        },
      ),
    );
  return out;
}

/** On a device page: the host's meters, then its history over an hour, a day or a week. */
class Device extends Base<DeviceData> {
  #range: string = '24h';
  /** History for a range other than the one `data` comes with. */
  #loaded: History | null = null;
  #error = '';
  #asked = 0;

  override get data() {
    return super.data;
  }
  override set data(v: DeviceData | null) {
    super.data = v;
    if (this.#range !== '24h') void this.#load();
  }

  async #load() {
    const range = this.#range;
    const mine = ++this.#asked;
    try {
      const d = await (this.context as DeviceSectionContext | null)?.load<DeviceData>({ range });
      if (mine !== this.#asked) return; // another range was picked meanwhile
      this.#loaded = d?.history ?? null;
      this.#error = '';
    } catch (e) {
      if (mine !== this.#asked) return;
      this.#error = (e as Error).message;
    }
    this.queue();
  }

  #pick(range: string) {
    if (range === this.#range) return;
    this.#range = range;
    this.#loaded = null;
    this.#error = '';
    this.#asked++;
    this.queue();
    if (range !== '24h') void this.#load();
  }

  protected override css() {
    return `.meters { grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: var(--colony-space-3) var(--colony-space-5); }
      .meters .facts { grid-column: 1 / -1; }
      h4 { margin: 0; font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
      .past { display: flex; align-items: center; justify-content: flex-end; margin: var(--colony-space-5) 0 var(--colony-space-3); }
      .ranges { display: inline-flex; border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); overflow: hidden; }
      .ranges button { all: unset; cursor: pointer; padding: var(--colony-space-1) var(--colony-space-3); font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
      .ranges button + button { border-inline-start: 1px solid var(--colony-color-border); }
      .ranges button[aria-pressed='true'] { background: var(--colony-color-surface-raised); color: var(--colony-color-text); }
      .ranges button:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: -2px; }
      .charts { display: grid; gap: var(--colony-space-5); grid-template-columns: repeat(auto-fit, minmax(min(100%, 34rem), 1fr)); }
      .chart { min-width: 0; }
      .chart .note { margin: var(--colony-space-1) 0 var(--colony-space-2); }
      .chart-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--colony-space-3); }
      .chart-head .now { font-variant-numeric: tabular-nums; }`;
  }

  protected view() {
    const d = this.data;
    if (!d) return [el('p', 'empty', 'Loading…')];
    const h = d.host;
    if (!h) return [el('p', 'empty', 'No agent with the system collector on this device yet.')];
    const f = this.context?.format;

    const past = el('div', 'past');
    const ranges = el('div', 'ranges');
    ranges.setAttribute('role', 'group');
    ranges.setAttribute('aria-label', 'Time shown');
    for (const [id, label] of RANGES) {
      const b = el('button', '', label);
      b.type = 'button';
      b.dataset.key = `range-${id}`;
      b.setAttribute('aria-pressed', String(id === this.#range));
      b.addEventListener('click', () => this.#pick(id));
      ranges.append(b);
    }
    past.append(ranges);

    const out: Node[] = [...notes(h, f), hostMeters(h, f), past];
    const hist = this.#range === '24h' ? d.history : this.#loaded;
    if (this.#error) out.push(el('p', 'note error', `Couldn't load the history: ${this.#error}`));
    if (!hist) {
      if (!this.#error) out.push(el('p', 'empty', 'Loading…'));
    } else if (hist.x.length < 2 || !f) {
      out.push(el('p', 'empty', 'History builds up as the host reports (a point a minute).'));
    } else {
      const grid = el('div', 'charts');
      grid.append(...charts(h, hist, f));
      out.push(grid);
    }
    return out;
  }
}

export function register() {
  customElements.define('colony-hosts-overview', Overview);
  customElements.define('colony-hosts-host', HostCard);
  customElements.define('colony-hosts-device', Device);
}
