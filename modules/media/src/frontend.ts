import type { ElementContext } from '@colony/sdk';
import type {
  AlertsData,
  CalendarData,
  Failure,
  HistoryData,
  IndexersData,
  LibraryData,
  PopularData,
  PopularKind,
  QueueData,
  RequestsData,
  StreamsData,
  TorrentsData,
  UpcomingData,
  WantedData,
  WantedItem,
} from './backend.ts';

/**
 * Media's widgets. Each is a short list (or a row of numbers) drawn with design-system tokens;
 * text goes in through textContent. The shell draws the error and stale states around them.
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
  .empty { color: var(--colony-color-text-muted); margin: 0; padding: var(--colony-space-3); }
  .summary { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); margin: 0;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: none; }
  .summary b { color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }
  .summary .bad { color: var(--colony-color-down); }
  .item { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: none; }
  .line { display: flex; align-items: baseline; gap: var(--colony-space-2); min-width: 0; }
  .title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: var(--colony-weight-medium); }
  .side { flex: none; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .side.bad, .sub.bad { color: var(--colony-color-down); }
  .side.warn { color: var(--colony-color-degraded); }
  .side.good { color: var(--colony-color-up); }
  .sub { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .bar { height: 3px; border-radius: 2px; background: var(--colony-color-border); overflow: hidden; }
  .bar i { display: block; height: 100%; background: var(--colony-color-accent); border-radius: 2px; }
  .bar.paused i { background: var(--colony-color-text-muted); }
  .bar.bad i { background: var(--colony-color-down); }
  .day { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em; flex: none; }
  .numbers { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--colony-space-2) var(--colony-space-5);
    padding: var(--colony-space-2) var(--colony-space-3); font-variant-numeric: tabular-nums; }
  .n { display: flex; flex-direction: column; }
  .n .l { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em; }
  .fill { flex: 1; }
  .fail { color: var(--colony-color-down); font-size: var(--colony-text-xs); margin: 0; flex: none; }
  .art { flex: none; width: 36px; aspect-ratio: 2 / 3; border-radius: var(--colony-radius-sm); object-fit: cover;
    background: var(--colony-color-surface-raised); display: grid; place-items: center; color: var(--colony-color-text-faint); }
  .poster-row { display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0; flex: none; position: relative;
    padding: var(--colony-space-2); border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); overflow: hidden; }
  .poster-row > .text { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 2px; }
  .poster-row .sub, .poster-row .title { max-width: 100%; }
  .poster-row .title { flex: none; }
  .poster-row .bar { width: 100%; margin-top: 2px; }
  button { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; }
  button:focus-visible, select:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: -2px; }
  button:disabled { opacity: 0.35; cursor: default; }

  .tabs { display: flex; flex: none; border-bottom: 1px solid var(--colony-color-border); margin: 0 calc(var(--colony-space-3) * -1); }
  .tabs button { flex: 1; display: flex; align-items: center; justify-content: center; gap: var(--colony-space-2); min-width: 0;
    padding: var(--colony-space-2); color: var(--colony-color-text-muted); border-bottom: 2px solid transparent; white-space: nowrap; }
  .tabs button[aria-selected='true'] { color: var(--colony-color-text); border-bottom-color: var(--colony-color-accent); }

  .request .back { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; opacity: 0.22; }
  .request > :not(.back) { position: relative; }
  .request .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 2px var(--colony-space-2); font-size: var(--colony-text-xs); }
  .request .right { flex: none; max-width: 45%; display: flex; flex-direction: column; align-items: flex-end; gap: 2px; }
  .who { display: flex; align-items: center; gap: var(--colony-space-1); min-width: 0; max-width: 100%; font-size: var(--colony-text-xs); }
  .who span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .avatar { flex: none; width: 18px; height: 18px; border-radius: 50%; object-fit: cover; display: grid; place-items: center;
    background: var(--colony-color-surface-raised); font-size: 10px; text-transform: uppercase; }

  .cal-head { display: flex; align-items: center; gap: var(--colony-space-1); flex: none; }
  .cal-head h3 { flex: 1; margin: 0; text-align: center; font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .cal-head button { display: grid; place-items: center; width: 28px; height: 28px; border-radius: var(--colony-radius-sm); }
  .cal-head button:hover:enabled { background: var(--colony-color-surface-raised); }
  .cal { flex: 1; min-height: 0; display: grid; grid-template-columns: repeat(7, 1fr); grid-template-rows: auto; grid-auto-rows: 1fr; }
  .cal .wd { text-align: center; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); padding-bottom: var(--colony-space-1); }
  .cal .d { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px; min-height: 0; min-width: 0;
    line-height: 1.2; border: 1px solid transparent; border-radius: var(--colony-radius-sm); font-variant-numeric: tabular-nums; }
  .cal button.d:hover { background: var(--colony-color-surface-raised); }
  .cal .d.out { color: var(--colony-color-text-faint); }
  .cal .d.today { border-color: var(--colony-color-accent); }
  .dots { display: flex; gap: 3px; height: 5px; }
  .dot { flex: none; width: 5px; height: 5px; border-radius: 50%; background: var(--dot, var(--colony-color-text-muted)); }
  .dot.movie { --dot: var(--colony-color-accent); }
  .dot.episode { --dot: var(--colony-color-text); }
  .legend { display: flex; justify-content: center; gap: var(--colony-space-4); color: var(--colony-color-text-muted);
    font-size: var(--colony-text-xs); flex: none; }
  .legend span { display: inline-flex; align-items: center; gap: var(--colony-space-1); }

  .month { container-type: size; height: 100%; }
  @container (max-height: 300px) { .legend { display: none; } .cal .d { gap: 1px; } .cal .dots { height: 4px; } .cal .dot { width: 4px; height: 4px; } }

  .torrents { container-type: inline-size; height: 100%; display: flex; flex-direction: column; }
  .torrents .fail { padding: var(--colony-space-1) var(--colony-space-3); }
  .scroll { flex: 1; min-height: 0; overflow: auto; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; font-variant-numeric: tabular-nums; }
  th { position: sticky; top: 0; z-index: 1; background: var(--colony-color-surface); text-align: start; color: var(--colony-color-text-muted);
    font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium); }
  th, td { padding: var(--colony-space-1) var(--colony-space-2); border-bottom: 1px solid var(--colony-color-border);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  th:first-child, td:first-child { padding-inline-start: var(--colony-space-3); }
  .c-progress { width: 9.5em; } .c-eta { width: 5.5em; } .c-speed { width: 6.5em; } .c-ratio { width: 4.5em; }
  td .pg { display: flex; align-items: center; gap: var(--colony-space-2); }
  td .pg span { width: 2.8em; text-align: end; flex: none; }
  td .pg .bar { flex: 1; height: 4px; }
  td .dot { display: inline-block; width: 8px; height: 8px; margin-inline-end: var(--colony-space-2); }
  .s-downloading { --dot: var(--colony-color-accent); } .s-seeding { --dot: var(--colony-color-up); }
  .s-stalled { --dot: var(--colony-color-degraded); } .s-error { --dot: var(--colony-color-down); }
  .s-paused, .s-queued, .s-checking { --dot: var(--colony-color-unknown); }
  .bar.state i { background: var(--dot); }
  @container (max-width: 620px) { .c-speed, .c-ratio { display: none; } }
  @container (max-width: 380px) { .c-eta { display: none; } .c-progress { width: 7em; } }
  .foot { flex: none; display: flex; align-items: center; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-4);
    padding: var(--colony-space-1) var(--colony-space-3); border-top: 1px solid var(--colony-color-border);
    color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); font-variant-numeric: tabular-nums; }
  .foot select { font: inherit; color: var(--colony-color-text); background: var(--colony-color-surface-raised);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius-sm); padding: 2px var(--colony-space-1); }
  .foot b { color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }

  .tabs.icons { container-type: inline-size; }
  @container (max-width: 340px) { .tabs.icons button span { display: none; } }
  .rank { display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0; flex: none; }
  .rank .item { flex: 1; }
  .rank .place { flex: none; width: 1.4em; text-align: center; font-size: var(--colony-text-lg); font-weight: var(--colony-weight-medium);
    color: var(--colony-color-text-faint); font-variant-numeric: tabular-nums; }
  .rank.first .place { color: var(--colony-color-accent); }
  .rank .bar { margin-top: 2px; }
  .rank:not(.first) .bar i { opacity: 0.55; }
  .avatar.big { width: 32px; height: 32px; font-size: var(--colony-text-md); }

  .alert { display: flex; align-items: center; gap: var(--colony-space-3); flex: none; }
  .alert .item { flex: 1; }
  .alert.seen .title { color: var(--colony-color-text-muted); }

  .indexer { display: flex; align-items: center; gap: var(--colony-space-2); }
  .indexer .item { flex: 1; }
  .indexer .good { color: var(--colony-color-up); } .indexer .bad { color: var(--colony-color-down); }
  .indexer .off { color: var(--colony-color-text-faint); }
  .indexer.off .title { color: var(--colony-color-text-muted); }
  .wide-button { flex: none; width: 100%; margin-top: auto; }
  .n .v { font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); line-height: 1.2; }
`;

/** A design-system element (`colony-icon`, `colony-badge`, `colony-button`). */
function ds(tag: string, attrs: Record<string, string>, text?: string) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}
const icon = (name: string, size = 16, label = '') =>
  ds('colony-icon', { name, size: String(size), ...(label ? { label } : {}) });

