import type { WidgetElementContext } from '@colony/sdk';
import type { GuestData, ListData, OverviewData } from './backend.ts';
import type { GuestDetail, GuestView, History, HostView, Power, Problem } from './vms.ts';

/**
 * Virtual machines on a board: an overview with a block for each one, a card for each one, and
 * one by itself. A click opens the details, with the buttons to start, shut down and restart.
 * Text goes in through textContent; colors come from design-system tokens.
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

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag: string, attrs: Record<string, string | number>, ...children: Node[]) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  e.append(...children);
  return e;
}
const icon = (d: string) =>
  svg(
    'svg',
    {
      viewBox: '0 0 24 24',
      'aria-hidden': 'true',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 2,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    },
    svg('path', { d }),
  );
const ICON = {
  vm: 'M4 5h16v11H4zM9 20h6M12 16v4',
  container: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  host: 'M4 4h16v7H4zM4 13h16v7H4zM7.5 7.5h.1M7.5 16.5h.1',
};

const CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm);
    --soft: var(--colony-color-text-muted); }
  * { box-sizing: border-box; }
  .pad { container-type: inline-size; height: 100%; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3);
    display: flex; flex-direction: column; gap: var(--colony-space-3); overflow-y: auto; }
  .empty { color: var(--soft); margin: 0; }
  .good { color: var(--colony-color-up); }
  p.warning { color: var(--colony-color-degraded); font-size: var(--colony-text-xs); margin: 0; flex: none; overflow-wrap: anywhere; }
  .cut { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  button { all: unset; box-sizing: border-box; cursor: pointer; }
  button:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; }
  button[disabled] { cursor: default; }

  .running { --c: var(--colony-color-up); }
  .stopped, .unknown { --c: var(--colony-color-unknown); }
  .paused { --c: var(--colony-color-degraded); }
  .error { --c: var(--colony-color-down); }

  .head { display: flex; align-items: baseline; gap: var(--colony-space-2); flex: none; flex-wrap: wrap; }
  .head b { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-2xl, 2rem); font-weight: var(--colony-weight-bold); line-height: 1; font-variant-numeric: tabular-nums; }
  .head span { color: var(--soft); }

  .host { display: flex; flex-direction: column; gap: var(--colony-space-2); flex: none; }
  .host-head { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .host-head svg { flex: none; width: 16px; height: 16px; color: var(--soft); }
  .host-head .title { font-weight: var(--colony-weight-medium); flex: 1; }
  .host-head .off { color: var(--colony-color-down); }
  .host-head .loads { display: flex; gap: var(--colony-space-4); flex: none; width: min(56%, 320px); }
  .host-head .loads > * { flex: 1; }
  @container (max-width: 340px) { .host-head .loads { width: 50%; gap: var(--colony-space-2); } .host-head .load .l { display: none; } }

  .load { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; font-size: var(--colony-text-xs); color: var(--soft); font-variant-numeric: tabular-nums; }
  .load .l { flex: none; width: 3.2em; }
  .load .track { flex: 1; min-width: 12px; height: 6px; border-radius: var(--colony-radius-pill); overflow: hidden;
    background: color-mix(in srgb, var(--colony-color-text) 12%, transparent); }
  .load .fill { display: block; height: 100%; border-radius: inherit; background: var(--m, var(--colony-color-meter, var(--colony-color-accent)));
    transition: width var(--colony-motion-slow) var(--colony-ease); }
  .load .v { flex: none; min-width: 2.9em; text-align: end; }

  .blocks { display: grid; grid-template-columns: repeat(auto-fill, minmax(104px, 1fr)); gap: var(--colony-space-1); }
  .block { display: flex; align-items: center; gap: 6px; min-width: 0; padding: 5px 8px; border-radius: var(--colony-radius);
    border-inline-start: 3px solid var(--c); background: color-mix(in srgb, var(--c) 15%, transparent); font-size: var(--colony-text-xs); }
  .block.stopped, .block.unknown { color: var(--soft); }
  .block:not([disabled]):hover { background: color-mix(in srgb, var(--c) 28%, transparent); }

  .problem { display: flex; gap: var(--colony-space-2); align-items: baseline; flex: none; }
  .problem i { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--colony-color-degraded); }
  .problem.critical i { background: var(--colony-color-down); }
  .problem small { display: block; color: var(--soft); font-size: var(--colony-text-xs); }

  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 176px), 1fr)); gap: var(--colony-space-2); }
  .card { display: flex; flex-direction: column; gap: var(--colony-space-2); min-width: 0; padding: var(--colony-space-3);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius);
    background: linear-gradient(150deg, color-mix(in srgb, var(--c) 16%, transparent), transparent 60%);
    transition: border-color var(--colony-motion-fast) var(--colony-ease); }
  .card:not([disabled]):hover { border-color: var(--c); }
  .card .who { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .card .who > div { min-width: 0; flex: 1; line-height: 1.25; }
  .card .name { font-weight: var(--colony-weight-medium); }
  .disc { flex: none; display: grid; place-items: center; width: 32px; height: 32px; border-radius: var(--colony-radius);
    color: var(--c); background: color-mix(in srgb, var(--c) 18%, transparent); }
  .disc svg { width: 18px; height: 18px; }
  .sub { color: var(--soft); font-size: var(--colony-text-xs); }
  .error .sub.state { color: var(--colony-color-down); }

  .one { height: 100%; width: 100%; display: flex; flex-direction: column; gap: var(--colony-space-2); min-height: 0; }
  .one .who { display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0; flex: none; }
  .one .who > div { min-width: 0; flex: 1; line-height: 1.3; }
  .one .name { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-lg); font-weight: var(--colony-weight-bold); }
  .one .spark { flex: 1; min-height: 0; width: 100%; display: block; }
  .spark .line { fill: none; stroke: var(--colony-color-accent); stroke-width: 1.5; vector-effect: non-scaling-stroke; stroke-linejoin: round; }
  .spark .area { fill: color-mix(in srgb, var(--colony-color-accent) 18%, transparent); }
  .one .loads { display: grid; gap: var(--colony-space-1); flex: none; }
`;

type Ctx = WidgetElementContext | null;

/** A slim bar with its label and value; amber from 90%, red from 97% (memory at 80% is normal). */
function load(label: string, pct: number | null, title: string) {
  const row = el('div', 'load');
  const track = el('span', 'track');
  const p = Math.max(0, Math.min(100, pct ?? 0));
  if (pct !== null) {
    const fill = el('span', 'fill');
    fill.style.width = `${p}%`;
    if (p >= 90) {
      fill.style.setProperty('--m', `var(--colony-color-${p >= 97 ? 'down' : 'degraded'})`);
    }
    track.append(fill);
    row.setAttribute('role', 'meter');
    row.setAttribute('aria-label', title);
    row.setAttribute('aria-valuenow', String(Math.round(p)));
    row.setAttribute('aria-valuemin', '0');
    row.setAttribute('aria-valuemax', '100');
  }
  row.title = title;
  row.append(el('span', 'l', label), track);
  row.append(el('span', 'v', pct === null ? '–' : `${Math.round(p)}%`));
  return row;
}

