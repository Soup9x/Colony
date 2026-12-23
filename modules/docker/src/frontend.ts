import type { DeviceSectionContext, ElementContext, Format } from '@colony/sdk';
import type { ContainerDetail, ContainerView, HostView, Totals } from './docker.ts';

/**
 * Docker in the browser: a summary stat, a host card, the Containers page and a device
 * section; a container opens in a dialog with its details and history. Built from design-system elements and tokens; text goes in through textContent.
 * Start/stop/restart go through context.runAction, which asks for confirmation first; the
 * buttons only show for admins, on hosts that allow actions.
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

const badge = (text: string, tone = 'neutral') => make('colony-badge', { tone }, text);

const CSS = `
  :host { display: block; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  .muted { color: var(--colony-color-text-muted); }
  .faint { color: var(--colony-color-text-faint); font-size: var(--colony-text-xs); }
  .empty { color: var(--colony-color-text-muted); padding: var(--colony-space-3) 0; }
  .note { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); margin: var(--colony-space-1) 0; }
  .note.error { color: var(--colony-color-down); }
  .rows { display: flex; flex-direction: column; }
  .row { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: var(--colony-space-2);
    align-items: center; padding: var(--colony-space-1) 0; border-bottom: 1px solid var(--colony-color-border); }
  .row:last-child { border-bottom: none; }
  .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .name small { color: var(--colony-color-text-muted); margin-inline-start: var(--colony-space-1); }
  .nums { font-variant-numeric: tabular-nums; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); white-space: nowrap; }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th { text-align: start; font-weight: var(--colony-weight-medium); color: var(--colony-color-text-muted);
    font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em; }
  th, td { padding: var(--colony-space-2) var(--colony-space-3); border-bottom: 1px solid var(--colony-color-border); vertical-align: middle; }
  tbody tr:last-child td { border-bottom: none; }
  tbody tr { transition: background var(--colony-motion-fast) var(--colony-ease); }
  tbody tr:hover { background: var(--colony-color-surface-raised); }
  td.end, th.end { text-align: end; }
  td.state { width: 1%; white-space: nowrap; }
  td.image { color: var(--colony-color-text-muted); max-width: 22ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  td.acts { white-space: nowrap; text-align: end; width: 1%; }
  td.acts colony-button + colony-button { margin-inline-start: var(--colony-space-1); }
  tr.opens { cursor: pointer; }
  button.link { all: unset; cursor: pointer; font-weight: var(--colony-weight-medium); }
  tr.opens:hover button.link { text-decoration: underline; }
  button.link:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; border-radius: var(--colony-radius); }
  .ctitle { font-weight: var(--colony-weight-medium); }
  .scroll { overflow-x: auto; }
  td.meter { min-width: 12ch; width: 18%; }
  .mini { display: flex; align-items: center; gap: var(--colony-space-2); }
  .mini .track { flex: 1; height: 6px; min-width: 3ch; border-radius: var(--colony-radius-pill);
    background: var(--colony-color-surface-raised); overflow: hidden; }
  .mini .fill { height: 100%; border-radius: inherit; background: var(--c, var(--colony-color-meter, var(--colony-color-accent)));
    transition: width var(--colony-motion-slow) var(--colony-ease); }
  .mini .v { min-width: 6ch; text-align: end; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); white-space: nowrap; }
  @media (max-width: 720px) { .wide { display: none; } }
`;

function stateOf(c: ContainerView): { state: string; label: string } {
  if (c.state === 'running') {
    if (c.health === 'unhealthy') return { state: 'down', label: 'unhealthy' };
    if (c.health === 'starting') return { state: 'degraded', label: 'starting' };
    return { state: 'up', label: c.health === 'healthy' ? 'healthy' : 'running' };
  }
  if (c.state === 'restarting' || c.state === 'paused')
    return { state: 'degraded', label: c.state };
  if (c.state === 'dead') return { state: 'down', label: 'dead' };
  return { state: 'unknown', label: c.state };
}

function dot(c: ContainerView) {
  const s = stateOf(c);
  return make('colony-status', { state: s.state, label: s.label, variant: 'dot' });
}

/** "up 3h 2m" for running containers, Docker's own status otherwise. */
function uptime(c: ContainerView, f: Format | undefined) {
  if (c.state === 'running' && c.startedAt && f) {
    return `up ${f.duration(Math.max(0, Date.now() - Date.parse(c.startedAt)))}`;
  }
  return c.status;
}

/**
 * A slim bar and its value (like Beszel). CPU is of one core (Docker's own figure, so 150%
 * is one and a half cores; the bar is full from one core up); memory is of the container's
 * limit, which is the host's memory unless one is set.
 */