function bar(fraction: number | null, cls = '') {
  const b = el('div', `bar ${cls}`.trim());
  const fill = el('i');
  const percent = Math.round((fraction ?? 0) * 100);
  fill.style.width = `${percent}%`;
  b.setAttribute('role', 'progressbar');
  b.setAttribute('aria-valuemin', '0');
  b.setAttribute('aria-valuemax', '100');
  b.setAttribute('aria-valuenow', String(percent));
  b.append(fill);
  return b;
}

function item(title: string, side: string, sub: string, sideCls = '') {
  const box = el('div', 'item');
  const line = el('div', 'line');
  line.append(el('span', 'title', title));
  if (side) line.append(el('span', `side ${sideCls}`.trim(), side));
  box.append(line);
  if (sub) box.append(el('span', 'sub', sub));
  box.title = [title, sub].filter(Boolean).join(' — ');
  return box;
}

/** "<b>3</b> streams · 1 converting" */
function summary(parts: (string | [string, string] | null)[]) {
  const p = el('p', 'summary');
  let first = true;
  for (const part of parts) {
    if (!part) continue;
    if (!first) p.append(' · ');
    first = false;
    if (typeof part === 'string') p.append(part);
    else p.append(el(part[1] === 'bad' ? 'span' : 'b', part[1], part[0]));
  }
  return p;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D> extends HTMLElement {
  #data: D | null = null;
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
  get context(): ElementContext | null {
    return this.#context;
  }
  set context(v: ElementContext | null) {
    this.#context = v;
    this.queue();
  }
  set options(v: unknown) {
    this.opts = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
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
      this.#pictures = this.#inUse;
      this.#inUse = new Map();
      const style = el('style');
      style.textContent = CSS;
      // Keep the place in a long list, and the keyboard's, over a refresh.
      const scroll = this.root.querySelector('.list, .scroll')?.scrollTop ?? 0;
      const focused = (this.root.activeElement as HTMLElement | null)?.dataset.key;
      this.root.replaceChildren(style, ...(this.data ? this.view(this.data) : []));
      const list = this.root.querySelector('.list, .scroll');
      if (list && scroll && !this.toTop) list.scrollTop = scroll;
      this.toTop = false;
      if (focused) this.root.querySelector<HTMLElement>(`[data-key="${focused}"]`)?.focus();
    });
  }
  /** The next render shows another list: start at its top. */
  protected toTop = false;
  protected abstract view(d: D): Node[];

  /** The settings of this widget on this board. */
  protected opts: Record<string, unknown> = {};

  /** Pictures already loaded are used again, so a refresh doesn't make them flicker. */
  #pictures = new Map<string, HTMLImageElement[]>();
  #inUse = new Map<string, HTMLImageElement[]>();
  #picture(cls: string, url: string, onFail: (img: HTMLImageElement) => void) {
    const key = `${cls} ${url}`;
    let img = this.#pictures.get(key)?.pop();
    if (!img) {
      const made = (img = el('img', cls));
      made.alt = '';
      made.loading = 'lazy';
      made.decoding = 'async';
      made.referrerPolicy = 'no-referrer';
      made.addEventListener('error', () => onFail(made));
      made.src = url;
    }
    this.#inUse.set(key, [...(this.#inUse.get(key) ?? []), img]);
    return img;
  }
  /** A picture, or `other` when there is none or it doesn't load. */
  protected art(cls: string, url: string | null, other: () => HTMLElement | null): Node | null {
    if (!url || this.#broken.has(url)) return other();
    return this.#picture(cls, url, (img) => {
      this.#broken.add(url);
      const instead = other();
      if (instead) img.replaceWith(instead);
      else img.remove();
    });
  }
  readonly #broken = new Set<string>();
  protected poster(url: string | null) {
    return this.art('art', url, () => {
      const box = el('div', 'art');
      box.append(icon('film'));
      return box;
    })!;
  }

  protected failures(list: Failure[]) {
    return list.map((f) => el('p', 'fail', `${f.server}: ${f.message}`));
  }

  protected relative(t: string) {
    return this.context?.format && t ? this.context.format.relative(t) : '';
  }
}

