import type { ElementContext } from '@colony/sdk';
import type { ClientsData, Counts, DevicesData, NetworkData } from './backend.ts';
import type { Client, Device } from './unifi.ts';

/**
 * UniFi's widgets, drawn with design-system tokens; text goes in through textContent. The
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
    display: flex; flex-direction: column; gap: var(--colony-space-2); overflow-y: auto; }
  .fixed { overflow: hidden; }
  .empty { color: var(--colony-color-text-muted); margin: 0; }
  .good { color: var(--colony-color-up); }
  .scope { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); margin: 0; flex: none;
    text-transform: uppercase; letter-spacing: 0.04em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .warning { color: var(--colony-color-degraded); font-size: var(--colony-text-xs); margin: 0; flex: none;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .numbers { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--colony-space-2) var(--colony-space-5);
    font-variant-numeric: tabular-nums; flex: none; }
  .n { display: flex; flex-direction: column; }
  .n .l { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em; }
  .n .v { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); line-height: 1.2; white-space: nowrap; }
  .n .v small { font-size: var(--colony-text-sm); color: var(--colony-color-text-muted); font-weight: inherit; }
  .n.bad .v { color: var(--colony-color-down); }
  .n.warn .v { color: var(--colony-color-degraded); }
  .item { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: none; }
  .line { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; flex: none; }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--colony-color-up); }
  .dot.down { background: var(--colony-color-down); }
  .dot.attention { background: var(--colony-color-degraded); }
  .dot.waiting, .dot.busy { background: var(--colony-color-text-faint, var(--colony-color-text-muted)); }
  .title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: var(--colony-weight-medium); }
  .side { flex: none; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .down.side, td.down { color: var(--colony-color-down); }
  .attention.side, td.attention { color: var(--colony-color-degraded); }
  .sub { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .item > .sub { padding-left: calc(8px + var(--colony-space-2)); }
  .scroll { overflow: auto; min-height: 0; }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th { position: sticky; top: 0; background: var(--colony-color-surface); text-align: left; font-weight: var(--colony-weight-medium);
    color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em;
    padding: var(--colony-space-1) var(--colony-space-2); border-bottom: 1px solid var(--colony-color-border); white-space: nowrap; }
  td { padding: var(--colony-space-1) var(--colony-space-2); border-bottom: 1px solid var(--colony-color-border); white-space: nowrap;
    max-width: 16em; overflow: hidden; text-overflow: ellipsis; color: var(--colony-color-text-muted); }
  th.num, td.num { text-align: right; }
  td.main { color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }
  td.main .dot { display: inline-block; margin-right: var(--colony-space-2); }
`;

/** Bits per second, as internet connections are sold: "86.4 Mbps". */
export function bits(bps: number): string {
  const units = ['bps', 'kbps', 'Mbps', 'Gbps'];
  let n = Math.max(0, bps);
  let u = 0;
  while (n >= 1000 && u < units.length - 1) {
    n /= 1000;
    u++;
  }
  return `${n >= 100 || u === 0 ? Math.round(n) : Math.round(n * 10) / 10} ${units[u]}`;
}

const TYPES: Record<Client['type'], string> = {
  wifi: 'Wi-Fi',
  wired: 'wired',
  vpn: 'VPN',
  other: '',
};
const KINDS: Record<Device['kind'], string> = {
  gateway: 'gateway',
  switch: 'switch',
  ap: 'access point',
  other: '',
};
const SHOWN: Record<string, [label: string, none: string]> = {
  all: ['clients', 'Nobody is connected.'],
  wifi: ['on Wi-Fi', 'Nobody is on Wi-Fi.'],
  wired: ['wired', 'Nothing is connected by cable.'],
  vpn: ['on VPN', 'Nobody is on VPN.'],
  guest: ['guests', 'No guests are connected.'],
};

function dot(problem: Device['problem']) {
  const s = el('span', `dot ${problem ?? ''}`.trim());
  s.setAttribute('aria-hidden', 'true');
  return s;
}

function number(label: string, value: string, cls = '', of = '') {
  const n = el('div', `n ${cls}`.trim());
  const v = el('span', 'v', value);
  if (of) v.append(el('small', '', of));
  n.append(v, el('span', 'l', label));
  return n;
}

function deviceNumbers(c: Counts): Node[] {
  return [
    number('devices up', String(c.up), '', ` / ${c.devices}`),
    ...(c.down ? [number('offline', String(c.down), 'bad')] : []),
    ...(c.attention ? [number('need attention', String(c.attention), 'warn')] : []),
    ...(c.busy ? [number('not ready', String(c.busy))] : []),
  ];
}