function miniBar(percent: number | undefined, text: string, title: string, levels = true) {
  const wrap = el('div', 'mini');
  if (percent === undefined) return wrap;
  const p = Math.max(0, Math.min(100, percent));
  const track = el('div', 'track');
  const fill = el('div', 'fill');
  fill.style.width = `${p}%`;
  fill.style.setProperty(
    '--c',
    !levels
      ? 'var(--colony-color-meter, var(--colony-color-accent))'
      : p >= 95
        ? 'var(--colony-color-down)'
        : p >= 80
          ? 'var(--colony-color-degraded)'
          : 'var(--colony-color-meter, var(--colony-color-accent))',
  );
  track.append(fill);
  wrap.title = title;
  wrap.setAttribute('role', 'meter');
  wrap.setAttribute('aria-label', title);
  wrap.setAttribute('aria-valuenow', String(Math.round(p)));
  wrap.setAttribute('aria-valuemin', '0');
  wrap.setAttribute('aria-valuemax', '100');
  wrap.append(track, el('span', 'v', text));
  return wrap;
}

const cpu = (c: ContainerView) =>
  miniBar(
    c.cpuPercent,
    c.cpuPercent === undefined ? '' : `${c.cpuPercent.toFixed(1)}%`,
    c.cpuPercent === undefined ? '' : `CPU ${c.cpuPercent.toFixed(1)}% of one core`,
  );
const mem = (c: ContainerView, f: Format | undefined) => {
  if (c.memBytes === undefined || !f) return miniBar(undefined, '', '');
  const of = c.memLimit ? (c.memBytes / c.memLimit) * 100 : undefined;
  return miniBar(
    of ?? 0,
    f.bytes(c.memBytes),
    `Memory ${f.bytes(c.memBytes)}${c.memLimit ? ` of ${f.bytes(c.memLimit)}` : ''}`,
  );
};

function ports(c: ContainerView) {
  return (c.ports ?? [])
    .filter((p) => p.public)
    .map((p) => `${p.public}→${p.private}${p.type === 'tcp' ? '' : `/${p.type}`}`)
    .join(', ');
}

/** Which actions a container offers: Start when it's stopped, Restart and Stop when running. */
function actionsFor(c: ContainerView): ('start' | 'stop' | 'restart')[] {
  if (c.state === 'running' || c.state === 'restarting' || c.state === 'paused')
    return ['restart', 'stop'];
  if (c.state === 'removing' || c.state === 'dead') return [];
  return ['start'];
}

const LABEL = { start: 'Start', stop: 'Stop', restart: 'Restart' } as const;

function cellOf(node: Node, cls: string) {
  const td = el('td', cls);
  td.append(node);
  return td;
}

/**
 * Disk: what the container wrote to its own layer, as a bar against the host's biggest
 * container (so the ones filling the disk stand out); the image and volumes aren't in it.
 */
const disk = (c: ContainerView, biggest: number, f: Format | undefined) => {
  if (c.diskBytes === undefined || !f) return miniBar(undefined, '', '');
  return miniBar(
    biggest > 0 ? (c.diskBytes / biggest) * 100 : 0,
    f.bytes(c.diskBytes),
    `Disk: ${f.bytes(c.diskBytes)} written by the container` +
      (c.imageBytes !== undefined ? `, plus its image (${f.bytes(c.imageBytes)}, shared)` : '') +
      '. Volumes not included. Measured every 10 minutes.',
    false,
  );
};

/** The buttons for what a container offers; nothing when the viewer or the host doesn't allow it. */
function actionButtons(
  host: HostView,
  c: ContainerView,
  ctx: ElementContext | null,
  onDone: (msg: string, ok: boolean) => void,
): HTMLElement[] {
  if (!ctx?.runAction || ctx.readOnly || !host.canAct) return [];
  const run = ctx.runAction;
  return actionsFor(c).map((a) => {
    const b = make(
      'colony-button',
      { size: 'sm', variant: a === 'stop' ? 'danger' : 'ghost', label: `${LABEL[a]} ${c.name}` },
      LABEL[a],
    );
    b.addEventListener('click', () => {
      b.setAttribute('loading', '');
      run(`docker.${a}`, c.target).then(
        (r) => {
          b.removeAttribute('loading');
          if (r.status !== 'cancelled') onDone(r.message ?? 'Done.', true);
        },
        (e: Error) => {
          b.removeAttribute('loading');
          onDone(e.message, false);
        },
      );
    });
    return b;
  });
}