class Streams extends Base<StreamsData> {
  protected view(d: StreamsData) {
    if (!d.streams.length) return [el('p', 'empty', `Nothing is playing on ${d.server}.`)];
    const pad = el('div', 'pad');
    pad.append(
      summary([
        [plural(d.streams.length, 'stream', 'streams'), ''],
        d.transcoding ? `${d.transcoding} converting` : null,
      ]),
    );
    const list = el('div', 'list');
    for (const s of d.streams) {
      const who = [s.user, s.player].filter(Boolean).join(' on ');
      const row = item(
        s.title,
        s.state === 'playing' ? '' : s.state,
        [s.subtitle, who, s.from ?? '', s.transcoding ? 'converting' : '']
          .filter(Boolean)
          .join(' · '),
      );
      row.append(bar(s.progress, s.state === 'paused' ? 'paused' : ''));
      list.append(row);
    }
    pad.append(list);
    return [pad];
  }
}

class History extends Base<HistoryData> {
  protected view(d: HistoryData) {
    const f = this.context?.format;
    const pad = el('div', 'pad');
    if (d.today) {
      const n = (v: number, one: string, many: string): string =>
        `${f ? f.number(v, { maximumFractionDigits: 1 }) : v} ${v === 1 ? one : many}`;
      pad.append(
        summary([
          [`Today: ${n(d.today.plays, 'play', 'plays')}`, ''],
          n(d.today.hours, 'hour', 'hours'),
          n(d.today.users, 'person', 'people'),
        ]),
      );
    }
    pad.append(...this.failures(d.failures));
    if (!d.items.length) {
      pad.append(el('p', 'empty', 'Nothing was watched yet.'));
      return [pad];
    }
    // Name the media server only when there is more than one.
    const several = new Set(d.items.map((i) => i.from)).size > 1;
    const list = el('div', 'list');
    for (const p of d.items) {
      const who = [p.user, p.player].filter(Boolean).join(' on ');
      const far = p.watched
        ? 'watched'
        : p.progress === null
          ? ''
          : `${Math.floor(p.progress * 100)}%`;
      list.append(
        item(
          p.title,
          p.playing ? 'now' : this.relative(p.at),
          [p.subtitle, who, several ? p.from : '', far].filter(Boolean).join(' · '),
          p.playing ? 'good' : '',
        ),
      );
    }
    pad.append(list);
    return [pad];
  }
}

