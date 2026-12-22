import type { ElementContext } from '@colony/sdk';
import type {
  DeviceData,
  DrivesData,
  History,
  Note,
  PoolsData,
  TemperatureData,
} from './backend.ts';
import {
  HEALTH_LABEL,
  KIND_LABEL,
  POOL_LABEL,
  age,
  driveLabel,
  size,
  type DriveView,
  type Health,
  type PoolState,
  type PoolView,
} from './drives.ts';

/**
 * Disks in the browser: a list of drives (worst first), a list of pools, a temperature
 * chart, and a device section with all three for one host. Built from design-system
 * elements (<colony-status>, <colony-chart>) and tokens; text goes in through textContent.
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
  .list { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; }
  .section .list { flex: none; overflow: visible; }
  .empty { color: var(--colony-color-text-muted); padding: var(--colony-space-3); margin: 0; }
  .empty code { display: block; margin-top: var(--colony-space-2); font-family: var(--colony-font-mono, monospace);
    font-size: var(--colony-text-xs); color: var(--colony-color-text); white-space: nowrap; overflow-x: auto; }
  .row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; align-items: center;
    column-gap: var(--colony-space-2); padding: var(--colony-space-2) 0; }
  .row + .row { border-top: 1px solid var(--colony-color-border); }
  .what { min-width: 0; display: flex; flex-direction: column; }
  .name { font-weight: var(--colony-weight-medium); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sub { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .facts { display: flex; align-items: baseline; gap: var(--colony-space-3); white-space: nowrap;
    font-variant-numeric: tabular-nums; }
  .temp { font-weight: var(--colony-weight-medium); }
  .temp.hot { color: var(--colony-color-degraded); }
  .state { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); min-width: 4.5em; text-align: right; }
  .state.warning, .state.degraded, .state.rebuilding { color: var(--colony-color-degraded); }
  .state.failing, .state.faulted { color: var(--colony-color-down); }
  .more { grid-column: 2 / -1; margin: var(--colony-space-1) 0 0; font-size: var(--colony-text-xs);
    color: var(--colony-color-degraded); }
  .more.failing, .more.faulted { color: var(--colony-color-down); }
  .more.quiet { color: var(--colony-color-text-muted); }
  .bar { grid-column: 2 / -1; margin-top: var(--colony-space-1); height: 4px; border-radius: 2px;
    background: var(--colony-color-border); overflow: hidden; }
  .bar i { display: block; height: 100%; border-radius: 2px; background: var(--colony-color-meter); }
  .bar.full i { background: var(--colony-color-degraded); }
  .note { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); margin: 0; }
  .note.error { color: var(--colony-color-down); }
  .chart { display: block; }
  .section { height: auto; overflow: visible; gap: var(--colony-space-3); }
  h4 { margin: 0; font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium);
    color: var(--colony-color-text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
`;

const COMMAND = 'sudo colony-agent settings --disks on';

/** A message with the command to run on the host, kept on one line so it can be copied. */
function turnOn(text: string) {
  const box = el('div', 'empty');
  box.append(el('span', '', text), el('code', '', COMMAND));
  return box;
}

const DRIVE_DOT: Record<Health, string> = {
  ok: 'up',
  warning: 'degraded',
  failing: 'down',
  unknown: 'unknown',
};
const POOL_DOT: Record<PoolState, string> = {
  online: 'up',
  rebuilding: 'degraded',
  degraded: 'degraded',
  faulted: 'down',
};

function dot(state: string, reason: string) {
  const d = document.createElement('colony-status');
  d.setAttribute('state', state);
  d.setAttribute('variant', 'dot');
  if (state !== 'up') d.setAttribute('reason', reason);
  return d;
}