/** A host's containers as a table, with action buttons when allowed; a row opens its details. */
function containerTable(
  host: HostView,
  list: ContainerView[],
  ctx: ElementContext | null,
  onDone: (msg: string, ok: boolean) => void,
  open: (c: ContainerView) => void,
) {
  if (!list.length) return el('p', 'empty', 'No containers match.');
  const canAct = Boolean(ctx?.runAction) && !ctx?.readOnly && host.canAct;
  const sized = list.some((c) => c.diskBytes !== undefined);
  const biggest = Math.max(0, ...list.map((c) => c.diskBytes ?? 0));
  const table = el('table');
  const head = el('tr');
  for (const [label, cls] of [
    ['', ''],
    ['Container', ''],
    ['Image', 'wide'],
    ['Status', ''],
    ['CPU', ''],
    ['Memory', ''],
    ...(sized ? [['Disk', 'wide']] : []),
    ['Ports', 'wide'],
    ...(canAct ? [['', '']] : []),
  ] as [string, string][]) {
    const th = el('th', cls, label);
    th.scope = 'col';
    head.append(th);
  }
  const thead = el('thead');
  thead.append(head);
  const body = el('tbody');
  for (const c of list) {
    const tr = el('tr', 'opens');
    tr.addEventListener('click', (e) => {
      if (!(e.target as Element).closest('colony-button')) open(c);
    });
    const st = el('td', 'state');
    st.append(dot(c));
    const name = el('td');
    // A real button for the keyboard; its click reaches the row.
    const link = el('button', 'link', c.name);
    link.type = 'button';
    link.title = 'Show details';
    link.dataset.key = c.target;
    name.append(link);
    if (c.project)
      name.append(el('div', 'faint', `${c.project}${c.service ? ` / ${c.service}` : ''}`));
    const image = el('td', 'image wide', c.image);
    image.title = c.image;
    tr.append(
      st,
      name,
      image,
      el('td', 'muted', uptime(c, ctx?.format)),
      cellOf(cpu(c), 'meter'),
      cellOf(mem(c, ctx?.format), 'meter'),
      ...(sized ? [cellOf(disk(c, biggest, ctx?.format), 'meter wide')] : []),
      el('td', 'wide muted', ports(c)),
    );
    if (canAct) {
      const acts = el('td', 'acts');
      acts.append(...actionButtons(host, c, ctx, onDone));
      tr.append(acts);
    }
    body.append(tr);
  }
  table.append(thead, body);
  const wrap = el('div', 'scroll');
  wrap.append(table);
  return wrap;
}

/** Notes under a host's name: offline, stale, read-only, errors. */
function hostNotes(h: HostView, f: Format | undefined): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (!h.available) out.push(el('p', 'note', h.reason ?? "Docker isn't available on this host."));
  if (h.error) out.push(el('p', 'note error', `Docker answered with an error: ${h.error}`));
  if (!h.online)
    out.push(
      el(
        'p',
        'note',
        `The agent is offline${h.at && f ? `; showing what it reported ${f.relative(h.at)}` : ''}.`,
      ),
    );
  else if (h.stale && h.at && f) out.push(el('p', 'note', `Last report ${f.relative(h.at)}.`));
  else if (!h.at) out.push(el('p', 'note', 'Waiting for the first report from this host…'));
  if (h.truncated) out.push(el('p', 'note', 'Showing the first 500 containers.'));
  return out;
}

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D> extends HTMLElement {
  #data: D | null = null;
  #options: Record<string, unknown> = {};
  #context: ElementContext | null = null;
  #size = '2x2';
  #queued = false;
  protected readonly root = this.attachShadow({ mode: 'open' });
  readonly #content = el('div');
  /** Holds what must outlive a refresh (an open dialog). */
  protected readonly layer = el('div');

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
  get size() {
    return this.#size;
  }
  protected cells() {
    const [w = 2, h = 2] = this.#size.split('x').map(Number);
    return { w, h };
  }
  set size(v: string) {
    this.#size = v || '2x2';
    this.queue();
  }
  constructor() {
    super();
    this.#content.style.display = 'contents';
    this.root.append(this.#content, this.layer);
  }
  connectedCallback() {
    this.queue();
  }
  /** Focus the control marked with this data-key, if it's shown. */
  protected focusKey(key: string) {
    [...this.#content.querySelectorAll<HTMLElement>('[data-key]')]
      .find((e) => e.dataset.key === key)
      ?.focus();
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
      this.#content.replaceChildren(style, ...this.view());
      if (focused) this.focusKey(focused);
    });
  }
  protected css() {
    return '';
  }
  protected abstract view(): Node[];
}

const RANGES = [
  ['1h', 'Last hour'],
  ['24h', 'Last 24 hours'],
  ['7d', 'Last 7 days'],
] as const;

