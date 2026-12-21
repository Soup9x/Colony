import type { ElementContext } from '@colony/sdk';
import type { DeviceData, History, HistoryData, StatusData } from './backend.ts';
import { STATE_LABEL, runtime, type UnitView } from './units.ts';

/**
 * UPS in the browser: one UPS's state and numbers, a history chart, and a device section
 * with every UPS of a host. Built from design-system elements (<colony-status>,
 * <colony-chart>) and tokens; text goes in through textContent.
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
  .empty { color: var(--colony-color-text-muted); padding: var(--colony-space-3); margin: 0; }
  .head { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .name { font-weight: var(--colony-weight-medium); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .state { margin-left: auto; flex: none; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); white-space: nowrap; }
  .state.onBattery { color: var(--colony-color-degraded); }
  .state.lowBattery { color: var(--colony-color-down); }
  .numbers { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--colony-space-1) var(--colony-space-5);
    font-variant-numeric: tabular-nums; }
  .n { display: flex; flex-direction: column; min-width: 0; }
  .n .l { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em; }
  .n .v { font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); line-height: 1.2; white-space: nowrap; }
  .bar { height: 4px; border-radius: 2px; background: var(--colony-color-border); overflow: hidden; flex: none; }
  .bar i { display: block; height: 100%; border-radius: 2px; background: var(--colony-color-up); }
  .bar.onBattery i { background: var(--colony-color-degraded); }
  .bar.lowBattery i { background: var(--colony-color-down); }
  .note { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); margin: 0; }
  .note.warn { color: var(--colony-color-degraded); }
  .note.error { color: var(--colony-color-down); }
  .chart { display: block; }
  .empty code { display: block; margin-top: var(--colony-space-2); font-family: var(--colony-font-mono, monospace); font-size: var(--colony-text-xs);
    color: var(--colony-color-text); white-space: nowrap; overflow-x: auto; }
  .unit { display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .unit + .unit { border-top: 1px solid var(--colony-color-border); padding-top: var(--colony-space-3); }
  h4 { margin: 0; font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium);
    color: var(--colony-color-text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
`;

const COMMAND = 'sudo colony-agent settings --ups on';

/** A message with the command to run on the host, kept on one line so it can be copied. */
function turnOn(text: string) {
  const box = el('div', 'empty');
  box.append(el('span', '', text), el('code', '', COMMAND));
  return box;
}

const fixed = (v: number | null, unit: string, digits = 0) =>
  v === null ? '—' : `${v.toFixed(digits)}${unit}`;

function number(label: string, value: string) {
  const n = el('div', 'n');
  n.append(el('span', 'l', label), el('span', 'v', value));
  return n;
}

function head(u: UnitView) {
  const box = el('div', 'head');
  const dot = document.createElement('colony-status');
  dot.setAttribute(
    'state',
    u.state === 'online'
      ? 'up'
      : u.state === 'onBattery'
        ? 'degraded'
        : u.state === 'lowBattery'
          ? 'down'
          : 'unknown',
  );
  dot.setAttribute('variant', 'dot');
  if (u.state !== 'online') dot.setAttribute('reason', STATE_LABEL[u.state]);
  box.append(
    dot,
    el('span', 'name', `${u.name} · ${u.host}`),
    el('span', `state ${u.state}`, STATE_LABEL[u.state]),
  );
  box.title = [u.model, u.flags.join(' ')].filter(Boolean).join(' — ');
  return box;
}