interface Shown {
  controllers: number;
  manySites: boolean;
  warnings: string[];
  scope: string | null;
}

/** What the widget is narrowed to, and controllers that couldn't be (fully) read. */
function top(d: Shown): Node[] {
  const out: Node[] = [];
  if (d.scope) out.push(el('p', 'scope', d.scope));
  if (d.warnings.length) {
    const more = d.warnings.length > 1 ? ` (and ${d.warnings.length - 1} more)` : '';
    const p = el('p', 'warning', d.warnings[0] + more);
    p.title = d.warnings.join('\n');
    p.setAttribute('role', 'status');
    out.push(p);
  }
  return out;
}

const where = (x: { controller: string; site: string }, d: Shown) =>
  [d.controllers > 1 ? x.controller : null, d.manySites ? x.site : null]
    .filter(Boolean)
    .join(' / ');

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D> extends HTMLElement {
  #data: D | null = null;
  #context: ElementContext | null = null;
  #queued = false;
  readonly #root = this.attachShadow({ mode: 'open' });

  get data(): D | null {
    return this.#data;
  }
  set data(v: D | null) {
    this.#data = v;
    this.#queue();
  }
  get context(): ElementContext | null {
    return this.#context;
  }
  set context(v: ElementContext | null) {
    this.#context = v;
    this.#queue();
  }
  connectedCallback() {
    this.#queue();
  }
  #queue() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      const style = el('style');
      style.textContent = CSS;
      // Keep the place in a long list over a refresh.
      const scroller = () => this.#root.querySelector('.scroll, .pad');
      const scroll = scroller()?.scrollTop ?? 0;
      this.#root.replaceChildren(style, ...(this.data ? [this.view(this.data)] : []));
      const after = scroller();
      if (after && scroll) after.scrollTop = scroll;
    });
  }
  protected abstract view(d: D): Node;

  protected duration(sec: number | null) {
    return sec === null || !this.context ? '' : this.context.format.duration(sec * 1000);
  }
  protected ago(t: string | null) {
    return t && this.context ? this.context.format.relative(t) : '';
  }
}

class Network extends Base<NetworkData> {
  protected view(d: NetworkData) {
    const pad = el('div', 'pad');
    pad.append(...top(d));
    const c = d.clients;
    const numbers = el('div', 'numbers');
    numbers.append(...deviceNumbers(d.counts));
    if (c.total !== null) numbers.append(number('clients', String(c.total)));
    if (d.internet) {
      const down = number('download', bits(d.internet.downBps));
      const up = number('upload', bits(d.internet.upBps));
      down.title = up.title = 'Internet traffic through the gateway right now';
      numbers.append(down, up);
    }
    pad.append(numbers);

    const kinds = [
      c.wifi !== null ? `${c.wifi} on Wi-Fi` : null,
      c.wired !== null ? `${c.wired} wired` : null,
      c.vpn ? `${c.vpn} on VPN` : null,
      c.guests ? `${c.guests} ${c.guests === 1 ? 'guest' : 'guests'}` : null,
      d.counts.updates
        ? `${d.counts.updates} firmware ${d.counts.updates === 1 ? 'update' : 'updates'}`
        : null,
    ].filter(Boolean);
    if (kinds.length) {
      const p = el('p', 'empty', kinds.join(' · '));
      pad.append(p);
    }

    for (const x of d.problems) {
      const box = el('div', 'item');
      const line = el('div', 'line');
      line.append(dot(x.problem), el('span', 'title', x.name));
      line.append(el('span', `side ${x.problem ?? ''}`.trim(), x.state));
      box.append(line);
      const sub = [where(x, d), KINDS[x.kind], x.model].filter(Boolean).join(' · ');
      if (sub) box.append(el('span', 'sub', sub));
      box.title = [x.name, x.state, sub].filter(Boolean).join(' · ');
      pad.append(box);
    }
    if (!d.problems.length && d.counts.devices) {
      pad.append(el('p', 'empty good', 'Every device is online.'));
    } else if (!d.counts.devices && !d.warnings.length) {
      pad.append(el('p', 'empty', 'UniFi has no devices here yet.'));
    }

    for (const x of d.list) {
      const line = el('div', 'line');
      const worst = x.offline ? 'down' : x.up < x.devices ? 'attention' : null;
      line.append(dot(worst), el('span', 'title', x.name));
      const side = x.offline
        ? 'offline'
        : [`${x.up}/${x.devices} up`, x.clients !== null ? `${x.clients} clients` : null]
            .filter(Boolean)
            .join(' · ');
      line.append(el('span', `side ${worst ?? ''}`.trim(), side));
      pad.append(line);
    }
    return pad;
  }
}