const DETAIL_CSS = `
  .detail { display: flex; flex-direction: column; gap: var(--colony-space-4); }
  .detail .top, .detail .tools { display: flex; align-items: center; gap: var(--colony-space-2) var(--colony-space-3); flex-wrap: wrap; }
  .detail .grow { flex: 1; }
  .detail dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr));
    gap: var(--colony-space-2) var(--colony-space-5); margin: 0; }
  .detail dl > div { display: grid; grid-template-columns: 8rem minmax(0, 1fr); gap: var(--colony-space-3); }
  .detail dt { color: var(--colony-color-text-muted); }
  .detail dd { margin: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
  .detail .charts { display: grid; gap: var(--colony-space-5); grid-template-columns: repeat(auto-fit, minmax(min(100%, 24rem), 1fr)); }
  .detail .chart { min-width: 0; }
  .detail .chart:nth-child(3) { grid-column: 1 / -1; }
  .detail > :empty { display: none; }
  .detail .chart-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--colony-space-3); }
  .detail h3 { margin: 0; font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .detail .now { font-variant-numeric: tabular-nums; }
  .group { display: inline-flex; border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); overflow: hidden; }
  .group button { all: unset; cursor: pointer; padding: var(--colony-space-1) var(--colony-space-3); font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
  .group button + button { border-inline-start: 1px solid var(--colony-color-border); }
  .group button[aria-pressed='true'] { background: var(--colony-color-surface-raised); color: var(--colony-color-text); }
  .group button:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: -2px; }
`;

/** What <colony-chart> takes as `data` (web/src/design-system/components/chart.ts). */
interface ChartData {
  x: number[];
  series: { label: string; values: (number | null)[]; fill?: boolean }[];
  max?: number;
  zero?: boolean;
  binary?: boolean;
  format?: (v: number) => string;
}

/** A chart under a title, the reading now and a sentence on what it shows. Kept and updated. */
class ChartBlock {
  readonly node = el('section', 'chart');
  readonly #now = el('span', 'now');
  readonly #about = el('p', 'note');
  readonly #chart = make('colony-chart', { height: '180', role: 'img' }) as HTMLElement & {
    data: ChartData;
  };
  readonly #title: string;
  constructor(title: string) {
    this.#title = title;
    const head = el('div', 'chart-head');
    head.append(el('h3', '', title), this.#now);
    this.node.append(head, this.#about, this.#chart);
  }
  set(now: string, about: string, data: ChartData) {
    this.#now.textContent = now;
    this.#about.textContent = about;
    this.#chart.setAttribute('aria-label', `${this.#title}: ${now}. ${about}`);
    this.#chart.data = data;
  }
}

/** A row of buttons of which one is on. */
function choice(
  label: string,
  options: readonly (readonly [string, string])[],
  value: string,
  pick: (v: string) => void,
) {
  const g = el('div', 'group');
  g.setAttribute('role', 'group');
  g.setAttribute('aria-label', label);
  const buttons = options.map(([id, text]) => {
    const b = el('button', '', text);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(id === value));
    b.addEventListener('click', () => {
      for (const o of buttons) o.setAttribute('aria-pressed', String(o === b));
      pick(id);
    });
    return b;
  });
  g.append(...buttons);
  return g;
}

/** What a container's details need from the element that opens them. */
interface DetailHost {
  context: ElementContext | null;
  /** The host as last reported. */
  find(agentId: string): HostView | null;
  /** An action changed something. */
  changed(): void;
  closed(target: string): void;
}

/**
 * One container: its state, facts, and CPU, memory and network over time. Refreshed whenever
 * the element behind it gets data.
 */
class Detail {
  readonly target: string;
  readonly #agentId: string;
  readonly #name: string;
  readonly #owner: DetailHost;
  readonly #modal: HTMLElement;
  readonly #top = el('div', 'top');
  readonly #notes = el('div');
  readonly #facts = el('dl');
  readonly #message = el('p', 'note');
  readonly #empty = el('p', 'empty', 'Loading…');
  readonly #charts = el('div', 'charts');
  readonly #cpu = new ChartBlock('CPU');
  readonly #mem = new ChartBlock('Memory');
  readonly #net = new ChartBlock('Network');
  #range = '24h';
  /** Charts up to all the container may use, or zoomed in to what it does use. */
  #scale = 'total';
  #data: ContainerDetail | null = null;
  #asked = 0;