const POPULAR: Record<PopularKind, [label: string, icon: string, empty: string]> = {
  movies: ['Movies', 'film', 'No movies were watched.'],
  shows: ['Shows', 'monitor', 'No shows were watched.'],
  people: ['People', 'user', 'Nobody watched anything.'],
  devices: ['Devices', 'play', 'Nothing was watched.'],
};

class Popular extends Base<PopularData> {
  #kind: PopularKind | null = null;

  #select(kind: PopularKind) {
    this.#kind = kind;
    this.toTop = true;
    this.queue();
  }

  protected view(d: PopularData) {
    const pad = el('div', 'pad');
    const current = d.lists.find((l) => l.kind === this.#kind) ?? d.lists[0];
    if (!current)
      return [el('p', 'empty', 'Names are switched off in the settings of this widget.')];
    if (d.lists.length > 1) {
      const tabs = el('div', 'tabs icons');
      tabs.setAttribute('role', 'tablist');
      d.lists.forEach(({ kind }, n) => {
        const [label, glyph] = POPULAR[kind];
        const b = el('button');
        b.type = 'button';
        b.dataset.key = kind;
        b.title = label;
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-label', label);
        b.setAttribute('aria-selected', String(kind === current.kind));
        b.tabIndex = kind === current.kind ? 0 : -1;
        b.append(icon(glyph, 14), el('span', '', label));
        b.addEventListener('click', () => this.#select(kind));
        b.addEventListener('keydown', (e) => {
          const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
          if (!step) return;
          const next = d.lists[(n + step + d.lists.length) % d.lists.length]!.kind;
          this.root.querySelector<HTMLElement>(`[data-key="${next}"]`)?.focus();
          this.#select(next);
        });
        tabs.append(b);
      });
      pad.append(tabs);
    }
    const f = this.context?.format;
    const n = (v: number) => (f ? f.number(v, { maximumFractionDigits: 0 }) : String(v));
    const [label, , empty] = POPULAR[current.kind];
    pad.append(
      summary([
        d.lists.length > 1 ? null : [label, ''],
        `Last ${d.days} days`,
        d.only ? `the latest ${n(d.only)} plays` : null,
      ]),
    );
    if (!current.items.length) {
      pad.append(el('p', 'empty', empty));
      return [pad];
    }
    const titles = current.kind === 'movies' || current.kind === 'shows';
    const most = Math.max(...current.items.map((i) => i.plays));
    const list = el('div', 'list');
    if (d.lists.length > 1) list.setAttribute('role', 'tabpanel');
    current.items.forEach((i, at) => {
      const row = el('div', `rank ${at === 0 ? 'first' : ''}`.trim());
      row.append(el('span', 'place', String(at + 1)));
      if (titles) row.append(this.poster(i.poster));
      else if (current.kind === 'people') row.append(el('span', 'avatar big', [...i.name][0]));
      const text = el('div', 'item');
      const line = el('div', 'line');
      line.append(
        el('span', 'title', i.name),
        el('span', 'side', `${n(i.plays)} ${i.plays === 1 ? 'play' : 'plays'}`),
      );
      const sub = [
        i.detail,
        i.people ? `${n(i.people)} ${i.people === 1 ? 'person' : 'people'}` : '',
        i.hours === null ? '' : i.hours < 1 ? 'under an hour' : `${n(i.hours)} h`,
      ].filter(Boolean);
      text.append(line);
      if (sub.length) text.append(el('span', 'sub', sub.join(' · ')));
      const share = el('div', 'bar');
      const fill = el('i');
      fill.style.width = `${(i.plays / most) * 100}%`;
      share.append(fill);
      text.append(share);
      text.title = [i.name, ...sub].join(' — ');
      row.append(text);
      list.append(row);
    });
    pad.append(list);
    return [pad];
  }
}

const SEVERITY = {
  high: ['High', 'down'],
  warning: ['Warning', 'degraded'],
  low: ['Low', 'neutral'],
} as const;

class Alerts extends Base<AlertsData> {
  protected view(d: AlertsData) {
    const pad = el('div', 'pad');
    if (d.items.length)
      pad.append(summary([d.open ? [`${d.open} not acknowledged`, 'bad'] : 'All acknowledged']));
    pad.append(...this.failures(d.failures));
    if (!d.items.length) {
      pad.append(
        el('p', 'empty', this.opts.show === 'all' ? 'No rule was broken yet.' : 'No open alerts.'),
      );
      return [pad];
    }
    const several = new Set(d.items.map((i) => i.from)).size > 1;
    const list = el('div', 'list');
    for (const a of d.items) {
      const row = el('div', `alert ${a.acknowledged ? 'seen' : ''}`.trim());
      const [label, tone] = SEVERITY[a.severity];
      row.append(
        item(
          a.rule,
          this.relative(a.at),
          [a.user, several ? a.from : '', a.acknowledged ? 'acknowledged' : '']
            .filter(Boolean)
            .join(' · '),
        ),
        ds('colony-badge', { tone: a.acknowledged ? 'neutral' : tone }, label),
      );
      list.append(row);
    }
    pad.append(list);
    return [pad];
  }
}

class Library extends Base<LibraryData> {
  protected view(d: LibraryData) {
    if (!d.counts.length) return [el('p', 'empty', `${d.server} has no libraries yet.`)];
    const box = el('div', 'numbers');
    const f = this.context?.format;
    for (const c of d.counts) {
      const n = el('div', 'n');
      n.append(el('span', 'l', c.label), el('span', 'v', f ? f.number(c.count) : String(c.count)));
      box.append(n);
    }
    return [box];
  }
}

class Upcoming extends Base<UpcomingData> {
  protected view(d: UpcomingData) {
    if (!d.items.length) {
      return [
        el('p', 'empty', `Nothing in the next ${plural(d.days, 'day', 'days')} on ${d.server}.`),
      ];
    }
    const pad = el('div', 'pad');
    const list = el('div', 'list');
    const f = this.context?.format;
    let lastDay = '';
    for (const u of d.items) {
      const day = f ? f.date(u.at) : u.at.slice(0, 10);
      if (day !== lastDay) {
        list.append(el('span', 'day', day));
        lastDay = day;
      }
      // Movies have a date, episodes a time.
      const time = d.service === 'sonarr' && f ? f.time(u.at) : '';
      list.append(item(u.title, u.have ? 'downloaded' : time, u.subtitle, u.have ? 'good' : ''));
    }
    pad.append(list);
    return [pad];
  }
}

class Queue extends Base<QueueData> {
  protected view(d: QueueData) {
    if (!d.items.length) return [el('p', 'empty', `${d.server} is not downloading anything.`)];
    const pad = el('div', 'pad');
    pad.append(
      summary([
        [plural(d.total, 'download', 'downloads'), ''],
        d.problems ? [`${d.problems} need a look`, 'bad'] : null,
      ]),
    );
    const list = el('div', 'list');
    for (const q of d.items) {
      const percent = q.progress === null ? '' : `${Math.round(q.progress * 100)}%`;
      const left = q.timeLeft && q.timeLeft !== '00:00:00' ? q.timeLeft : '';
      const side = q.problem ? q.status : [percent, left].filter(Boolean).join(' · ') || q.status;
      const row = item(q.title, side, q.problem ?? q.subtitle, q.problem ? 'bad' : '');
      if (q.problem) row.querySelector('.sub')?.classList.add('bad');
      row.append(bar(q.progress, q.problem ? 'bad' : ''));
      list.append(row);
    }
    pad.append(list);
    return [pad];
  }
}

type Tab = 'missing' | 'queued';

class Wanted extends Base<WantedData> {
  #tab: Tab = 'missing';

  #select(tab: Tab) {
    this.#tab = tab;
    this.toTop = true;
    this.queue();
  }

  protected view(d: WantedData) {
    const pad = el('div', 'pad');
    const tabs = el('div', 'tabs');
    tabs.setAttribute('role', 'tablist');
    const f = this.context?.format;
    const n = (v: number) => (f ? f.number(v) : String(v));
    for (const [key, label, glyph] of [
      ['missing', 'Missing', 'search'],
      ['queued', 'Queued', 'download'],
    ] as const) {
      const { items, total } = d[key];
      const count = items.length < total ? `${n(items.length)}/${n(total)}` : n(total);
      const b = el('button');
      b.type = 'button';
      b.dataset.key = key;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(key === this.#tab));
      b.tabIndex = key === this.#tab ? 0 : -1;
      b.title = items.length < total ? `The first ${n(items.length)} of ${n(total)}` : '';
      b.append(icon(glyph, 14), `${label} (${count})`);
      b.addEventListener('click', () => this.#select(key));
      b.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        const other = key === 'missing' ? 'queued' : 'missing';
        this.root.querySelector<HTMLElement>(`[data-key="${other}"]`)?.focus();
        this.#select(other);
      });
      tabs.append(b);
    }
    pad.append(tabs, ...this.failures(d.failures));
    const { items } = d[this.#tab];
    if (!items.length) {
      pad.append(
        el('p', 'empty', this.#tab === 'missing' ? 'Nothing is missing.' : 'Nothing is queued.'),
      );
      return [pad];
    }
    const list = el('div', 'list');
    list.setAttribute('role', 'tabpanel');
    for (const i of items) list.append(this.#row(i));
    pad.append(list);
    return [pad];
  }

  #row(i: WantedItem) {
    const row = el('div', 'poster-row');
    const text = el('div', 'text');
    text.append(
      ds('colony-badge', { tone: i.kind === 'movie' ? 'accent' : 'neutral' }, KIND[i.kind]),
      el('span', 'title', i.title),
    );
    const w = i.download;
    const percent = w && w.progress !== null ? `${Math.round(w.progress * 100)}%` : '';
    const sub = w?.problem ?? [i.subtitle, percent].filter(Boolean).join(' · ');
    if (sub) text.append(el('span', w?.problem ? 'sub bad' : 'sub', sub));
    if (w) text.append(bar(w.progress, w.problem ? 'bad' : ''));
    row.title = [i.title, i.subtitle, w?.problem].filter(Boolean).join(' — ');
    row.append(this.poster(i.poster), text);
    return row;
  }
}

const KIND = { movie: 'Movie', episode: 'Episode' };

/** "2026-12" and a number of months → "2027-01". */
function addMonths(month: string, n: number) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

class Calendar extends Base<CalendarData> {
  /** Shown month; null follows today. */
  #month: string | null = null;
  /** The day whose releases are listed. */
  #day: string | null = null;

  #go(month: string | null, day: string | null = null) {
    this.#month = month;
    this.#day = day;
    this.toTop = true;
    this.queue();
  }

  /** The day something is on, "2026-12-23": a movie's date as it is, an episode's in your zone. */
  #dayOf(at: string | number, kind: 'movie' | 'episode') {
    const timeZone = kind === 'movie' ? 'UTC' : this.context?.format?.prefs?.timezone;
    return new Intl.DateTimeFormat('en-CA', {
      ...(timeZone ? { timeZone } : {}),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(at));
  }

  protected view(d: CalendarData) {
    const days = new Map<string, CalendarData['items']>();
    for (const r of d.items) {
      const key = this.#dayOf(r.at, r.kind);
      const list = days.get(key);
      if (list) list.push(r);
      else days.set(key, [r]);
    }
    const pad = el('div', 'pad');
    const frame = el('div', 'month');
    frame.append(pad);
    pad.append(
      ...(this.#day ? this.#dayView(this.#day, days.get(this.#day) ?? []) : this.#grid(d, days)),
    );
    return [frame];
  }

  #button(key: string, glyph: string, label: string, onClick: () => void, enabled = true) {
    const b = el('button');
    b.type = 'button';
    b.dataset.key = key;
    b.disabled = !enabled;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(icon(glyph, 18));
    b.addEventListener('click', onClick);
    return b;
  }

  #name(day: string, opts: Intl.DateTimeFormatOptions) {
    return new Intl.DateTimeFormat(undefined, { ...opts, timeZone: 'UTC' }).format(
      new Date(`${day}T00:00:00Z`),
    );
  }

  #grid(d: CalendarData, days: Map<string, CalendarData['items']>): Node[] {
    const today = this.#dayOf(Date.now(), 'episode');
    let month = this.#month ?? today.slice(0, 7);
    if (month < d.from) month = d.from;
    if (month > d.to) month = d.to;

    const head = el('div', 'cal-head');
    const title = el('h3', '', this.#name(`${month}-01`, { month: 'long', year: 'numeric' }));
    title.setAttribute('aria-live', 'polite');
    const back = this.#button(
      'prev',
      'chevron-right',
      'Previous month',
      () => this.#go(addMonths(month, -1)),
      month > d.from,
    );
    back.style.transform = 'scaleX(-1)';
    head.append(
      back,
      title,
      this.#button(
        'next',
        'chevron-right',
        'Next month',
        () => this.#go(addMonths(month, 1)),
        month < d.to,
      ),
      this.#button('today', 'calendar', 'This month', () => this.#go(null)),
    );

    const grid = el('div', 'cal');
    const first = new Date(`${month}-01T00:00:00Z`);
    const lead = (first.getUTCDay() + (this.opts.weekStart === 'sunday' ? 0 : 6)) % 7;
    const length = new Date(
      Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0),
    ).getUTCDate();
    const cells = Math.ceil((lead + length) / 7) * 7;
    const dayAt = (n: number) =>
      new Date(first.getTime() + (n - lead) * 86400_000).toISOString().slice(0, 10);
    for (let n = 0; n < 7; n++)
      grid.append(el('span', 'wd', this.#name(dayAt(n), { weekday: 'short' }).slice(0, 2)));
    for (let n = 0; n < cells; n++) {
      const day = dayAt(n);
      const list = days.get(day) ?? [];
      const cls = ['d', day.startsWith(month) ? '' : 'out', day === today ? 'today' : '']
        .filter(Boolean)
        .join(' ');
      const cell = list.length ? el('button', cls) : el('span', cls);
      const dots = el('span', 'dots');
      if (list.length) {
        const count = plural(list.length, 'release', 'releases');
        cell.dataset.key = day;
        cell.title = list
          .map((r) => `${r.title} — ${r.subtitle}`)
          .slice(0, 12)
          .join('\n');
        cell.setAttribute(
          'aria-label',
          `${this.#name(day, { day: 'numeric', month: 'long' })}, ${count}`,
        );
        cell.addEventListener('click', () => this.#go(this.#month, day));
        for (const kind of ['episode', 'movie'] as const)
          if (list.some((r) => r.kind === kind)) dots.append(el('i', `dot ${kind}`));
      }
      if (day === today) cell.setAttribute('aria-current', 'date');
      cell.append(el('span', '', String(Number(day.slice(8)))), dots);
      grid.append(cell);
    }

    const legend = el('div', 'legend');
    for (const [kind, label] of [
      ['episode', 'Episodes'],
      ['movie', 'Movies'],
    ] as const) {
      const s = el('span');
      s.append(el('i', `dot ${kind}`), label);
      legend.append(s);
    }
    return [head, ...this.failures(d.failures), grid, legend];
  }

  #dayView(day: string, items: CalendarData['items']): Node[] {
    const head = el('div', 'cal-head');
    head.append(
      this.#button('back', 'arrow-left', 'Back to the month', () => this.#go(this.#month)),
      el('h3', '', this.#name(day, { weekday: 'long', day: 'numeric', month: 'long' })),
    );
    if (!items.length) return [head, el('p', 'empty', 'Nothing comes out on this day.')];
    const list = el('div', 'list');
    const f = this.context?.format;
    for (const r of items) {
      const row = el('div', 'poster-row');
      const text = el('div', 'text');
      text.append(el('span', 'title', r.title), el('span', 'sub', r.subtitle));
      row.title = `${r.title} — ${r.subtitle}`;
      row.append(this.poster(r.poster), text);
      if (r.have) row.append(ds('colony-badge', { tone: 'up' }, 'Downloaded'));
      else if (r.kind === 'episode' && f) row.append(el('span', 'side', f.time(r.at)));
      list.append(row);
    }
    return [head, list];
  }
}

const TORRENT_STATES = {
  downloading: 'Downloading',
  stalled: 'Stalled',
  seeding: 'Seeding',
  paused: 'Paused',
  queued: 'Queued',
  checking: 'Checking',
  error: 'Error',
};

/** One unit is enough for a time left: "12 h", "25 d". */
function eta(seconds: number | null) {
  if (seconds === null) return '∞';
  const units: [number, string][] = [
    [86400, 'd'],
    [3600, 'h'],
    [60, 'min'],
  ];
  for (const [size, unit] of units)
    if (seconds >= size) return `${Math.round(seconds / size)} ${unit}`;
  return `${Math.round(seconds)} s`;
}

class Torrents extends Base<TorrentsData> {
  #filter = '';

  protected view(d: TorrentsData) {
    const f = this.context?.format;
    const speed = (n: number) => (f ? `${f.bytes(n)}/s` : `${n} B/s`);
    const ratio = (n: number) => (f ? f.number(n, { maximumFractionDigits: 2 }) : n.toFixed(2));
    const box = el('div', 'torrents');
    const shown = d.items.filter((t) => !this.#filter || t.state === this.#filter);

    const scroll = el('div', 'scroll');
    if (!shown.length) {
      scroll.append(
        el('p', 'empty', d.items.length ? 'None in this state.' : 'There are no downloads.'),
      );
    } else {
      const table = el('table');
      const head = el('tr');
      for (const [label, cls] of [
        ['Name', ''],
        ['Progress', 'c-progress'],
        ['ETA', 'c-eta'],
        ['Down', 'c-speed'],
        ['Up', 'c-speed'],
        ['Ratio', 'c-ratio'],
      ] as const) {
        const th = el('th', cls, label);
        th.scope = 'col';
        head.append(th);
      }
      const body = el('tbody');
      for (const t of shown) {
        const tr = el('tr', `s-${t.state}`);
        const state = TORRENT_STATES[t.state];
        const name = el('td');
        const dot = el('i', 'dot');
        dot.setAttribute('role', 'img');
        dot.setAttribute('aria-label', state);
        name.append(dot, t.name);
        name.title = [
          t.name,
          state,
          t.size && f ? f.bytes(t.size) : '',
          d.servers.length > 1 ? t.server : '',
        ]
          .filter(Boolean)
          .join(' — ');
        const progress = el('td', 'c-progress');
        const pg = el('div', 'pg');
        // Rounded down: 99.9% isn't done.
        pg.append(el('span', '', `${Math.floor(t.progress * 100)}%`), bar(t.progress, 'state'));
        progress.append(pg);
        const left = el('td', 'c-eta', eta(t.eta));
        left.title =
          t.eta === null
            ? 'No telling'
            : t.progress < 1
              ? 'Until it is done'
              : 'Until it stops seeding';
        tr.append(
          name,
          progress,
          left,
          el('td', 'c-speed', t.down ? speed(t.down) : '—'),
          el('td', 'c-speed', t.up ? speed(t.up) : '—'),
          el('td', 'c-ratio', t.ratio === null ? '—' : ratio(t.ratio)),
        );
        body.append(tr);
      }
      const thead = el('thead');
      thead.append(head);
      table.append(thead, body);
      scroll.append(table);
    }

    const foot = el('div', 'foot');
    const select = el('select');
    select.dataset.key = 'filter';
    select.setAttribute('aria-label', 'Show');
    const counts = new Map<string, number>();
    for (const t of d.items) counts.set(t.state, (counts.get(t.state) ?? 0) + 1);
    const all = d.items.length < d.total ? `${d.items.length} of ${d.total}` : String(d.total);
    select.append(new Option(`All (${all})`, ''));
    for (const [state, label] of Object.entries(TORRENT_STATES)) {
      const n = counts.get(state) ?? 0;
      if (n || state === this.#filter) select.append(new Option(`${label} (${n})`, state));
    }
    select.value = this.#filter;
    select.addEventListener('change', () => {
      this.#filter = select.value;
      this.toTop = true;
      this.queue();
    });
    const figure = (label: string, value: string) => {
      const s = el('span', '', `${label} `);
      s.append(el('b', '', value));
      return s;
    };
    foot.append(select, el('span', 'fill'));
    if (d.ratio !== null) foot.append(figure('Global ratio', ratio(d.ratio)));
    foot.append(figure('↓', speed(d.down)), figure('↑', speed(d.up)));
    box.append(...this.failures(d.failures), scroll, foot);
    return [box];
  }
}

const REQUEST_LABEL = {
  pending: ['Waiting', 'degraded'],
  approved: ['Approved', 'up'],
  declined: ['Declined', 'down'],
  failed: ['Failed', 'down'],
  completed: ['Completed', 'up'],
} as const;
const MEDIA_LABEL = {
  requested: ['Requested', 'accent'],
  partial: ['Partial', 'degraded'],
  available: ['Available', 'up'],
  deleted: ['Deleted', 'neutral'],
} as const;

class Requests extends Base<RequestsData> {
  protected view(d: RequestsData) {
    const pad = el('div', 'pad');
    pad.append(
      summary([
        [`${d.pending} waiting`, ''],
        d.processing ? `${d.processing} in progress` : null,
        `${d.available} available`,
      ]),
    );
    if (!d.items.length) {
      pad.append(
        el(
          'p',
          'empty',
          this.opts.show === 'pending'
            ? 'No requests are waiting for approval.'
            : 'Nobody has asked for anything yet.',
        ),
      );
      return [pad];
    }
    const list = el('div', 'list');
    for (const r of d.items) {
      const row = el('div', 'poster-row request');
      const back = this.art('back', r.backdrop, () => null);
      if (back) row.append(back);
      const text = el('div', 'text');
      const meta = el('div', 'meta');
      const [media, mediaTone] = MEDIA_LABEL[r.media];
      meta.append(r.year || 'TBD', ds('colony-badge', { tone: mediaTone }, media));
      text.append(meta, el('span', 'title', r.title));
      const right = el('div', 'right');
      if (r.by) {
        const who = el('div', 'who');
        who.append(
          this.art('avatar', r.avatar, () => el('span', 'avatar', [...r.by][0]))!,
          el('span', '', r.by),
        );
        right.append(who);
      }
      const [status, tone] = REQUEST_LABEL[r.status];
      right.append(ds('colony-badge', { tone }, status));
      row.title = [r.title, r.kind === 'tv' ? 'Series' : 'Movie', r.by, this.relative(r.at)]
        .filter(Boolean)
        .join(' — ');
      row.append(this.poster(r.poster), text, right);
      list.append(row);
    }
    pad.append(list);
    return [pad];
  }
}

class Indexers extends Base<IndexersData> {
  #testing = false;
  #message: { text: string; bad: boolean } | null = null;

  async #testAll(id: number) {
    const run = this.context?.runAction;
    if (!run || this.#testing) return;
    this.#testing = true;
    this.#message = null;
    this.queue();
    try {
      const r = await run('media.test-indexers', `integration:${id}`);
      if (r.status !== 'cancelled' && r.message)
        this.#message = { text: r.message, bad: r.status !== 'ok' || / failed /.test(r.message) };
    } catch (err) {
      this.#message = { text: (err as Error).message, bad: true };
    }
    this.#testing = false;
    this.queue();
  }

  protected view(d: IndexersData) {
    if (!d.items.length) return [el('p', 'empty', `${d.server} has no indexers.`)];
    const pad = el('div', 'pad');
    const tested = new Map(d.test?.results.map((r) => [r.id, r]));
    const bad = d.items.filter(
      (i) => i.state === 'failing' || (i.state === 'ok' && tested.get(i.id)?.ok === false),
    );
    pad.append(
      summary([
        [plural(d.items.length, 'indexer', 'indexers'), ''],
        bad.length ? [`${bad.length} failing`, 'bad'] : 'all working',
      ]),
    );
    const list = el('div', 'list');
    // Failing ones first, also those that only failed the test.
    for (const i of [...bad, ...d.items.filter((x) => !bad.includes(x))]) {
      const failing = bad.includes(i);
      const stats = [
        i.queries === null ? '' : plural(i.queries, 'query', 'queries'),
        i.grabs === null ? '' : plural(i.grabs, 'grab', 'grabs'),
        i.responseMs === null ? '' : `${i.responseMs} ms`,
      ].filter(Boolean);
      const failedTest = tested.get(i.id)?.ok === false ? tested.get(i.id)!.message : '';
      const why =
        i.state === 'failing'
          ? `Failing; next try ${this.relative(i.until ?? '') || 'later'}`
          : 'Failed the test';
      const sub = !failing ? '' : [why, failedTest].filter(Boolean).join(' — ');
      const row = el('div', `indexer ${i.state === 'off' ? 'off' : ''}`.trim());
      const text = item(i.name, '', sub);
      text.title = [i.name, sub, stats.join(' · ')].filter(Boolean).join(' — ');
      if (failing) text.querySelector('.sub')?.classList.add('bad');
      const mark = el('span', i.state === 'off' ? 'off' : failing ? 'bad' : 'good');
      mark.append(
        i.state === 'off'
          ? icon('minus', 16, 'Switched off')
          : failing
            ? icon('alert', 16, 'Failing')
            : icon('check', 16, 'Working'),
      );
      row.append(text, mark);
      list.append(row);
    }
    pad.append(list);

    if (this.context?.runAction && !this.context.readOnly) {
      if (this.#message)
        pad.append(el('p', this.#message.bad ? 'fail' : 'summary', this.#message.text));
      const b = ds(
        'colony-button',
        { size: 'sm', class: 'wide-button', ...(this.#testing ? { loading: '' } : {}) },
        this.#testing ? 'Testing…' : 'Test all',
      );
      b.addEventListener('click', () => void this.#testAll(d.integrationId));
      pad.append(b);
    }
    return [pad];
  }
}

export function register() {
  customElements.define('colony-media-streams', Streams);
  customElements.define('colony-media-history', History);
  customElements.define('colony-media-popular', Popular);
  customElements.define('colony-media-alerts', Alerts);
  customElements.define('colony-media-library', Library);
  customElements.define('colony-media-upcoming', Upcoming);
  customElements.define('colony-media-queue', Queue);
  customElements.define('colony-media-wanted', Wanted);
  customElements.define('colony-media-calendar', Calendar);
  customElements.define('colony-media-torrents', Torrents);
  customElements.define('colony-media-requests', Requests);
  customElements.define('colony-media-indexers', Indexers);
}
