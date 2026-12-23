import type { ElementContext } from '@colony/sdk';
import type {
  Controller,
  DevicesData,
  InventoryData,
  InventoryItem,
  InventoryModel,
  NetworkData,
  PortsData,
  Restart,
  RestartsData,
  SitesData,
  WirelessData,
} from './backend.ts';
import type { Counts, NetDevice, Port, PortState } from './stratum.ts';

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
  .head { display: flex; align-items: baseline; gap: var(--colony-space-2); min-width: 0; flex: none; }
  .head .title { font-size: var(--colony-text-md); }
  .hint { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); margin: 0; flex: none; }
  .bar { height: 5px; border-radius: var(--colony-radius-pill); background: var(--colony-color-border); overflow: hidden; }
  .bar i { display: block; height: 100%; background: var(--colony-color-accent); border-radius: var(--colony-radius-pill); }

  .face { flex: none; display: flex; flex-wrap: wrap; align-content: flex-start; gap: var(--colony-space-2) var(--colony-space-3); padding: var(--colony-space-3);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius);
    background: linear-gradient(var(--colony-color-surface-raised), var(--colony-color-surface)); }
  .face.only { overflow-y: auto; min-height: 0; flex: 0 1 auto; }
  .bank { display: grid; grid-template-rows: repeat(2, auto); grid-auto-flow: column; gap: 3px; }
  .jack { box-sizing: border-box; min-width: 22px; height: 18px; padding: 0 2px; display: grid; place-items: center; border-radius: 3px;
    border: 1px solid var(--colony-color-border); background: var(--colony-color-bg); color: var(--colony-color-text-muted);
    font-size: 10px; line-height: 1; font-variant-numeric: tabular-nums; }
  .jack.up { background: color-mix(in srgb, var(--colony-color-up) 28%, var(--colony-color-bg)); border-color: var(--colony-color-up);
    color: var(--colony-color-text); font-weight: var(--colony-weight-bold); }
  .jack.fault { background: var(--colony-color-down); border-color: var(--colony-color-down); color: var(--colony-color-bg); font-weight: var(--colony-weight-bold); }
  .jack.off { border-style: dashed; color: var(--colony-color-text-faint); text-decoration: line-through; }
  .key { display: flex; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-4); flex: none; font-size: var(--colony-text-xs);
    color: var(--colony-color-text-muted); font-variant-numeric: tabular-nums; }
  .key span { display: inline-flex; align-items: center; gap: var(--colony-space-1); }
  .key .jack { min-width: 11px; width: 11px; height: 11px; padding: 0; }
  .c-fault { color: var(--colony-color-down); }

  .hero { display: flex; align-items: center; justify-content: space-between; gap: var(--colony-space-4); flex: none; }
  .big { display: flex; flex-direction: column; min-width: 0; }
  .big .v { font-family: var(--colony-font-display, inherit); font-size: calc(var(--colony-text-2xl) * 1.25); font-weight: var(--colony-weight-bold);
    line-height: 1.05; font-variant-numeric: tabular-nums; }
  .big .l { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
  .ring { position: relative; flex: none; width: 76px; height: 76px; }
  .ring svg { width: 100%; height: 100%; transform: rotate(-90deg); }
  .ring circle { fill: none; stroke-width: 7; stroke: var(--colony-color-border); }
  .ring .in { stroke: var(--colony-color-up); }
  .ring.short .in { stroke: var(--colony-color-degraded); }
  .ring div { position: absolute; inset: 0; display: grid; place-content: center; text-align: center; font-variant-numeric: tabular-nums; }
  .ring b { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-md); line-height: 1.1; }
  .ring small { font-size: 10px; color: var(--colony-color-text-muted); }

  .line-of-time { position: relative; flex: none; height: 26px; margin: var(--colony-space-1) 6px 0; }
  .line-of-time .axis { position: absolute; left: 0; right: 0; top: 7px; height: 4px; border-radius: 2px; background: var(--colony-color-border); }
  .line-of-time .at { position: absolute; top: 3px; width: 12px; height: 12px; margin-left: -6px; border-radius: 50%; box-sizing: border-box;
    background: var(--colony-color-accent); border: 2px solid var(--colony-color-surface); }
  .line-of-time .end { position: absolute; top: 14px; font-size: 10px; color: var(--colony-color-text-muted); }
  .line-of-time .end.now { right: 0; }

  .model { flex: none; border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); }
  .model summary { cursor: pointer; list-style: none; display: flex; flex-direction: column; gap: var(--colony-space-1); padding: var(--colony-space-2) var(--colony-space-3); }
  .model summary::-webkit-details-marker { display: none; }
  .model summary:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: -2px; border-radius: var(--colony-radius); }
  .chips { display: flex; flex-wrap: wrap; gap: var(--colony-space-1); }
  .unit { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0 var(--colony-space-3); padding: var(--colony-space-1) var(--colony-space-3);
    border-top: 1px solid var(--colony-color-border); }
  .unit > span { overflow-wrap: anywhere; }
  .unit .side { white-space: normal; }
  .serial { font-family: var(--colony-font-mono); }

  /* Small tiles: the figures first, and what doesn't fit scrolls or goes. */
  .fit { container-type: size; height: 100%; }
  .ports.pad { overflow-y: auto; }
  .ports .scroll { flex: 1 0 auto; max-height: 100%; }
  @container (min-height: 300px) { .ports.pad { overflow: hidden; } .ports .scroll { flex: 0 1 auto; min-height: 84px; } .ports .face:not(.only) { max-height: 55%; box-sizing: border-box; overflow-y: auto; } }
  @container (max-width: 340px) or (max-height: 240px) {
    .face { padding: var(--colony-space-2); gap: var(--colony-space-1) var(--colony-space-2); }
    .bank { gap: 2px; } .jack { min-width: 18px; height: 15px; font-size: 9px; }
    .ports .hint { display: none; }
  }
  @container (max-height: 170px) { .wifi .list, .restarts .notes { display: none; } }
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