  constructor(layer: HTMLElement, owner: DetailHost, host: HostView, c: ContainerView) {
    this.target = c.target;
    this.#agentId = host.agentId;
    this.#name = c.name;
    this.#owner = owner;
    this.#modal = make('colony-modal', { heading: c.name, width: '960px' });
    this.#message.setAttribute('role', 'status');
    const tools = el('div', 'tools');
    tools.append(
      choice('Time shown', RANGES, this.#range, (v) => {
        this.#range = v;
        this.#data = null;
        this.#draw();
        void this.refresh();
      }),
      el('span', 'grow'),
      choice(
        'Graph scale',
        [
          ['total', 'Full scale'],
          ['fit', 'Zoom to usage'],
        ],
        this.#scale,
        (v) => {
          this.#scale = v;
          this.#draw();
        },
      ),
    );
    const style = el('style');
    style.textContent = DETAIL_CSS;
    const body = el('div', 'detail');
    body.append(
      this.#top,
      this.#message,
      this.#notes,
      this.#facts,
      tools,
      this.#empty,
      this.#charts,
    );
    this.#modal.append(style, body);
    this.#modal.addEventListener('colony-close', () => {
      this.#asked++;
      this.#modal.remove();
      owner.closed(this.target);
    });
    this.#show(host, c);
    this.#draw();
    layer.append(this.#modal);
    this.#modal.setAttribute('open', '');
    void this.refresh();
  }

  async refresh() {
    const mine = ++this.#asked;
    const ctx = this.#owner.context as DeviceSectionContext | null;
    const host = this.#owner.find(this.#agentId);
    if (host) this.#show(host, host.containers.find((c) => c.target === this.target) ?? null);
    try {
      const d = await ctx?.load<ContainerDetail | null>({
        container: this.target,
        range: this.#range,
      });
      if (mine !== this.#asked) return; // closed, or another range picked meanwhile
      this.#data = d ?? null;
      this.#draw(d ? '' : 'There is no history for this container.');
    } catch (e) {
      if (mine === this.#asked) this.#draw(`Couldn't load the history: ${(e as Error).message}`);
    }
  }

  /** The part that comes with every reading: state, buttons, facts. */
  #show(host: HostView, c: ContainerView | null) {
    const ctx = this.#owner.context;
    const f = ctx?.format;
    this.#notes.replaceChildren(...hostNotes(host, f));
    if (!c) {
      this.#top.replaceChildren(
        el('span', 'muted', `${host.name} no longer reports a container named ${this.#name}.`),
      );
      this.#facts.replaceChildren();
      return;
    }
    const s = stateOf(c);
    const actions = actionButtons(host, c, ctx, (text, ok) => {
      this.#message.textContent = text;
      this.#message.className = ok ? 'note' : 'note error';
      this.#owner.changed();
    });
    this.#top.replaceChildren(
      make('colony-status', { state: s.state, label: s.label, variant: 'pill' }),
      el('span', 'muted', `${uptime(c, f)} · on ${host.name}`),
      el('span', 'grow'),
      ...actions,
    );
    const rate = (v: number | undefined) => (v === undefined || !f ? '—' : `${f.bytes(v)}/s`);
    const rows: [string, string | undefined][] = [
      ['Image', c.image],
      ['Container ID', c.id],
      ['Compose project', c.project],
      ['Compose service', c.service],
      ['Created', c.created && f ? f.dateTime(c.created * 1000) : undefined],
      ['Started', c.startedAt && f ? f.dateTime(c.startedAt) : undefined],
      ['Restart policy', c.restartPolicy],
      ['Restarts', c.restartCount ? String(c.restartCount) : undefined],
      [
        'Ports',
        (c.ports ?? [])
          .map(
            (p) =>
              `${p.public ? `${p.public}→` : ''}${p.private}/${p.type}${p.public ? '' : ' (not published)'}`,
          )
          .join(', '),
      ],
      ['Networks', c.networks?.join(', ')],
      [
        'Disk reads, writes',
        c.diskReadBps === undefined ? undefined : `${rate(c.diskReadBps)}, ${rate(c.diskWriteBps)}`,
      ],
      ['Written to disk', c.diskBytes === undefined ? undefined : f?.bytes(c.diskBytes)],
      ['Image size', c.imageBytes === undefined ? undefined : f?.bytes(c.imageBytes)],
    ];
    this.#facts.replaceChildren(
      ...rows
        .filter(([, v]) => v)
        .map(([k, v]) => {
          const row = el('div');
          row.append(el('dt', '', k), el('dd', '', v));
          return row;
        }),
    );
  }

  #draw(problem = '') {
    const f = this.#owner.context?.format;
    const d = this.#data;
    const h = d?.history;
    const enough = Boolean(f && h && h.x.length >= 2);
    this.#empty.hidden = enough && !problem;
    this.#empty.textContent =
      problem ||
      (d ? 'History builds up while the container runs (a point a minute).' : 'Loading…');
    if (!f || !h || !enough) {
      this.#charts.replaceChildren();
      return;
    }
    const c = d.container;
    const { x } = h;
    const full = this.#scale === 'total';
    const cores = (v: number) => `${Number(v.toFixed(1))}%`;
    const cpuMax = c?.cpus ? c.cpus * 100 : undefined;
    this.#cpu.set(
      c?.cpuPercent === undefined ? '—' : cores(c.cpuPercent),
      `100% is one CPU core fully busy.${cpuMax && c?.cpus ? ` This container can use ${c.cpus} (${cpuMax}%).` : ''}`,
      {
        x,
        series: [{ label: 'CPU', values: h.cpu, fill: true }],
        ...(full && cpuMax ? { max: cpuMax } : { zero: true }),
        format: cores,
      },
    );
    const binary = f.prefs?.dataUnit !== 'si';
    const limit = c?.memLimit || undefined;
    this.#mem.set(
      c?.memBytes === undefined
        ? '—'
        : `${f.bytes(c.memBytes)}${limit ? ` of ${f.bytes(limit)}` : ''}`,
      `Memory (RAM) in use.${limit ? ` It can use up to ${f.bytes(limit)}: its own limit, or all the host has when none is set.` : ''}`,
      {
        x,
        series: [{ label: 'Memory', values: h.mem, fill: true }],
        ...(full && limit ? { max: limit } : { zero: true, binary }),
        format: (v) => f.bytes(v),
      },
    );
    const blocks = [this.#cpu, this.#mem];
    if (h.rx.some((v) => v !== null)) {
      this.#net.set(
        c?.netRxBps === undefined
          ? '—'
          : `↓ ${f.bytes(c.netRxBps)}/s ↑ ${f.bytes(c.netTxBps ?? 0)}/s`,
        'Data received and sent each second. There is no fixed total, so the top follows the busiest moment.',
        {
          x,
          series: [
            { label: 'Received', values: h.rx },
            { label: 'Sent', values: h.tx },
          ],
          zero: true,
          binary,
          format: (v) => `${f.bytes(v)}/s`,
        },
      );
      blocks.push(this.#net);
    }
    // Only when the set changes: moving a chart in the page builds it again.
    const nodes = blocks.map((b) => b.node);
    if (
      nodes.length !== this.#charts.children.length ||
      nodes.some((n, i) => n !== this.#charts.children[i])
    )
      this.#charts.replaceChildren(...nodes);
  }
}