interface Loaded {
  cpuPct: number | null;
  memBytes: number | null;
  maxMemBytes: number | null;
}
function loads(x: Loaded, cores: number | null, ctx: Ctx) {
  const f = ctx?.format;
  const mem = x.memBytes !== null && x.maxMemBytes ? (x.memBytes / x.maxMemBytes) * 100 : null;
  return [
    load(
      'CPU',
      x.cpuPct,
      x.cpuPct === null
        ? 'CPU use isn’t known'
        : `CPU ${Math.round(x.cpuPct)}%${cores ? ` of ${cores} ${cores === 1 ? 'core' : 'cores'}` : ''}`,
    ),
    load(
      'Mem',
      mem,
      mem === null || !f
        ? 'Memory use isn’t known'
        : `Memory ${f.bytes(x.memBytes!)} of ${f.bytes(x.maxMemBytes!)}`,
    ),
  ];
}

const KIND = { vm: 'Virtual machine', container: 'Container' } as const;

/** "up 19d", "stopped", "running · backing up". */
function stateText(g: GuestView, ctx: Ctx) {
  const up =
    g.state === 'running' && g.uptimeSec !== null && ctx
      ? `up ${ctx.format.duration(g.uptimeSec * 1000)}`
      : g.label;
  return g.busy ? `${up} · ${g.busy}` : up;
}

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D extends { warnings: string[]; sources: Record<string, string> }>
  extends HTMLElement
  implements DetailOwner
{
  #data: D | null = null;
  #context: Ctx = null;
  #queued = false;
  #detail: Detail | null = null;
  readonly #root = this.attachShadow({ mode: 'open' });
  readonly #content = el('div');
  /** Outlives a refresh: the open dialog. */
  readonly #layer = el('div');

  constructor() {
    super();
    this.#content.style.display = 'contents';
    this.#root.append(this.#content, this.#layer);
  }
  get data(): D | null {
    return this.#data;
  }
  set data(v: D | null) {
    this.#data = v;
    this.#queue();
    void this.#detail?.refresh();
  }
  get context(): Ctx {
    return this.#context;
  }
  set context(v: Ctx) {
    this.#context = v;
    this.#queue();
  }
  connectedCallback() {
    this.#queue();
  }
  closed(key: string) {
    this.#detail = null;
    this.#focus(key);
  }
  #focus(key: string) {
    [...this.#content.querySelectorAll<HTMLElement>('[data-key]')]
      .find((e) => e.dataset.key === key)
      ?.focus();
  }
  #queue() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      const style = el('style');
      style.textContent = CSS;
      const focused = (this.#root.activeElement as HTMLElement | null)?.dataset.key;
      const scroll = this.#content.querySelector('.pad')?.scrollTop ?? 0;
      const pad = el('div', 'pad');
      if (this.#data) {
        for (const w of this.#data.warnings) {
          const p = el('p', 'warning', w);
          p.setAttribute('role', 'status');
          pad.append(p);
        }
        pad.append(...this.view(this.#data));
      }
      this.#content.replaceChildren(style, pad);
      if (scroll) pad.scrollTop = scroll;
      if (focused) this.#focus(focused);
    });
  }
  protected abstract view(d: D): Node[];

  /** A button that opens the details; signed-out visitors of a public board have none. */
  protected opener(g: GuestView, cls: string) {
    const b = el('button', cls);
    b.type = 'button';
    b.dataset.key = `${g.via}/${g.id}`;
    b.title = `${g.name} (${g.number}) · ${stateText(g, this.context)}`;
    if (this.context?.load) {
      b.setAttribute('aria-haspopup', 'dialog');
      b.addEventListener('click', () => {
        this.#detail ??= new Detail(this.#layer, this, g);
      });
    } else b.disabled = true;
    return b;
  }

  /** Servers with what is on them, in order; the server's own line when it is known. */
  protected byHost(hosts: HostView[], guests: GuestView[], body: (list: GuestView[]) => Node) {
    const many = Object.keys(this.#data?.sources ?? {}).length > 1;
    return hosts.map((h) => {
      const on = guests.filter((g) => g.via === h.via && g.host === h.name);
      const box = el('section', 'host');
      const head = el('div', 'host-head');
      head.append(icon(ICON.host));
      const title = el('span', 'title cut', h.name);
      title.title = many ? `${h.name} · ${this.#data!.sources[h.via]}` : h.name;
      head.append(title);
      if (!h.online) head.append(el('span', 'off', 'offline'));
      else if (h.maxMemBytes !== null) {
        const l = el('div', 'loads');
        l.append(...loads(h, h.cores, this.context));
        head.append(l);
      }
      box.append(head);
      if (on.length) box.append(body(on));
      return box;
    });
  }
}

class Overview extends Base<OverviewData> {
  protected view(d: OverviewData) {
    const running = d.guests.filter((g) => g.state === 'running').length;
    const head = el('div', 'head');
    head.append(el('b', '', String(running)), el('span', '', `of ${d.guests.length} running`));
    if (!d.guests.length) {
      return [
        ...d.problems.map(problem),
        el('p', 'empty', 'There are no virtual machines here yet.'),
        ...this.byHost(d.hosts, [], () => el('div')),
      ];
    }
    return [
      head,
      ...(d.problems.length
        ? d.problems.map(problem)
        : [el('p', 'empty good', 'Nothing needs attention.')]),
      ...this.byHost(d.hosts, d.guests, (list) => {
        const blocks = el('div', 'blocks');
        for (const g of list) {
          const b = this.opener(g, `block ${g.state}`);
          b.append(el('span', 'cut', g.name));
          b.setAttribute('aria-label', `${g.name}, ${stateText(g, this.context)}`);
          blocks.append(b);
        }
        return blocks;
      }),
    ];
  }
}

function problem(p: Problem) {
  const row = el('div', `problem ${p.severity}`);
  const words = el('div', '', p.title);
  if (p.detail) words.append(el('small', '', p.detail));
  row.append(el('i'), words);
  return row;
}

class List extends Base<ListData> {
  protected view(d: ListData) {
    if (!d.guests.length) {
      return [
        el(
          'p',
          'empty',
          d.hidden ? 'None of them is running.' : 'There are no virtual machines here yet.',
        ),
      ];
    }
    const cards = (list: GuestView[]) => {
      const grid = el('div', 'cards');
      for (const g of list) {
        const c = this.opener(g, `card ${g.state}`);
        const who = el('div', 'who');
        const disc = el('span', 'disc');
        disc.append(icon(ICON[g.kind]));
        const words = el('div');
        words.append(
          el('div', 'name cut', g.name),
          el('div', 'sub state cut', stateText(g, this.context)),
        );
        who.append(disc, words);
        c.append(who, ...loads(g, g.cpus, this.context));
        grid.append(c);
      }
      return grid;
    };
    const used = d.hosts.filter((h) => d.guests.some((g) => g.via === h.via && g.host === h.name));
    return this.byHost(used, d.guests, cards);
  }
}

/** Processor use over the last hour; the top edge is all the processors it has. */
function spark(h: History) {
  const pts = h.x.flatMap((x, i) => (h.cpu[i] == null ? [] : [[x, h.cpu[i]!] as const]));
  if (pts.length < 2) return null;
  const [from, to] = [pts[0]![0], pts.at(-1)![0]];
  const xy = pts.map(
    ([x, v]) => `${(((x - from) / (to - from)) * 100).toFixed(2)} ${(39 - v * 0.38).toFixed(2)}`,
  );
  const s = svg(
    'svg',
    { class: 'spark', viewBox: '0 0 100 40', preserveAspectRatio: 'none', role: 'img' },
    svg('path', { class: 'area', d: `M${xy.join('L')}L100 40L0 40Z` }),
    svg('path', { class: 'line', d: `M${xy.join('L')}` }),
  );
  s.setAttribute('aria-label', 'CPU use over the last hour, from 0 to 100%');
  return s;
}

class One extends Base<GuestData> {
  protected view(d: GuestData) {
    const g = d.guest;
    if (!g) {
      return [
        el(
          'p',
          'empty',
          d.wanted
            ? `There is no virtual machine ${d.wanted} any more.`
            : 'Choose a virtual machine in this widget’s settings.',
        ),
      ];
    }
    const box = this.opener(g, `one ${g.state}`);
    const who = el('div', 'who');
    const disc = el('span', 'disc');
    disc.append(icon(ICON[g.kind]));
    const words = el('div');
    words.append(
      el('div', 'name cut', g.name),
      el('div', 'sub state cut', `${stateText(g, this.context)} · ${g.host}`),
    );
    who.append(disc, words);
    const bars = el('div', 'loads');
    bars.append(...loads(g, g.cpus, this.context));
    const line = g.state === 'running' && d.history ? spark(d.history) : null;
    box.append(who, ...(line ? [line] : []), bars);
    return [box];
  }
}

// ── Details ────────────────────────────────────────────────────────────────────────────────

const DETAIL_CSS = `
  .detail { display: flex; flex-direction: column; gap: var(--colony-space-4); font-size: var(--colony-text-sm); }
  .detail .top { display: flex; align-items: center; flex-wrap: wrap; gap: var(--colony-space-2) var(--colony-space-3); }
  .detail .grow { flex: 1; }
  .detail .muted { color: var(--colony-color-text-muted); }
  .detail .ask { display: flex; align-items: center; flex-wrap: wrap; gap: var(--colony-space-3); padding: var(--colony-space-3);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); background: var(--colony-color-surface-raised); }
  .detail .ask p { margin: 0; flex: 1 1 16rem; }
  .detail p { margin: 0; }
  .detail .bad { color: var(--colony-color-down); }
  .detail dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr)); gap: var(--colony-space-2) var(--colony-space-5); margin: 0; }
  .detail dl > div { display: grid; grid-template-columns: 8rem minmax(0, 1fr); gap: var(--colony-space-3); }
  .detail dt { color: var(--colony-color-text-muted); }
  .detail dd { margin: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
  .detail .charts { display: grid; gap: var(--colony-space-5); grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr)); }
  .detail .charts > * { min-width: 0; }
  .detail h3 { margin: 0; font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .detail a { color: var(--colony-color-accent-text, var(--colony-color-accent)); }
  .detail [hidden] { display: none; }
  .group button[hidden] { display: none; }
  .group { display: inline-flex; border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); overflow: hidden; align-self: flex-start; }
  .group button { all: unset; cursor: pointer; padding: var(--colony-space-1) var(--colony-space-3); font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
  .group button + button { border-inline-start: 1px solid var(--colony-color-border); }
  .group button[aria-pressed='true'] { background: var(--colony-color-surface-raised); color: var(--colony-color-text); }
  .group button:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: -2px; }
`;

const RANGES = [
  ['1h', 'Last hour'],
  ['24h', 'Last 24 hours'],
  ['7d', 'Last 7 days'],
] as const;

const LABEL: Record<Power, string> = { start: 'Start', shutdown: 'Shut down', restart: 'Restart' };

function question(what: Power, g: GuestView) {
  if (what === 'start') return `Start ${g.name}?`;
  const stops =
    what === 'restart'
      ? 'It shuts down and starts again. What runs on it is away meanwhile.'
      : 'The system on it is asked to shut down. What runs on it stops until you start it again.';
  return `${LABEL[what]} ${g.name}? ${stops}`;
}

/** What <colony-chart> takes as `data` (web/src/design-system/components/chart.ts). */
type Chart = HTMLElement & {
  data: {
    x: number[];
    series: { label: string; values: (number | null)[]; fill?: boolean }[];
    max?: number;
    zero?: boolean;
    format?: (v: number) => string;
  };
};

interface DetailOwner {
  context: Ctx;
  closed(key: string): void;
}

/** One guest in a dialog, asked for again whenever the widget behind it gets data. */
class Detail {
  readonly #owner: DetailOwner;
  readonly #modal: HTMLElement;
  readonly #top = el('div', 'top');
  readonly #ask = el('div', 'ask');
  readonly #message = el('p');
  readonly #facts = el('dl');
  readonly #empty = el('p', 'muted', 'Loading…');
  readonly #charts = el('div', 'charts');
  readonly #ranges = el('div', 'group');
  readonly #cpu = make('colony-chart', { height: '160', role: 'img' }) as Chart;
  readonly #mem = make('colony-chart', { height: '160', role: 'img' }) as Chart;
  readonly #memAbout = el('p', 'muted');
  #guest: GuestView;
  #data: GuestDetail | null = null;
  #range = '24h';
  #asked = 0;
  #busy = false;

  constructor(layer: HTMLElement, owner: DetailOwner, g: GuestView) {
    this.#owner = owner;
    this.#guest = g;
    this.#modal = make('colony-modal', { heading: g.name, width: '860px' });
    this.#message.setAttribute('role', 'status');
    this.#message.hidden = this.#ask.hidden = this.#charts.hidden = true;

    const group = this.#ranges;
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Time shown');
    for (const [id, text] of RANGES) {
      const b = el('button', '', text);
      b.type = 'button';
      b.dataset.range = id;
      b.setAttribute('aria-pressed', String(id === this.#range));
      b.addEventListener('click', () => {
        this.#range = id;
        for (const o of group.children) o.setAttribute('aria-pressed', String(o === b));
        void this.refresh();
      });
      group.append(b);
    }
    const chart = (title: string, about: HTMLElement, node: HTMLElement) => {
      const s = el('section');
      node.setAttribute('aria-label', title);
      s.append(el('h3', '', title), about, node);
      return s;
    };
    this.#charts.append(
      chart(
        'CPU',
        el(
          'p',
          'muted',
          `100% is ${g.cpus === 1 ? 'its one processor' : `all ${g.cpus ?? 'its'} processors`} fully busy.`,
        ),
        this.#cpu,
      ),
      chart('Memory', this.#memAbout, this.#mem),
    );

    const style = el('style');
    style.textContent = DETAIL_CSS;
    const body = el('div', 'detail');
    body.append(this.#top, this.#ask, this.#message, this.#facts, group, this.#empty, this.#charts);
    this.#modal.append(style, body);
    this.#modal.addEventListener('colony-close', () => {
      this.#asked++;
      this.#modal.remove();
      owner.closed(`${g.via}/${g.id}`);
    });
    this.#draw();
    layer.append(this.#modal);
    this.#modal.setAttribute('open', '');
    void this.refresh();
  }

  async refresh() {
    const mine = ++this.#asked;
    const { via, id } = this.#guest;
    try {
      const d = await this.#owner.context?.load?.<GuestDetail | null>({
        vm: id,
        via: String(via),
        range: this.#range,
      });
      if (mine !== this.#asked) return; // closed, or another range picked meanwhile
      if (!d) {
        this.#say(`${this.#guest.name} is no longer there.`, false);
        return;
      }
      this.#data = d;
      this.#guest = d.guest;
      this.#draw();
    } catch (e) {
      if (mine === this.#asked) {
        this.#empty.hidden = true;
        this.#say(`Couldn’t load the details: ${(e as Error).message}`, false);
      }
    }
  }

  #say(text: string, ok: boolean) {
    this.#message.textContent = text;
    this.#message.className = ok ? '' : 'bad';
    this.#message.hidden = !text;
  }

  #buttons(): HTMLElement[] {
    const ctx = this.#owner.context;
    const g = this.#guest;
    if (!ctx?.runAction || ctx.readOnly || g.busy) return [];
    const offered: Power[] =
      g.state === 'stopped' ? ['start'] : g.state === 'running' ? ['restart', 'shutdown'] : [];
    return offered.map((what) => {
      const b = make(
        'colony-button',
        {
          size: 'sm',
          variant: what === 'shutdown' ? 'danger' : 'ghost',
          ...(this.#busy ? { disabled: '' } : {}),
        },
        LABEL[what],
      );
      b.addEventListener('click', () => {
        if (!this.#busy) this.#confirm(what);
      });
      return b;
    });
  }

  /** Asked here rather than by the shell, which can only name the server it is on. */
  #confirm(what: Power) {
    const g = this.#guest;
    const yes = make(
      'colony-button',
      { size: 'sm', variant: what === 'shutdown' ? 'danger' : 'primary' },
      LABEL[what],
    );
    const no = make('colony-button', { size: 'sm', variant: 'ghost' }, 'Cancel');
    no.addEventListener('click', () => (this.#ask.hidden = true));
    yes.addEventListener('click', () => {
      this.#ask.hidden = true;
      void this.#run(what, g);
    });
    this.#ask.replaceChildren(el('p', '', question(what, g)), yes, no);
    this.#ask.hidden = false;
    this.#say('', true);
    no.focus();
  }

  async #run(what: Power, g: GuestView) {
    if (this.#busy) return;
    this.#busy = true;
    this.#say(`${LABEL[what]}: waiting for ${this.#data?.platform ?? 'the server'}…`, true);
    this.#draw();
    try {
      const r = await this.#owner.context!.runAction!(`vms.${what}`, `integration:${g.via}`, {
        vm: g.id,
        name: g.name,
      });
      this.#say(r.message ?? 'Done.', true);
    } catch (e) {
      this.#say((e as Error).message, false);
    } finally {
      this.#busy = false;
      this.#draw();
      void this.refresh();
    }
  }

  #draw() {
    const g = this.#guest;
    const d = this.#data;
    const f = this.#owner.context?.format;
    const state =
      g.state === 'running'
        ? 'up'
        : g.state === 'paused'
          ? 'degraded'
          : g.state === 'error'
            ? 'down'
            : 'unknown';
    this.#top.replaceChildren(
      make('colony-status', { state, label: g.label, variant: 'pill' }),
      el(
        'span',
        'muted',
        [
          g.busy,
          g.uptimeSec !== null && f ? `up ${f.duration(g.uptimeSec * 1000)}` : null,
          `on ${g.host}`,
        ]
          .filter(Boolean)
          .join(' · '),
      ),
      el('span', 'grow'),
      ...this.#buttons(),
    );

    const used = g.memBytes !== null && f ? f.bytes(g.memBytes) : null;
    const total = g.maxMemBytes !== null && f ? f.bytes(g.maxMemBytes) : null;
    const snaps = d?.snapshots;
    const rows: [string, string | null][] = [
      ['Kind', d?.platform === 'ESXi' ? KIND[g.kind] : `${KIND[g.kind]} ${g.number}`],
      ['System', d?.os ?? null],
      ['Address', d?.addresses.join(', ') || null],
      ['Processors', g.cpus === null ? null : String(g.cpus)],
      ['Memory', used && total ? `${used} of ${total}` : total],
      [
        'Starts with server',
        d?.startsWithHost === null || !d ? null : d.startsWithHost ? 'Yes' : 'No',
      ],
      [
        'Snapshots',
        !snaps
          ? null
          : !snaps.count
            ? 'None'
            : `${snaps.count}${snaps.latest && f ? `, the latest ${f.relative(snaps.latest)}` : ''}`,
      ],
      ['Tags', g.tags.join(', ') || null],
    ];
    const facts = rows
      .filter(([, v]) => v)
      .map(([k, v]) => {
        const row = el('div');
        row.append(el('dt', '', k), el('dd', '', v!));
        return row;
      });
    if (d) {
      const row = el('div');
      const a = el('a', '', `Open in ${d.platform}`);
      a.href = d.link;
      a.target = '_blank';
      a.rel = 'noreferrer';
      const dd = el('dd');
      dd.append(a);
      row.append(el('dt', '', 'Console, settings'), dd);
      facts.push(row);
    }
    this.#facts.replaceChildren(...facts);

    for (const b of this.#ranges.querySelectorAll('button'))
      b.hidden = !!d && !d.ranges.includes(b.dataset.range!);
    const h = d?.history;
    const enough = !!h && !!f && h.x.length > 1;
    this.#charts.hidden = !enough;
    this.#empty.hidden = enough;
    this.#empty.textContent = d ? `${d.platform} has no history for it.` : 'Loading…';
    if (!h || !f || !enough) return;
    this.#cpu.data = {
      x: h.x,
      series: [{ label: 'CPU', values: h.cpu, fill: true }],
      max: 100,
      format: (v) => `${Number(v.toFixed(1))}%`,
    };
    this.#memAbout.textContent = total
      ? `${d.platform === 'ESXi' ? 'Memory (RAM) in active use, as ESXi estimates it.' : 'Memory (RAM) in use.'} The top is all it has: ${total}.`
      : 'Memory (RAM) in use.';
    this.#mem.data = {
      x: h.x,
      series: [{ label: 'Memory', values: h.mem, fill: true }],
      ...(g.maxMemBytes ? { max: g.maxMemBytes } : { zero: true }),
      format: (v) => f.bytes(v),
    };
  }
}

export function register() {
  customElements.define('colony-vms-overview', Overview);
  customElements.define('colony-vms-list', List);
  customElements.define('colony-vms-guest', One);
}