const SVG = 'http://www.w3.org/2000/svg';

const PORT_TEXT: Record<PortState, string> = {
  up: 'link up',
  down: 'no link',
  off: 'shut down',
  fault: 'fault',
};

/** "Gi1/0/" and "14" of "Gi1/0/14": the ports of one block, and the number on the socket. */
function split(name: string): [block: string, n: string] {
  const m = /^(.*?)(\d+)$/.exec(name);
  return m ? [m[1]!, m[2]!] : [name, name.slice(0, 4)];
}

function jack(p: Port) {
  const j = el('span', `jack ${p.state}`, split(p.name)[1]);
  j.title = [
    p.name,
    p.state === 'fault' && p.detail ? p.detail : PORT_TEXT[p.state],
    p.speed,
    p.vlan ? `VLAN ${p.vlan}` : null,
    p.description,
  ]
    .filter(Boolean)
    .join(' · ');
  return j;
}

/** Sockets in two rows, the first number on top, in banks of twelve as switches have them. */
function face(ports: Port[], only: boolean) {
  const box = el('div', `face${only ? ' only' : ''}`);
  box.setAttribute('role', 'img');
  box.setAttribute(
    'aria-label',
    `Front panel: ${ports.filter((p) => p.state === 'up').length} of ${ports.length} ports up`,
  );
  const blocks = new Map<string, Port[]>();
  for (const p of ports) {
    const [block] = split(p.name);
    blocks.set(block, [...(blocks.get(block) ?? []), p]);
  }
  for (const list of blocks.values()) {
    for (let i = 0; i < list.length; i += 12) {
      const bank = el('div', 'bank');
      bank.append(...list.slice(i, i + 12).map(jack));
      box.append(bank);
    }
  }
  return box;
}