/** The numbers of a UPS, and what there is to say about it. */
function body(u: UnitView, ctx: ElementContext | null): HTMLElement[] {
  const out: HTMLElement[] = [];
  const numbers = el('div', 'numbers');
  numbers.append(
    number('Charge', fixed(u.chargePct, '%')),
    number('Runtime', runtime(u.runtimeSec)),
  );
  out.push(numbers);
  const facts = [
    u.loadPct === null ? '' : `Load ${fixed(u.loadPct, '%')}`,
    u.powerW === null ? '' : fixed(u.powerW, ' W'),
    u.inputV === null ? '' : `Input ${fixed(u.inputV, ' V')}`,
  ].filter(Boolean);
  const bar = el('div', `bar ${u.state}`);
  const fill = el('i');
  fill.style.width = `${Math.round(u.chargePct ?? 0)}%`;
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', 'Battery charge');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  bar.setAttribute('aria-valuenow', String(Math.round(u.chargePct ?? 0)));
  bar.append(fill);
  out.push(bar);
  if (facts.length) out.push(el('p', 'note', facts.join(' · ')));
  if (u.batterySince && u.state !== 'online') {
    const since = ctx?.format ? ctx.format.relative(u.batterySince) : '';
    out.push(
      el(
        'p',
        `note ${u.state === 'lowBattery' ? 'error' : 'warn'}`,
        `On battery since ${since}`.trim(),
      ),
    );
  }
  if (u.state === 'unknown')
    out.push(el('p', 'note warn', 'The UPS daemon has lost contact with this UPS.'));
  if (u.replaceBattery) out.push(el('p', 'note warn', 'The UPS asks for a new battery.'));
  if (!u.online)
    out.push(el('p', 'note warn', `The agent on ${u.host} is offline; this is the last reading.`));
  else if (u.error) out.push(el('p', 'note error', `The last reading failed: ${u.error}`));
  return out;
}

function chart(hist: History | null, height: number): HTMLElement {
  if (!hist || hist.x.length < 2) return el('p', 'note', 'History builds up as the agent reports.');
  const c = document.createElement('colony-chart') as HTMLElement & { data: unknown };
  c.className = 'chart';
  c.setAttribute('height', String(height));
  c.data = {
    x: hist.x,
    series: [
      { label: 'Charge', values: hist.charge, unit: '%' },
      { label: 'Load', values: hist.load, unit: '%' },
    ],
  };
  return c;
}

function nothing(d: StatusData, wanted: unknown): HTMLElement {
  if (wanted) return el('p', 'empty', 'That UPS is gone.');
  const w = d.waiting[0];
  if (!w) return turnOn('No UPS yet. On a host with a Colony agent and NUT or apcupsd, run:');
  return el(
    'p',
    'empty',
    w.error
      ? `${w.host} found no UPS: ${w.error}`
      : `Waiting for the first reading from ${w.host}…`,
  );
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

class Status extends Base<StatusData> {
  protected view(d: StatusData) {
    if (!d.unit) return [nothing(d, this.options.unit)];
    const pad = el('div', 'pad');
    pad.append(head(d.unit), ...body(d.unit, this.context));
    return [pad];
  }
}

class HistoryChart extends Base<HistoryData> {
  protected view(d: HistoryData) {
    if (!d.unit) return [nothing(d, this.options.unit)];
    const pad = el('div', 'pad');
    // What the widget has left under its header; the chart's legend sits below the plot.
    const height = Math.max(70, Math.floor((this.clientHeight || 220) - 76));
    pad.append(head(d.unit), chart(d.history, height));
    return [pad];
  }
}

/** On a device page: every UPS of this host, then the first one's last 24 hours. */
class Device extends Base<DeviceData> {
  protected view(d: DeviceData) {
    if (!d.units.length) {
      return [
        d.error
          ? el('p', 'empty', `The agent found no UPS: ${d.error}`)
          : turnOn(
              "This device's agent doesn't read a UPS. If NUT or apcupsd runs on it, turn it on there:",
            ),
      ];
    }
    const pad = el('div', 'pad');
    for (const u of d.units) {
      const box = el('div', 'unit');
      box.append(head(u), ...body(u, this.context));
      if (u.model)
        box.append(el('p', 'note', `${u.model} (${u.source === 'nut' ? 'NUT' : 'apcupsd'})`));
      pad.append(box);
    }
    pad.append(el('h4', '', 'Last 24 hours'), chart(d.history, 180));
    return [pad];
  }
}

export function register() {
  customElements.define('colony-ups-status', Status);
  customElements.define('colony-ups-history', HistoryChart);
  customElements.define('colony-ups-device', Device);
}