const short = (device: string) => device.replace(/^\/dev\//, '');

function driveRow(d: DriveView, showHost: boolean, ctx: ElementContext | null) {
  const row = el('div', 'row');
  const what = el('div', 'what');
  what.append(
    el('span', 'name', driveLabel(d)),
    el(
      'span',
      'sub',
      [showHost ? d.host : '', short(d.name), KIND_LABEL[d.kind], size(d.sizeBytes)]
        .filter(Boolean)
        .join(' · '),
    ),
  );
  const facts = el('div', 'facts');
  if (d.tempC !== null)
    facts.append(el('span', `temp${d.hot ? ' hot' : ''}`, `${Math.round(d.tempC)} °C`));
  const life = d.wearPct !== null ? `${Math.round(d.wearPct)}% worn` : age(d.powerOnHours);
  if (life) facts.append(el('span', 'sub', life));
  facts.append(el('span', `state ${d.health}`, d.virtual ? 'Virtual' : HEALTH_LABEL[d.health]));
  row.append(dot(DRIVE_DOT[d.health], HEALTH_LABEL[d.health]), what, facts);
  row.title = [d.model, d.serial ? `S/N ${d.serial}` : '', d.name].filter(Boolean).join(' — ');

  if (d.problems.length) row.append(el('p', `more ${d.health}`, d.problems.join(' · ')));
  const last = d.readAt && ctx?.format ? ` Last read ${ctx.format.relative(d.readAt)}.` : '';
  if (d.virtual)
    row.append(
      el(
        'p',
        'more quiet',
        'A virtual disk has no health of its own. Read the real drives on the machine that hosts this one.',
      ),
    );
  else if (d.error) row.append(el('p', 'more failing', `Couldn't be read: ${d.error}.${last}`));
  else if (d.standby)
    row.append(
      el(
        'p',
        'more quiet',
        d.readAt ? `Spun down.${last}` : 'Spun down; it will be read when it wakes up.',
      ),
    );
  else if (!d.online)
    row.append(
      el('p', 'more quiet', `The agent on ${d.host} is offline; this is the last reading.`),
    );
  return row;
}

function poolRow(p: PoolView, showHost: boolean) {
  const row = el('div', 'row');
  const what = el('div', 'what');
  const kind = p.kind === 'zfs' ? 'ZFS' : p.level ? p.level.toUpperCase() : 'RAID';
  const members =
    p.devices !== null && p.active !== null ? `${p.active} of ${p.devices} members` : '';
  what.append(
    el('span', 'name', p.name),
    el('span', 'sub', [showHost ? p.host : '', kind, members].filter(Boolean).join(' · ')),
  );
  const facts = el('div', 'facts');
  const used = p.sizeBytes && p.usedBytes !== null ? (p.usedBytes / p.sizeBytes) * 100 : null;
  if (used !== null)
    facts.append(el('span', 'sub', `${size(p.usedBytes)} of ${size(p.sizeBytes)}`));
  else if (p.sizeBytes !== null) facts.append(el('span', 'sub', size(p.sizeBytes)));
  const label =
    p.state === 'rebuilding' && p.progressPct !== null
      ? `${POOL_LABEL.rebuilding} ${Math.round(p.progressPct)}%`
      : POOL_LABEL[p.state];
  facts.append(el('span', `state ${p.state}`, label));
  row.append(dot(POOL_DOT[p.state], POOL_LABEL[p.state]), what, facts);
  row.title = p.health;
  if (used !== null) {
    const bar = el('div', `bar${used >= 85 ? ' full' : ''}`);
    const fill = el('i');
    fill.style.width = `${Math.min(100, Math.round(used))}%`;
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-label', 'Space used');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', '100');
    bar.setAttribute('aria-valuenow', String(Math.round(used)));
    bar.append(fill);
    row.append(bar);
  }
  if (p.state === 'degraded')
    row.append(
      el('p', 'more degraded', 'A member is missing: there is less (or no) redundancy left.'),
    );
  if (p.state === 'faulted') row.append(el('p', 'more faulted', 'Not available.'));
  if (!p.online)
    row.append(
      el('p', 'more quiet', `The agent on ${p.host} is offline; this is the last reading.`),
    );
  return row;
}

const NOTE: Record<Note['kind'], (n: Note) => string> = {
  waiting: (n) => `Waiting for the first reading from ${n.host}…`,
  error: (n) => `${n.host}: ${n.detail}`,
  smartctl: (n) =>
    `${n.host} has no smartctl, so its drives can't be read. Install smartmontools (7 or later) there; on Debian, Ubuntu or Proxmox: sudo apt install smartmontools`,
};

function notes(list: Note[], skip: Note['kind'][] = []): HTMLElement[] {
  return list
    .filter((n) => !skip.includes(n.kind))
    .slice(0, 4)
    .map((n) => el('p', `note${n.kind === 'error' ? ' error' : ''}`, NOTE[n.kind](n)));
}