class Ports extends Base<PortsData> {
  protected view(d: PortsData) {
    const pad = el('div', 'pad ports');
    const fit = el('div', 'fit');
    fit.append(pad);
    const x = d.device;
    const head = el('div', 'head');
    head.append(
      dot(x),
      el('span', 'title', x.name),
      el('span', 'side', where(x, d.organizations.length > 1)),
    );
    head.title = [x.platform, x.model, x.release].filter(Boolean).join(' · ');
    pad.append(...warnings(d.warnings), head);
    if (!d.ports) {
      pad.append(
        el(
          'p',
          'empty',
          x.problem === 'down'
            ? ['Stratum can’t read this device, so its ports aren’t known now.', this.why(x)]
                .filter(Boolean)
                .join(' ')
            : 'Stratum has no ports for this device.',
        ),
      );
      return [fit];
    }
    if (x.problem === 'overdue')
      pad.append(
        el('p', 'warning', `Not checked lately: ${this.why(x) || 'these are old states'}`),
      );
    const sockets = d.ports.filter((p) => !p.virtual);
    // A device with virtual interfaces only (a virtual firewall) still gets a panel.
    const shown = sockets.length ? sockets : d.ports;
    const mode = String(this.options.list ?? 'used');
    if (shown.length) pad.append(face(shown, mode === 'none'));
    const key = el('div', 'key');
    for (const state of ['up', 'down', 'fault', 'off'] as const) {
      const n = shown.filter((p) => p.state === state).length;
      if (!n) continue;
      const item = el('span', state === 'fault' ? 'c-fault' : '');
      item.append(el('i', `jack ${state}`), `${n} ${PORT_TEXT[state]}`);
      key.append(item);
    }
    pad.append(key);
    if (mode !== 'none') {
      const rows = d.ports
        .filter((p) => mode === 'all' || p.state === 'up' || p.state === 'fault')
        .sort((a, b) => Number(b.state === 'fault') - Number(a.state === 'fault'));
      if (rows.length) pad.append(this.table(rows));
    }
    if (d.automatic)
      pad.append(
        el('p', 'hint', 'The device with the most ports. Pick another in the widget’s settings.'),
      );
    return [fit];
  }

  private table(rows: Port[]) {
    const scroll = el('div', 'scroll');
    const table = el('table');
    const head = el('tr');
    for (const h of ['Port', 'Description', 'Speed', 'VLAN', 'Link']) head.append(el('th', '', h));
    table.append(el('thead'), el('tbody'));
    table.tHead!.append(head);
    for (const p of rows) {
      const tr = el('tr');
      const about = el('td', p.description ? '' : 'muted', p.description ?? '—');
      about.title = p.description ?? '';
      const link = el(
        'td',
        p.state === 'fault' ? 'down' : 'muted',
        p.state === 'fault' && p.detail ? p.detail : PORT_TEXT[p.state],
      );
      tr.append(
        el('td', '', p.name),
        about,
        el('td', 'muted', p.speed ?? '—'),
        el('td', 'muted', p.vlan ?? '—'),
        link,
      );
      table.tBodies[0]!.append(tr);
    }
    scroll.append(table);
    return scroll;
  }
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Access points that joined, out of all of them. */
function ring(joined: number, total: number) {
  const box = el('div', `ring${joined < total ? ' short' : ''}`);
  box.setAttribute('role', 'img');
  box.setAttribute('aria-label', `${joined} of ${total} access points joined`);
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 76 76');
  const round = 2 * Math.PI * 34;
  for (const cls of ['', 'in']) {
    if (cls && !joined) continue;
    const c = document.createElementNS(SVG, 'circle');
    c.setAttribute('cx', '38');
    c.setAttribute('cy', '38');
    c.setAttribute('r', '34');
    if (cls) {
      c.setAttribute('class', cls);
      c.setAttribute('stroke-dasharray', `${(round * joined) / total} ${round}`);
    }
    svg.append(c);
  }
  const text = el('div');
  text.append(el('b', '', `${joined}/${total}`), el('small', '', 'APs'));
  box.append(svg, text);
  return box;
}

class Wireless extends Base<WirelessData> {
  protected view(d: WirelessData) {
    const pad = el('div', 'pad wifi');
    const fit = el('div', 'fit');
    fit.append(pad);
    pad.append(...scope(d), ...warnings(d.warnings));
    if (!d.controllers.length) {
      pad.append(el('p', 'empty', 'Stratum has no wireless controller here.'));
      return [fit];
    }
    const hero = el('div', 'hero');
    const big = el('div', 'big');
    big.append(
      el('span', 'v', d.clients === null ? '—' : String(d.clients)),
      el('span', 'l', d.clients === 1 ? 'device on Wi-Fi' : 'devices on Wi-Fi'),
    );
    hero.append(big);
    const ap = d.accessPoints;
    if (ap?.total) hero.append(ring(ap.joined, ap.total));
    pad.append(hero);
    if (ap && ap.joined < ap.total)
      pad.append(el('p', 'warning', `${count(ap.total - ap.joined, 'access point')} not joined.`));
    const list = el('div', 'list');
    const orgs = d.organizations.length > 1;
    for (const c of d.controllers) list.append(this.controller(c, d, orgs));
    pad.append(list);
    return [fit];
  }