/** A table from its column names (`#` in front: numbers, right-aligned) and rows of cells. */
function table(columns: string[], rows: HTMLTableCellElement[][]) {
  const t = el('table');
  const head = el('tr');
  for (const c of columns) {
    const th = el('th', c.startsWith('#') ? 'num' : '', c.replace(/^#/, ''));
    th.scope = 'col';
    head.append(th);
  }
  const thead = el('thead');
  thead.append(head);
  const body = el('tbody');
  for (const cells of rows) {
    const tr = el('tr');
    tr.append(...cells);
    body.append(tr);
  }
  t.append(thead, body);
  const scroll = el('div', 'scroll');
  scroll.append(t);
  return scroll;
}

class Devices extends Base<DevicesData> {
  protected view(d: DevicesData) {
    const pad = el('div', 'pad fixed');
    pad.append(...top(d));
    if (!d.devices.length) {
      if (!d.warnings.length) pad.append(el('p', 'empty', 'UniFi has no devices here yet.'));
      return pad;
    }
    const places = d.controllers > 1 || d.manySites;
    const stats = d.devices.some((x) => x.stats);
    const pct = (n: number | null | undefined) =>
      typeof n === 'number' ? `${Math.round(n)}%` : '';
    pad.append(
      table(
        [
          'Device',
          'Status',
          ...(places ? ['Where'] : []),
          ...(stats ? ['Uptime', '#CPU', '#Memory', 'Traffic'] : []),
          'Model',
          'Firmware',
        ],
        d.devices.map((x) => {
          const name = el('td', 'main');
          name.append(dot(x.problem), x.name);
          name.title = [x.name, KINDS[x.kind], x.ip].filter(Boolean).join(' · ');
          const s = x.stats;
          const traffic = el(
            'td',
            '',
            s && s.downBps !== null && s.upBps !== null
              ? `↓ ${bits(s.downBps)}  ↑ ${bits(s.upBps)}`
              : '',
          );
          traffic.title = x.kind === 'gateway' ? 'Internet traffic now' : 'Uplink traffic now';
          const firmware = el(
            'td',
            '',
            [x.firmware, x.updatable ? 'update' : null].filter(Boolean).join(' · '),
          );
          firmware.title = x.updatable
            ? `${x.firmware ?? ''} (an update is available)`.trim()
            : (x.firmware ?? '');
          return [
            name,
            el('td', x.problem ?? '', x.state),
            ...(places ? [el('td', '', where(x, d))] : []),
            ...(stats
              ? [
                  el('td', '', this.duration(s?.uptimeSec ?? null)),
                  el('td', 'num', pct(s?.cpuPct)),
                  el('td', 'num', pct(s?.memoryPct)),
                  traffic,
                ]
              : []),
            el('td', '', x.model ?? ''),
            firmware,
          ];
        }),
      ),
    );
    return pad;
  }
}

class Clients extends Base<ClientsData> {
  protected view(d: ClientsData) {
    const pad = el('div', 'pad fixed');
    pad.append(...top(d));
    const [label, none] = SHOWN[d.show] ?? SHOWN.all!;
    if (d.total !== null) {
      const numbers = el('div', 'numbers');
      numbers.append(number(label, String(d.total)));
      pad.append(numbers);
    }
    if (!d.clients.length) {
      if (d.total === 0) pad.append(el('p', 'empty', none));
      else if (!d.warnings.length || d.total) {
        pad.append(el('p', 'empty', 'UniFi doesn’t say who they are.'));
      }
      return pad;
    }
    const places = d.controllers > 1 || d.manySites;
    pad.append(
      table(
        ['Name', 'Via', ...(places ? ['Where'] : []), ...(d.addresses ? ['Address'] : []), 'Since'],
        d.clients.map((c) => {
          const name = el('td', 'main', c.name);
          name.title = c.name;
          const since = el('td', '', this.ago(c.connectedAt));
          if (c.connectedAt && this.context)
            since.title = this.context.format.dateTime(c.connectedAt);
          return [
            name,
            el('td', '', [TYPES[c.type], c.guest ? 'guest' : null].filter(Boolean).join(' · ')),
            ...(places ? [el('td', '', where(c, d))] : []),
            ...(d.addresses ? [el('td', '', c.ip ?? '')] : []),
            since,
          ];
        }),
      ),
    );
    if (d.total !== null && d.total > d.clients.length) {
      pad.append(el('p', 'sub', `The first ${d.clients.length} of ${d.total}.`));
    }
    return pad;
  }
}

export function register() {
  customElements.define('colony-unifi-network', Network);
  customElements.define('colony-unifi-devices', Devices);
  customElements.define('colony-unifi-clients', Clients);
}