/** An element whose containers open in a dialog. */
abstract class WithDetail<D> extends Base<D> implements DetailHost {
  #detail: Detail | null = null;

  abstract find(agentId: string): HostView | null;
  abstract changed(): void;

  override get data() {
    return super.data;
  }
  override set data(v: D | null) {
    super.data = v;
    void this.#detail?.refresh();
  }
  closed(target: string) {
    this.#detail = null;
    this.focusKey(target);
  }
  protected open(host: HostView, c: ContainerView) {
    if (this.#detail) return;
    this.#detail = new Detail(this.layer, this, host, c);
  }
}

type SummaryData = Totals & { host: string | null; stale: boolean };

class Summary extends Base<SummaryData> {
  protected override css() {
    return `.wrap { display: flex; gap: var(--colony-space-3); align-items: center; height: 100%;
        padding: 0 var(--colony-space-3); box-sizing: border-box; }
      .wrap.tall { flex-direction: column; align-items: flex-start; justify-content: center; }
      .side { display: flex; flex-direction: column; gap: var(--colony-space-1); align-items: flex-start; }`;
  }
  protected view() {
    const d = this.data;
    if (!d) return [el('p', 'empty', 'Loading…')];
    if (!d.hosts && !d.host)
      return [el('p', 'empty', 'No Docker hosts yet: add an agent on a host that runs Docker.')];
    const tall = this.cells().h >= 2;
    const where = d.host ? ` on ${d.host}` : '';
    const stopped = `${d.stopped} stopped${d.host ? '' : ` · ${d.hosts} host${d.hosts === 1 ? '' : 's'}`}`;
    const wrap = el('div', `wrap${tall ? ' tall' : ''}`);
    // Small: the number and "running", the rest beside it. Taller: a labelled stat.
    const running = make('colony-stat', {
      value: String(d.running),
      unit: 'running',
      // (Small: the badge says it; the stat's status dot needs a label line.)
      ...(tall
        ? {
            label: `Containers${where}`,
            hint: stopped,
            ...(d.unhealthy ? { status: 'degraded' } : {}),
          }
        : {}),
    });
    if (d.stale) running.setAttribute('stale', '');
    wrap.append(running);
    const side = el('div', 'side');
    if (!tall) side.append(el('span', 'faint', d.host ? `${d.host} · ${stopped}` : stopped));
    if (d.unhealthy) side.append(badge(`${d.unhealthy} unhealthy`, 'down'));
    if (side.childElementCount) wrap.append(side);
    return [wrap];
  }
}

class HostCard extends Base<{ host: HostView | null }> {
  protected override css() {
    return `:host { height: 100%; } .scroll2 { height: 100%; overflow: auto; padding: var(--colony-space-2) var(--colony-space-3); box-sizing: border-box; }
      .head { display: flex; align-items: center; gap: var(--colony-space-2); margin-bottom: var(--colony-space-1); }
      .head .ctitle { flex: 1; }`;
  }
  protected view() {
    const d = this.data;
    const wrap = el('div', 'scroll2');
    if (!d) return [el('p', 'empty', 'Loading…')];
    const h = d.host;
    if (!h) {
      wrap.append(
        el('p', 'empty', this.options.host ? 'That host is gone.' : 'No Docker hosts yet.'),
      );
      return [wrap];
    }
    const head = el('div', 'head');
    head.append(
      el('span', 'ctitle', h.name),
      el('span', 'nums', `${h.running} running · ${h.stopped} stopped`),
    );
    wrap.append(head, ...hostNotes(h, this.context?.format));
    const showStopped = this.options.stopped !== false;
    const list = h.containers.filter((c) => showStopped || c.state === 'running');
    const rows = el('div', 'rows');
    for (const c of list) {
      const row = el('div', 'row');
      const name = el('span', 'name', c.name);
      name.title = `${c.image}\n${c.status}`;
      const nums = [cpu(c), mem(c, this.context?.format)].filter(Boolean).join(' · ');
      row.append(dot(c), name, el('span', 'nums', nums || uptime(c, this.context?.format)));
      rows.append(row);
    }
    if (!list.length && h.available) rows.append(el('p', 'empty', 'No containers.'));
    wrap.append(rows);
    return [wrap];
  }
}

type PageData = { hosts: HostView[]; totals: Totals };

/** The hosts folded on the Containers page (by agent id), kept per browser. */
const FOLDED = 'colony-docker:folded-hosts';
function loadFolded(): Record<string, boolean> {
  try {
    return (JSON.parse(localStorage.getItem(FOLDED) ?? '{}') ?? {}) as Record<string, boolean>;
  } catch {
    return {};
  }
}

/** Containers page: totals, a filter, and each host's containers with actions. */
class Page extends WithDetail<PageData> {
  #filter = new URLSearchParams(location.search).get('q') ?? '';
  #stopped = true;
  #folded = loadFolded();
  #message: { text: string; ok: boolean } | null = null;