  private controller(c: Controller, d: WirelessData, orgs: boolean) {
    const box = el('div', 'item');
    const line = el('div', 'line');
    const mark = el('span', `dot ${c.problem ?? ''}`.trim());
    mark.setAttribute('aria-hidden', 'true');
    line.append(mark, el('span', 'title', c.name));
    line.append(
      c.clients !== null
        ? el('span', 'side', count(c.clients, 'client'))
        : el('span', `side ${c.problem ?? ''}`.trim(), c.problem ? PROBLEM_TEXT[c.problem] : '—'),
    );
    box.append(line);
    // Each bar is this controller's part of all the clients.
    if (d.controllers.length > 1 && c.clients !== null && d.clients) {
      const bar = el('div', 'bar');
      const fill = el('i');
      fill.style.width = `${(c.clients / d.clients) * 100}%`;
      bar.title = `${c.clients} of ${d.clients} clients`;
      bar.append(fill);
      box.append(bar);
    }
    const since = this.relative(c.lastOk);
    const sub = [
      [orgs ? c.organization : null, c.site].filter(Boolean).join(' / '),
      c.joined !== null && c.total !== null ? `${c.joined}/${c.total} APs` : null,
      c.problem ? c.reason : null,
      c.problem && since ? `last answered ${since}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    if (sub) box.append(el('span', 'sub', sub));
    box.title = [c.name, sub].join(' — ');
    return box;
  }
}

const PERIOD: Record<number, string> = {
  1: 'the last 24 hours',
  7: 'the last 7 days',
  30: 'the last 30 days',
};
const AGO: Record<number, string> = { 1: '24 hours ago', 7: '7 days ago', 30: '30 days ago' };

class Restarts extends Base<RestartsData> {
  protected view(d: RestartsData) {
    const pad = el('div', 'pad restarts');
    const fit = el('div', 'fit');
    fit.append(pad);
    const orgs = d.organizations.length > 1;
    pad.append(...scope(d), ...warnings(d.warnings));
    if (!d.devices) {
      pad.append(el('p', 'empty', 'Stratum has no devices here yet.'));
      return [fit];
    }
    const n = d.restarts.length;
    const period = PERIOD[d.days] ?? `the last ${d.days} days`;
    if (d.longest) {
      pad.append(
        el(
          'p',
          n ? 'hint' : 'empty good',
          n
            ? `${n} of ${count(d.devices, 'device')} restarted in ${period}.`
            : `Nothing restarted in ${period}.`,
        ),
        this.timeline(d),
      );
    }
    if (n) {
      const list = el('div', 'list');
      for (const r of d.restarts) list.append(this.row(r, orgs));
      pad.append(list);
    }
    const f = this.context?.format;
    const notes = [
      d.longest && f?.duration
        ? `Up longest: ${d.longest.name}, ${f.duration(Date.parse(d.until) - Date.parse(d.longest.bootedAt))}.`
        : null,
      d.silent
        ? `${count(d.silent, 'device')} ${d.silent === 1 ? 'doesn’t' : 'don’t'} report uptime.`
        : null,
      d.unread ? `${count(d.unread, 'device')} can’t be read now.` : null,
    ].filter(Boolean);
    if (notes.length) pad.append(el('p', 'hint notes', notes.join(' ')));
    return [fit];
  }

  /** From the start of the period to now, with a dot for each restart. */
  private timeline(d: RestartsData) {
    const box = el('div', 'line-of-time');
    box.setAttribute('aria-hidden', 'true');
    box.append(el('div', 'axis'));
    const until = Date.parse(d.until);
    const span = d.days * 86_400_000;
    for (const r of d.restarts) {
      const at = el('span', 'at');
      at.style.left = `${Math.max(0, 100 - ((until - Date.parse(r.bootedAt)) / span) * 100)}%`;
      at.title = `${r.name}, ${this.relative(r.bootedAt)}`;
      box.append(at);
    }
    box.append(el('span', 'end', AGO[d.days] ?? ''), el('span', 'end now', 'now'));
    return box;
  }

  private row(r: Restart, orgs: boolean) {
    const box = el('div', 'item');
    const line = el('div', 'line');
    line.append(el('span', 'title', r.name), el('span', 'side', this.relative(r.bootedAt)));
    const place = [orgs ? r.organization : null, r.site].filter(Boolean).join(' / ');
    const f = this.context?.format;
    const sub = el('span', 'side', [place, r.platform].filter(Boolean).join(' · '));
    if (f?.dateTime) box.title = `${r.name} restarted ${f.dateTime(r.bootedAt)}`;
    box.append(line, sub);
    return box;
  }
}

class Inventory extends Base<InventoryData> {
  /** Models whose devices are unfolded: kept over a refresh. */
  readonly #open = new Set<string>();

  protected view(d: InventoryData) {
    const pad = el('div', 'pad');
    const orgs = d.organizations.length > 1;
    pad.append(...scope(d), ...warnings(d.warnings));
    if (!d.devices) {
      pad.append(el('p', 'empty', 'Stratum has no devices here yet.'));
      return [pad];
    }
    const mixed = d.models.filter((m) => m.releases.length > 1).length;
    const top = el('div', 'numbers');
    top.append(
      number(d.devices === 1 ? 'device' : 'devices', d.devices),
      number(d.models.length === 1 ? 'model' : 'models', d.models.length),
    );
    if (mixed) top.append(number('on mixed firmware', mixed, 'warn'));
    pad.append(top);
    if (d.models.length > 1)
      pad.append(el('p', 'hint', `Each bar is a model’s part of all ${d.devices} devices.`));
    const list = el('div', 'list');
    for (const m of d.models) list.append(this.model(m, d.devices, orgs));
    if (d.unread.length)
      list.append(
        this.fold(
          'unread',
          [
            el('span', 'title', `Can’t be read now (${d.unread.length})`),
            el('span', 'side', 'Model and firmware come back when they answer'),
          ],
          d.unread,
          orgs,
        ),
      );
    pad.append(list);
    return [pad];
  }

  private model(m: InventoryModel, all: number, orgs: boolean) {
    const line = el('div', 'line');
    line.append(
      el('span', 'title', m.model),
      el('span', 'side', `${m.platform} · ${count(m.items.length, 'device')}`),
    );
    const bar = el('div', 'bar');
    const fill = el('i');
    fill.style.width = `${(m.items.length / all) * 100}%`;
    bar.append(fill);
    const chips = el('div', 'chips');
    for (const r of m.releases) {
      const chip = el('colony-badge' as 'span', '', r.release ?? 'release not reported');
      if (m.releases.length > 1) chip.append(` × ${r.count}`);
      chip.setAttribute('tone', m.releases.length > 1 ? 'degraded' : 'neutral');
      chips.append(chip);
    }
    return this.fold(`${m.platform} ${m.model}`, [line, bar, chips], m.items, orgs);
  }

  private fold(key: string, summary: Node[], items: InventoryItem[], orgs: boolean) {
    const box = el('details', 'model');
    box.open = this.#open.has(key);
    box.addEventListener('toggle', () => {
      if (box.open) this.#open.add(key);
      else this.#open.delete(key);
    });
    const head = el('summary');
    head.append(...summary);
    box.append(head);
    for (const i of items) {
      const row = el('div', 'unit');
      const facts = el('span', 'side');
      facts.append([orgs ? i.organization : null, i.site].filter(Boolean).join(' / '));
      if (i.release) facts.append(` · ${i.release}`);
      if (i.serial) facts.append(' · S/N ', el('span', 'serial', i.serial));
      row.append(el('span', '', i.name), facts);
      box.append(row);
    }
    return box;
  }
}

export function register() {
  customElements.define('colony-stratum-ports', Ports);
  customElements.define('colony-stratum-wireless', Wireless);
  customElements.define('colony-stratum-restarts', Restarts);
  customElements.define('colony-stratum-inventory', Inventory);
  customElements.define('colony-stratum-network', Network);
  customElements.define('colony-stratum-devices', Devices);
  customElements.define('colony-stratum-sites', Sites);
}
