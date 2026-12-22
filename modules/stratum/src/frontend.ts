import type { ElementContext } from '@colony/sdk';
import type { DevicesData, NetworkData, SitesData } from './backend.ts';
import type { Counts, NetDevice } from './stratum.ts';

/**
 * Stratum's widgets, drawn with design-system tokens; text goes in through textContent. The
 * shell draws the error and stale states around them.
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
  .list { display: flex; flex-direction: column; gap: var(--colony-space-2); overflow-y: auto; min-height: 0; }
  .empty { color: var(--colony-color-text-muted); margin: 0; }
  .scope { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); margin: 0; flex: none;
    text-transform: uppercase; letter-spacing: 0.04em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .warning { color: var(--colony-color-degraded); font-size: var(--colony-text-xs); margin: 0; flex: none;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .good { color: var(--colony-color-up); }
  .numbers { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--colony-space-2) var(--colony-space-5);
    font-variant-numeric: tabular-nums; flex: none; }
  .n { display: flex; flex-direction: column; }
  .n .l { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em; }
  .n .v { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); line-height: 1.2; }
  .n.bad .v { color: var(--colony-color-down); }
  .n.warn .v { color: var(--colony-color-degraded); }
  .item { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: none; }
  .line { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--colony-color-up); }
  .dot.down { background: var(--colony-color-down); }
  .dot.overdue, .dot.partial { background: var(--colony-color-degraded); }
  .dot.pending { background: var(--colony-color-text-faint, var(--colony-color-text-muted)); }
  .title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: var(--colony-weight-medium); }
  .side { flex: none; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .side.down { color: var(--colony-color-down); }
  .side.overdue, .side.partial { color: var(--colony-color-degraded); }
  .sub { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding-left: calc(8px + var(--colony-space-2)); }
  .sub.down { color: var(--colony-color-down); }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th { position: sticky; top: 0; background: var(--colony-color-surface); text-align: left; font-weight: var(--colony-weight-medium);
    color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em;
    padding: var(--colony-space-1) var(--colony-space-2); border-bottom: 1px solid var(--colony-color-border); white-space: nowrap; }
  td { padding: var(--colony-space-1) var(--colony-space-2); border-bottom: 1px solid var(--colony-color-border); white-space: nowrap;
    max-width: 16em; overflow: hidden; text-overflow: ellipsis; }
  td.muted { color: var(--colony-color-text-muted); }
  td.down { color: var(--colony-color-down); }
  td.overdue, td.partial { color: var(--colony-color-degraded); }
  .scroll { overflow: auto; min-height: 0; }
  .name { display: flex; align-items: center; gap: var(--colony-space-2); font-weight: var(--colony-weight-medium); }
`;

const PROBLEM_TEXT: Record<NonNullable<NetDevice['problem']>, string> = {
  down: 'down',
  overdue: 'overdue',
  partial: 'partial',
  pending: 'not polled yet',
};

function dot(d: NetDevice) {
  const s = el('span', `dot ${d.problem ?? ''}`.trim());
  s.setAttribute('aria-hidden', 'true');
  return s;
}

function number(label: string, value: number, cls = '') {
  const n = el('div', `n ${cls}`.trim());
  n.append(el('span', 'v', String(value)), el('span', 'l', label));
  return n;
}

function numbers(c: Counts) {
  const box = el('div', 'numbers');
  box.append(number('up', c.up));
  if (c.down) box.append(number('down', c.down, 'bad'));
  if (c.overdue) box.append(number('overdue', c.overdue, 'warn'));
  if (c.waiting) box.append(number('waiting', c.waiting));
  box.append(number('devices', c.devices));
  return box;
}

/** "31 of 52 ports up" or "5 of 6 APs · 38 clients". */
function capacity(d: NetDevice): string {
  if (d.ports) return `${d.ports.up}/${d.ports.total} ports up`;
  const ap = d.accessPoints;
  const parts = [
    ap && ap.total !== null ? `${ap.joined ?? 0}/${ap.total} APs` : null,
    d.clients !== null ? `${d.clients} clients` : null,
  ];
  return parts.filter(Boolean).join(' · ');
}

/** "Token …a1b2: …": a token that failed while others worked. Hover for all of them. */
function warnings(list: string[]): Node[] {
  if (!list.length) return [];
  const p = el(
    'p',
    'warning',
    list.length === 1 ? list[0] : `${list.length} tokens failed: ${list[0]}`,
  );
  p.title = list.join('\n');
  p.setAttribute('role', 'status');
  return [p];
}

/** The organization (and site) a widget is set to, above its content. */
function scope(d: { picked: string | null; site?: string | null }): Node[] {
  const text = [d.picked, d.site].filter(Boolean).join(' / ');
  return text ? [el('p', 'scope', text)] : [];
}

