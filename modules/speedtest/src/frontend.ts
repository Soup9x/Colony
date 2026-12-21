import type { ElementContext } from '@colony/sdk';
import type { History } from './backend.ts';
import { speed, turnOnCommand, type HostView } from './speed.ts';

/**
 * Speed test in the browser: the last run of a host, a history chart, and a device section
 * with both. Built from design-system elements (<colony-chart>, <colony-status>) and tokens;
 * text goes in through textContent.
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
  .head { display: flex; align-items: center; gap: var(--colony-space-2); font-weight: var(--colony-weight-medium);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .numbers { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--colony-space-1) var(--colony-space-5);
    font-variant-numeric: tabular-nums; }
  .n { display: flex; flex-direction: column; min-width: 0; }
  .n .l { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em; }
  .n .v { font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); line-height: 1.2; white-space: nowrap; }
  .n.small .v { font-size: var(--colony-text-md); }
  .note { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); margin: 0; }
  .note.error { color: var(--colony-color-down); }
  .chart { flex: 1; min-height: 0; }
  h4 { margin: 0; font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium);
    color: var(--colony-color-text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
`;

const NO_HOSTS = `No host measures the connection yet. On a host with a Colony agent, run ${turnOnCommand(null)}.`;

const ms = (v: number | null) => (v === null ? '—' : `${v.toFixed(v < 10 ? 1 : 0)} ms`);

function number(label: string, value: string, small = false) {
  const n = el('div', small ? 'n small' : 'n');
  n.append(el('span', 'l', label), el('span', 'v', value));
  return n;
}

/** The numbers of the last run, with what there is to say about it. */
function lastRun(h: HostView, ctx: ElementContext | null): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (h.at === null) {
    out.push(
      el(
        'p',
        'note',
        h.online
          ? 'Waiting for the first run (it takes about 20 seconds after the agent connects)…'
          : 'The agent is offline, and it has not measured yet.',
      ),
    );
  } else {
    const numbers = el('div', 'numbers');
    numbers.append(
      number('Download', speed(h.down)),
      number('Upload', speed(h.up)),
      number('Ping', ms(h.ping), true),
      number('Jitter', ms(h.jitter), true),
    );
    out.push(numbers);
    const when = ctx?.format ? ctx.format.relative(h.at) : '';
    out.push(
      el('p', 'note', [when, h.server ? `against ${h.server}` : ''].filter(Boolean).join(' ')),
    );
  }
  if (h.error) out.push(el('p', 'note error', `The last run failed: ${h.error}`));
  return out;
}

function chart(hist: History | null, height?: number): HTMLElement {
  if (!hist || hist.x.length < 2) {
    return el('p', 'note', 'History builds up as the host measures (a run every three hours).');
  }
  const c = document.createElement('colony-chart') as HTMLElement & { data: unknown };
  if (height) c.setAttribute('height', String(height));
  c.className = 'chart';
  c.data = {
    x: hist.x,
    series: [
      { label: 'Download', values: hist.down, unit: ' Mbit/s' },
      { label: 'Upload', values: hist.up, unit: ' Mbit/s' },
    ],
  };
  return c;
}

function head(h: HostView) {
  const box = el('div', 'head');
  const dot = document.createElement('colony-status');
  dot.setAttribute('state', !h.online ? 'down' : h.error ? 'degraded' : 'up');
  dot.setAttribute('label', !h.online ? 'offline' : h.error ? 'last run failed' : 'online');
  dot.setAttribute('variant', 'dot');
  box.append(dot, el('span', '', h.name));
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
      style.textContent = CSS;
      this.root.replaceChildren(style, ...this.view());
    });
  }
  protected abstract view(): Node[];

  /** The host to show, or the message to show instead. */
  protected host(h: HostView | null | undefined): HostView | Node {
    if (h) return h;
    return el('p', 'empty', this.options.host ? 'That host is gone.' : NO_HOSTS);
  }
}

class Latest extends Base<{ host: HostView | null }> {
  protected view() {
    if (!this.data) return [el('p', 'empty', 'Loading…')];
    const h = this.host(this.data.host);
    if (h instanceof Node) return [h];
    const pad = el('div', 'pad');
    pad.append(head(h), ...lastRun(h, this.context));
    return [pad];
  }
}

class HistoryChart extends Base<{ host: HostView | null; history: History | null }> {
  protected view() {
    if (!this.data) return [el('p', 'empty', 'Loading…')];
    const h = this.host(this.data.host);
    if (h instanceof Node) return [h];
    const pad = el('div', 'pad');
    pad.append(head(h), chart(this.data.history));
    return [pad];
  }
}

/** On a device page: the last run, then the last 7 days. */
class Device extends Base<{ host: HostView | null; history: History | null; os?: string | null }> {
  protected view() {
    if (!this.data) return [el('p', 'empty', 'Loading…')];
    const h = this.data.host;
    if (!h) {
      return [
        el(
          'p',
          'empty',
          `This device's agent doesn't measure the connection. To turn it on, run on the host ${turnOnCommand(this.data.os ?? null)}.`,
        ),
      ];
    }
    const pad = el('div', 'pad');
    pad.append(
      el('h4', '', 'Last run'),
      ...lastRun(h, this.context),
      el('h4', '', 'Last 7 days'),
      chart(this.data.history, 180),
    );
    return [pad];
  }
}

export function register() {
  customElements.define('colony-speedtest-latest', Latest);
  customElements.define('colony-speedtest-history', HistoryChart);
  customElements.define('colony-speedtest-device', Device);
}