  find(agentId: string) {
    return this.data?.hosts.find((h) => h.agentId === agentId) ?? null;
  }
  changed() {
    (this.context as { refresh?: () => void } | null)?.refresh?.();
  }

  /** Fold or open hosts; `refocus` finds the button again after the re-render. */
  #fold(patch: Record<string, boolean>, refocus: string) {
    this.#folded = { ...this.#folded, ...patch };
    try {
      localStorage.setItem(FOLDED, JSON.stringify(this.#folded));
    } catch {
      // Storage is full or blocked: it still works until the page is reloaded.
    }
    this.queue();
    queueMicrotask(() => this.root.querySelector<HTMLElement>(refocus)?.focus());
  }

  protected override css() {
    return `.page { padding: var(--colony-space-5); display: flex; flex-direction: column; gap: var(--colony-space-4); max-width: 1400px; }
      h1 { margin: 0; font-size: var(--colony-text-xl); font-weight: var(--colony-weight-semibold); }
      .stats { display: flex; gap: var(--colony-space-6); flex-wrap: wrap; }
      .bar { display: flex; gap: var(--colony-space-3); align-items: center; flex-wrap: wrap; }
      input[type=search] { font: inherit; color: inherit; background: var(--colony-color-surface); border: 1px solid var(--colony-color-border);
        border-radius: var(--colony-radius-md); padding: var(--colony-space-2) var(--colony-space-3); min-width: 16rem; }
      input:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 1px; }
      label { display: inline-flex; gap: var(--colony-space-2); align-items: center; color: var(--colony-color-text-muted); }
      .hosthead { display: flex; align-items: center; gap: var(--colony-space-2); flex-wrap: wrap; }
      .hosthead h2 { margin: 0; font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
      .hosthead button { all: unset; cursor: pointer; display: flex; align-items: center; gap: var(--colony-space-2); }
      .hosthead button:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; border-radius: var(--colony-radius); }
      .foldall { margin-inline-start: auto; }
      .msg { margin: 0; } .msg.error { color: var(--colony-color-down); }`;
  }

  protected view() {
    const d = this.data;
    const page = el('div', 'page');
    page.append(el('h1', '', 'Containers'));
    if (!d) {
      page.append(el('p', 'empty', 'Loading…'));
      return [page];
    }
    const f = this.context?.format;
    const stats = el('div', 'stats');
    stats.append(
      make('colony-stat', { label: 'Running', value: String(d.totals.running) }),
      make('colony-stat', { label: 'Stopped', value: String(d.totals.stopped) }),
      make('colony-stat', {
        label: 'Unhealthy',
        value: String(d.totals.unhealthy),
        ...(d.totals.unhealthy ? { status: 'down' } : {}),
      }),
      make('colony-stat', { label: 'Hosts', value: String(d.totals.hosts) }),
    );
    page.append(stats);

    const bar = el('div', 'bar');
    const input = el('input');
    input.type = 'search';
    input.placeholder = 'Filter by name, image or project';
    input.setAttribute('aria-label', 'Filter containers');
    input.value = this.#filter;
    input.addEventListener('input', () => {
      this.#filter = input.value;
      this.queue();
      // Keep focus and caret across the re-render.
      queueMicrotask(() => {
        const again = this.root.querySelector<HTMLInputElement>('input[type=search]');
        again?.focus();
        again?.setSelectionRange(input.value.length, input.value.length);
      });
    });
    const label = el('label');
    const check = el('input');
    check.type = 'checkbox';
    check.checked = this.#stopped;
    check.addEventListener('change', () => {
      this.#stopped = check.checked;
      this.queue();
    });
    label.append(check, document.createTextNode('Show stopped'));
    bar.append(input, label);
    page.append(bar);

    if (this.#message) {
      const m = el('p', `msg${this.#message.ok ? '' : ' error'}`, this.#message.text);
      m.setAttribute('role', this.#message.ok ? 'status' : 'alert');
      page.append(m);
    }

    if (!d.hosts.length) {
      page.append(
        el(
          'p',
          'empty',
          'No agents with Docker yet. Add an agent (Devices → Add an agent) on each host that runs Docker; the Docker version of the agent needs the Docker socket, which the install command includes.',
        ),
      );
      return [page];
    }
    const q = this.#filter.trim().toLowerCase();
    const done = (text: string, ok: boolean) => {
      this.#message = { text, ok };
      this.changed();
      this.queue();
    };
    // A filter opens every host: folding must not hide what it found.
    const fold = !q;
    if (fold && d.hosts.length > 1) {
      const anyOpen = d.hosts.some((h) => !this.#folded[h.agentId]);
      const all = make(
        'colony-button',
        { size: 'sm', variant: 'ghost', class: 'foldall' },
        anyOpen ? 'Collapse all' : 'Expand all',
      );
      all.addEventListener('click', () =>
        this.#fold(Object.fromEntries(d.hosts.map((h) => [h.agentId, anyOpen])), '.foldall'),
      );
      bar.append(all);
    }
    for (const [i, h] of d.hosts.entries()) {
      const open = !fold || !this.#folded[h.agentId];
      const card = make('colony-card', {});
      const head = el('div', 'hosthead');
      const title = el('h2');
      if (fold) {
        const toggle = el('button');
        toggle.type = 'button';
        toggle.id = `host-${i}`;
        toggle.setAttribute('aria-expanded', String(open));
        toggle.append(
          make('colony-icon', { name: open ? 'chevron-down' : 'chevron-right', size: '14' }),
          el('span', '', h.name),
        );
        toggle.addEventListener('click', () => this.#fold({ [h.agentId]: open }, `#host-${i}`));
        title.append(toggle);
      } else title.textContent = h.name;
      head.append(title);
      head.append(
        badge(h.online ? 'online' : 'offline', h.online ? 'up' : 'down'),
        el('span', 'nums', `${h.running} running · ${h.stopped} stopped`),
      );
      if (h.engine) head.append(el('span', 'faint', `Docker ${h.engine}`));
      if (!h.allowActions) head.append(badge('read-only', 'neutral'));
      // Folded, the heading says what the hidden rows would have.
      if (!open && h.unhealthy) head.append(badge(`${h.unhealthy} unhealthy`, 'down'));
      card.append(head, ...hostNotes(h, f));
      if (open && h.available) {
        const list = h.containers.filter(
          (c) =>
            (this.#stopped || c.state === 'running') &&
            (!q || [c.name, c.image, c.project, c.service].join(' ').toLowerCase().includes(q)),
        );
        card.append(containerTable(h, list, this.context, done, (c) => this.open(h, c)));
      }
      page.append(card);
    }
    return [page];
  }
}

/** On a device page: the containers of the device's agent. */
class Device extends WithDetail<{ host: HostView | null }> {
  #message: { text: string; ok: boolean } | null = null;

  find(agentId: string) {
    return this.data?.host?.agentId === agentId ? this.data.host : null;
  }
  /** Fetch the section now: the page itself only does every 30 s. */
  changed() {
    void (this.context as DeviceSectionContext | null)
      ?.load<{ host: HostView | null }>({})
      .then((d) => (this.data = d))
      .catch(() => null); // the next refresh shows it
  }
  protected view() {
    const d = this.data;
    if (!d) return [el('p', 'empty', 'Loading…')];
    if (!d.host) return [el('p', 'empty', 'No agent with Docker on this device.')];
    const out: Node[] = [...hostNotes(d.host, this.context?.format)];
    if (this.#message)
      out.push(el('p', `note${this.#message.ok ? '' : ' error'}`, this.#message.text));
    if (d.host.available)
      out.push(
        containerTable(
          d.host,
          d.host.containers,
          this.context,
          (text, ok) => {
            this.#message = { text, ok };
            this.changed();
            this.queue();
          },
          (c) => this.open(d.host!, c),
        ),
      );
    return out;
  }
}

export function register() {
  customElements.define('colony-docker-summary', Summary);
  customElements.define('colony-docker-host', HostCard);
  customElements.define('colony-docker-page', Page);
  customElements.define('colony-docker-device', Device);
}
