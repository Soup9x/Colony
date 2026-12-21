import type { ElementContext } from '@colony/sdk';
import type {
  IndexersData,
  LibraryData,
  QueueData,
  RequestsData,
  StreamsData,
  UpcomingData,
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
  .n .v { font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); line-height: 1.2; }
`;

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
  set options(_v: unknown) {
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
      const scroll = this.root.querySelector('.list')?.scrollTop ?? 0;
      this.root.replaceChildren(style, ...(this.data ? this.view(this.data) : []));
      const list = this.root.querySelector('.list');
      if (list && scroll) list.scrollTop = scroll;
    });
  }
  protected abstract view(d: D): Node[];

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
        [s.subtitle, who, s.transcoding ? 'converting' : ''].filter(Boolean).join(' · '),
      );
      row.append(bar(s.progress, s.state === 'paused' ? 'paused' : ''));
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
      pad.append(el('p', 'empty', 'No requests are waiting for approval.'));
      return [pad];
    }
    const list = el('div', 'list');
    for (const r of d.items) {
      list.append(
        item(
          r.title,
          this.relative(r.at),
          [r.kind === 'tv' ? 'Series' : 'Movie', r.by].filter(Boolean).join(' · '),
        ),
      );
    }
    pad.append(list);
    return [pad];
  }
}

class Indexers extends Base<IndexersData> {
  protected view(d: IndexersData) {
    if (!d.items.length) return [el('p', 'empty', `${d.server} has no indexers.`)];
    const pad = el('div', 'pad');
    pad.append(
      summary([
        [plural(d.items.length, 'indexer', 'indexers'), ''],
        d.failing ? [`${d.failing} failing`, 'bad'] : 'all working',
      ]),
    );
    const list = el('div', 'list');
    for (const i of d.items) {
      const stats = [
        i.queries === null ? '' : plural(i.queries, 'query', 'queries'),
        i.grabs === null ? '' : plural(i.grabs, 'grab', 'grabs'),
        i.responseMs === null ? '' : `${i.responseMs} ms`,
      ].filter(Boolean);
      const sub =
        i.state === 'failing'
          ? `Failing; next try ${this.relative(i.until ?? '') || 'later'}`
          : stats.join(' · ');
      const row = item(
        i.name,
        i.state === 'ok' ? '' : i.state,
        sub,
        i.state === 'failing' ? 'bad' : '',
      );
      if (i.state === 'failing') row.querySelector('.sub')?.classList.add('bad');
      list.append(row);
    }
    pad.append(list);
    return [pad];
  }
}

export function register() {
  customElements.define('colony-media-streams', Streams);
  customElements.define('colony-media-library', Library);
  customElements.define('colony-media-upcoming', Upcoming);
  customElements.define('colony-media-queue', Queue);
  customElements.define('colony-media-requests', Requests);
  customElements.define('colony-media-indexers', Indexers);
}
