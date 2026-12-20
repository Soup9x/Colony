import type { ElementContext, Format } from '@colony/sdk';
import type { HostView } from './hosts.ts';

/**
 * Host stats in the browser: the Hosts page and widget (a row of bars per host, like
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

/** Thresholds where a bar turns amber, then red. */
const WARN = { cpu: 80, mem: 85, disk: 85 } as const;
const CRIT = { cpu: 95, mem: 95, disk: 95 } as const;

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
  .mini .fill { height: 100%; border-radius: inherit; background: var(--c, var(--colony-color-accent));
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
        : 'var(--colony-color-accent)';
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
  return out;
}

/** Every host, one row of bars each (the Hosts page and the Hosts widget). */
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

/** Full meters for one host: CPU, memory, swap, each disk; then network, load, uptime. */
function hostMeters(h: HostView, f: Format | undefined) {
  const box = el('div', 'meters');
  const meter = (label: string, value: number | null, kind: keyof typeof WARN, hint = '') => {
    if (value === null) return;
    const m = make('colony-meter', {
      label: hint ? `${label} · ${hint}` : label,
      value: value.toFixed(1),
      max: '100',
      unit: '%',
      warn: String(WARN[kind]),
      crit: String(CRIT[kind]),
    });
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
      this.root.replaceChildren(style, ...this.view());
    });
  }
  protected css() {
    return '';
  }
  protected abstract view(): Node[];
}

const NO_HOSTS =
  'No hosts yet. Hosts appear once an agent with the system collector (agent 1.1 or later) connects.';

class Page extends Base<{ hosts: HostView[] }> {
  protected override css() {
    return `.page { padding: var(--colony-space-5); display: flex; flex-direction: column; gap: var(--colony-space-4); max-width: 1400px; }
      h1 { margin: 0; font-size: var(--colony-text-xl); font-weight: var(--colony-weight-semibold); }
      .stats { display: flex; gap: var(--colony-space-6); flex-wrap: wrap; }`;
  }
  protected view() {
    const d = this.data;
    const page = el('div', 'page');
    page.append(el('h1', '', 'Hosts'));
    if (!d) {
      page.append(el('p', 'empty', 'Loading…'));
      return [page];
    }
    if (!d.hosts.length) {
      page.append(el('p', 'empty', NO_HOSTS));
      return [page];
    }
    const online = d.hosts.filter((h) => h.online).length;
    const busy = d.hosts.filter(
      (h) => (h.cpu ?? 0) >= WARN.cpu || (h.mem ?? 0) >= WARN.mem || (h.disk ?? 0) >= WARN.disk,
    ).length;
    const stats = el('div', 'stats');
    stats.append(
      make('colony-stat', { label: 'Hosts', value: String(d.hosts.length) }),
      make('colony-stat', {
        label: 'Online',
        value: String(online),
        ...(online < d.hosts.length ? { status: 'degraded' } : {}),
      }),
      make('colony-stat', {
        label: 'Running hot',
        value: String(busy),
        ...(busy ? { status: 'degraded' } : {}),
      }),
    );
    const card = make('colony-card', {});
    card.append(hostTable(d.hosts, this.context));
    for (const h of d.hosts) {
      for (const n of notes(h, this.context?.format)) {
        n.textContent = `${h.name}: ${n.textContent}`;
        card.append(n);
      }
    }
    page.append(stats, card);
    return [page];
  }
}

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
  disk: (number | null)[];
  rx: (number | null)[];
  tx: (number | null)[];
}

/** On a device page: the host's meters, then the last 24 hours. */
class Device extends Base<{ host: HostView | null; history: History | null }> {
  protected override css() {
    return `.cols { display: grid; gap: var(--colony-space-4); grid-template-columns: minmax(0, 1fr); }
      @media (min-width: 900px) { .cols { grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr); } }
      h4 { margin: 0 0 var(--colony-space-2); font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium);
        color: var(--colony-color-text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
      .charts { display: grid; gap: var(--colony-space-3); }`;
  }
  protected view() {
    const d = this.data;
    if (!d) return [el('p', 'empty', 'Loading…')];
    const h = d.host;
    if (!h) return [el('p', 'empty', 'No agent with the system collector on this device yet.')];
    const f = this.context?.format;
    const cols = el('div', 'cols');
    const now = el('div');
    now.append(el('h4', '', 'Now'), ...notes(h, f), hostMeters(h, f));
    const past = el('div', 'charts');
    past.append(el('h4', '', 'Last 24 hours'));
    const hist = d.history;
    if (!hist || hist.x.length < 2) {
      past.append(el('p', 'empty', 'History builds up as the host reports (a point a minute).'));
    } else {
      const usage = document.createElement('colony-chart') as HTMLElement & { data: unknown };
      usage.setAttribute('height', '160');
      usage.data = {
        x: hist.x,
        series: [
          { label: 'CPU', values: hist.cpu, unit: '%' },
          { label: 'Memory', values: hist.mem, unit: '%' },
          { label: 'Disk', values: hist.disk, unit: '%' },
        ],
      };
      const traffic = document.createElement('colony-chart') as HTMLElement & { data: unknown };
      traffic.setAttribute('height', '120');
      traffic.data = {
        x: hist.x,
        series: [
          {
            label: 'Received',
            values: hist.rx.map((v) => (v === null ? null : v / 1024)),
            unit: ' KiB/s',
          },
          {
            label: 'Sent',
            values: hist.tx.map((v) => (v === null ? null : v / 1024)),
            unit: ' KiB/s',
          },
        ],
      };
      past.append(usage, traffic);
    }
    cols.append(now, past);
    return [cols];
  }
}

export function register() {
  customElements.define('colony-hosts-page', Page);
  customElements.define('colony-hosts-overview', Overview);
  customElements.define('colony-hosts-host', HostCard);
  customElements.define('colony-hosts-device', Device);
}