/** Where a device is: its site, and its organization when the widget shows several. */
const where = (d: NetDevice, orgs: boolean) =>
  [orgs ? d.organization : null, d.site].filter(Boolean).join(' / ');

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D> extends HTMLElement {
  #data: D | null = null;
  #context: ElementContext | null = null;
  #options: Record<string, unknown> = {};
  #queued = false;
  protected readonly root = this.attachShadow({ mode: 'open' });

  get data(): D | null {
    return this.#data;
  }
  set data(v: D | null) {
    this.#data = v;
    this.queue();
  }
  get context(): ElementContext | null {
    return this.#context;
  }
  set context(v: ElementContext | null) {
    this.#context = v;
    this.queue();
  }
  get options(): Record<string, unknown> {
    return this.#options;
  }
  set options(v: Record<string, unknown> | null) {
    this.#options = v ?? {};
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
      style.textContent = CSS;
      // Keep the place in a long list over a refresh.
      const scroller = () => this.root.querySelector('.list, .scroll');
      const scroll = scroller()?.scrollTop ?? 0;
      this.root.replaceChildren(style, ...(this.data ? this.view(this.data) : []));
      const after = scroller();
      if (after && scroll) after.scrollTop = scroll;
    });
  }
  protected abstract view(d: D): Node[];

  protected relative(t: string | null) {
    return this.context?.format && t ? this.context.format.relative(t) : '';
  }
  protected uptime(d: NetDevice) {
    if (d.uptimeSec === null) return '';
    const f = this.context?.format;
    if (f?.duration) return f.duration(d.uptimeSec * 1000);
    const days = Math.floor(d.uptimeSec / 86400);
    return days ? `${days} d` : `${Math.floor(d.uptimeSec / 3600)} h`;
  }
  /** Why a device is listed as a problem, with when it last answered. */
  protected why(d: NetDevice) {
    const since = this.relative(d.lastOk);
    return [d.reason, since ? `last answered ${since}` : null].filter(Boolean).join(' · ');
  }
}

class Network extends Base<NetworkData> {
  protected view(d: NetworkData) {
    const pad = el('div', 'pad');
    const orgs = d.organizations.length > 1;
    pad.append(...scope(d), ...warnings(d.warnings));
    pad.append(numbers(d.counts));
    if (!d.counts.devices) {
      pad.append(el('p', 'empty', 'Stratum has no devices here yet.'));
      return [pad];
    }
    if (!d.problems.length) {
      pad.append(el('p', 'empty good', 'Every device answers.'));
      return [pad];
    }
    const list = el('div', 'list');
    for (const p of d.problems) {
      const box = el('div', 'item');
      const line = el('div', 'line');
      line.append(dot(p), el('span', 'title', p.name));
      line.append(el('span', `side ${p.problem ?? ''}`.trim(), PROBLEM_TEXT[p.problem!]));
      box.append(line);
      const sub = [where(p, orgs), this.why(p)].filter(Boolean).join(' · ');
      if (sub) box.append(el('span', `sub ${p.problem === 'down' ? 'down' : ''}`.trim(), sub));
      box.title = [p.name, p.platform, sub].filter(Boolean).join(' — ');
      list.append(box);
    }
    pad.append(list);
    return [pad];
  }
}

class Devices extends Base<DevicesData> {
  protected view(d: DevicesData) {
    const pad = el('div', 'pad');
    pad.append(...scope(d), ...warnings(d.warnings));
    if (!d.devices.length) {
      pad.append(el('p', 'empty', 'Stratum has no devices here yet.'));
      return [pad];
    }
    const orgs = d.organizations.length > 1;
    const sites = orgs || new Set(d.devices.map((x) => x.site)).size > 1;
    const scroll = el('div', 'scroll');
    const table = el('table');
    const head = el('tr');
    for (const h of [
      'Device',
      ...(sites ? [orgs ? 'Org / site' : 'Site'] : []),
      'Status',
      'Uptime',
      'Ports / clients',
      'Model',
    ])
      head.append(el('th', '', h));
    table.append(el('thead'), el('tbody'));
    table.tHead!.append(head);
    for (const x of d.devices) {
      const tr = el('tr');
      const name = el('td');
      const box = el('span', 'name');
      box.append(dot(x), el('span', '', x.name));
      name.append(box);
      tr.append(name);
      if (sites) tr.append(el('td', 'muted', where(x, orgs)));
      const status = el('td', x.problem ?? '', x.problem ? PROBLEM_TEXT[x.problem] : 'up');
      if (x.problem) status.title = this.why(x);
      tr.append(status);
      tr.append(el('td', 'muted', this.uptime(x)));
      tr.append(el('td', 'muted', capacity(x)));
      const model = el('td', 'muted', [x.model, x.release].filter(Boolean).join(' · '));
      model.title = [x.platform, x.model, x.release].filter(Boolean).join(' · ');
      tr.append(model);
      table.tBodies[0]!.append(tr);
    }
    scroll.append(table);
    pad.append(scroll);
    return [pad];
  }
}

class Sites extends Base<SitesData> {
  protected view(d: SitesData) {
    const pad = el('div', 'pad');
    const orgs = d.organizations.length > 1;
    pad.append(...scope(d), ...warnings(d.warnings));
    if (!d.sites.length) {
      pad.append(el('p', 'empty', 'Stratum has no sites here yet.'));
      return [pad];
    }
    const list = el('div', 'list');
    for (const s of d.sites) {
      const t = s.totals;
      const box = el('div', 'item');
      const line = el('div', 'line');
      const worst = t.error ? 'down' : t.stale || t.partial ? 'overdue' : null;
      const mark = el('span', `dot ${worst ?? ''}`.trim());
      mark.setAttribute('aria-hidden', 'true');
      line.append(mark, el('span', 'title', orgs ? `${s.organization} / ${s.name}` : s.name));
      line.append(
        el('span', `side ${worst ?? ''}`.trim(), `${t.online + t.partial}/${t.devices} up`),
      );
      box.append(line);
      const sub = [
        s.location,
        t.error ? `${t.error} down` : null,
        t.stale ? `${t.stale} overdue` : null,
        t.pending ? `${t.pending} waiting` : null,
      ].filter(Boolean);
      if (sub.length)
        box.append(el('span', `sub ${t.error ? 'down' : ''}`.trim(), sub.join(' · ')));
      list.append(box);
    }
    pad.append(list);
    return [pad];
  }
}

export function register() {
  customElements.define('colony-stratum-network', Network);
  customElements.define('colony-stratum-devices', Devices);
  customElements.define('colony-stratum-sites', Sites);
}