function chart(hist: History | null, height: number): HTMLElement {
  if (!hist || hist.x.length < 2 || !hist.series.length)
    return el('p', 'note', 'History builds up as the agent reports.');
  const c = document.createElement('colony-chart') as HTMLElement & { data: unknown };
  c.className = 'chart';
  c.setAttribute('height', String(height));
  c.data = {
    x: hist.x,
    series: hist.series.map((s) => ({ label: s.label, values: s.values, unit: ' °C' })),
  };
  return c;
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
      style.textContent = CSS;
      this.root.replaceChildren(style, ...(this.data ? this.view(this.data) : []));
    });
  }
  protected abstract view(d: D): Node[];
}

/** Nothing to list: say why, or how to turn the collector on. */
function nothing(list: Note[], what: string): Node[] {
  if (!list.length)
    return [turnOn(`No ${what} yet. On a host with a Colony agent, turn the reading on:`)];
  const pad = el('div', 'pad');
  pad.append(...notes(list));
  return [pad];
}

class Drives extends Base<DrivesData> {
  protected view(d: DrivesData) {
    if (!d.drives.length) return nothing(d.notes, 'drives');
    const pad = el('div', 'pad');
    const list = el('div', 'list');
    const showHost = !this.options.host;
    list.append(...d.drives.map((x) => driveRow(x, showHost, this.context)));
    pad.append(list, ...notes(d.notes));
    return [pad];
  }
}

class Pools extends Base<PoolsData> {
  protected view(d: PoolsData) {
    if (!d.pools.length) {
      // A host that reads disks but has no ZFS pool or RAID array is nothing to report.
      const why = d.notes.filter((n) => n.kind !== 'smartctl');
      if (why.length) return nothing(why, 'pools');
      return [el('p', 'empty', 'No ZFS pool or Linux RAID array on the hosts that read disks.')];
    }
    const pad = el('div', 'pad');
    const list = el('div', 'list');
    const showHost = !this.options.host;
    list.append(...d.pools.map((p) => poolRow(p, showHost)));
    pad.append(list, ...notes(d.notes, ['smartctl']));
    return [pad];
  }
}

class Temperature extends Base<TemperatureData> {
  protected view(d: TemperatureData) {
    if (!d.host) return nothing(d.notes, 'drives');
    const pad = el('div', 'pad');
    const head = el('span', 'name', d.host);
    // What the widget has left under its header; the chart's legend sits below the plot.
    const perLine = Math.max(1, Math.floor((this.clientWidth || 320) / 230));
    const lines = Math.ceil((d.history?.series.length ?? 1) / perLine) + 1;
    const height = Math.max(70, Math.floor((this.clientHeight || 220) - 50 - lines * 22));
    pad.append(head, chart(d.history, height), ...notes(d.notes));
    return [pad];
  }
}

/** On a device page: this host's drives, its pools, and the last 24 hours of temperature. */
class Device extends Base<DeviceData> {
  protected view(d: DeviceData) {
    if (!d.drives.length && !d.pools.length) {
      if (d.notes.length) return nothing(d.notes, 'drives');
      return [
        turnOn(
          d.reading
            ? 'Waiting for the first reading. If nothing comes, check the command was run on this host:'
            : "This device's agent doesn't read its disks. To turn that on, run on it:",
        ),
      ];
    }
    const pad = el('div', 'pad section');
    if (d.drives.length) {
      const list = el('div', 'list');
      list.append(...d.drives.map((x) => driveRow(x, false, this.context)));
      pad.append(el('h4', '', 'Drives'), list);
    }
    if (d.pools.length) {
      const list = el('div', 'list');
      list.append(...d.pools.map((p) => poolRow(p, false)));
      pad.append(el('h4', '', 'Pools'), list);
    }
    pad.append(...notes(d.notes));
    if (d.drives.some((x) => x.tempC !== null))
      pad.append(el('h4', '', 'Temperature, last 24 hours'), chart(d.history, 180));
    return [pad];
  }
}

export function register() {
  customElements.define('colony-disks-drives', Drives);
  customElements.define('colony-disks-pools', Pools);
  customElements.define('colony-disks-temperature', Temperature);
  customElements.define('colony-disks-device', Device);
}
