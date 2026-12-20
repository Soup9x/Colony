import type { Format, WidgetElementContext } from '@colony/sdk';
import type { CalendarData, FeedData, NoteData } from './backend.ts';
import { renderMarkdown } from './markdown.ts';
import type { Sky, WeatherData } from './weather.ts';

/**
 * Essentials in the browser: ten widget elements built from design-system tokens. Text goes in
 * through textContent (notes through a DOM-building Markdown renderer).
 */

type Opts = Record<string, unknown>;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** An icon reference (`di:…`, upload, http(s) URL) as an image URL. */
export function iconSrc(ref: unknown): string | null {
  if (typeof ref !== 'string' || !ref) return null;
  const m = /^(di|sh|si):([a-z0-9][a-z0-9._-]*\.(?:svg|png|webp))$/.exec(ref);
  if (m) return `/icons/${m[1]}/${m[2]}`;
  if (/^\/uploads\/[0-9a-f]{64}\.(png|jpe?g|webp|gif)$/.test(ref)) return ref;
  if (/^https?:\/\//i.test(ref)) return ref;
  return null;
}

const httpUrl = (s: unknown) => (typeof s === 'string' && /^https?:\/\//i.test(s) ? s : null);

const BASE_CSS = `
  :host { display: block; height: 100%; box-sizing: border-box; color: var(--colony-color-text);
    font-size: var(--colony-text-sm); }
  .pad { padding: var(--colony-space-3); box-sizing: border-box; height: 100%; }
  .muted { color: var(--colony-color-text-muted); }
  .empty { color: var(--colony-color-text-muted); padding: var(--colony-space-3); }
  a { color: inherit; }
  a:focus-visible, button:focus-visible, input:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; }
`;

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Widget extends HTMLElement {
  #options: Opts = {};
  #data: unknown = null;
  #size = '2x2';
  #context: WidgetElementContext | null = null;
  #status = 'ok';
  protected readonly root = this.attachShadow({ mode: 'open' });
  #queued = false;

  protected abstract css: string;
  protected abstract view(): Node | Node[];

  get options(): Opts {
    return this.#options;
  }
  set options(v: Opts) {
    this.#options = v ?? {};
    this.queue();
  }
  get data(): unknown {
    return this.#data;
  }
  set data(v: unknown) {
    this.#data = v;
    this.queue();
  }
  get size(): string {
    return this.#size;
  }
  set size(v: string) {
    this.#size = v || '2x2';
    this.queue();
  }
  get context(): WidgetElementContext | null {
    return this.#context;
  }
  set context(v: WidgetElementContext | null) {
    this.#context = v;
    this.queue();
  }
  get status(): string {
    return this.#status;
  }
  set status(v: string) {
    this.#status = v;
    this.queue();
  }

  protected get format(): Format | undefined {
    return this.context?.format;
  }
  protected get cells(): { w: number; h: number } {
    const [w = 2, h = 2] = this.size.split('x').map(Number);
    return { w, h };
  }

  connectedCallback() {
    this.queue();
  }

  protected queue() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      if (this.isConnected) this.render();
    });
  }

  protected render() {
    const style = el('style');
    style.textContent = BASE_CSS + this.css;
    const v = this.view();
    this.root.replaceChildren(style, ...(Array.isArray(v) ? v : [v]));
  }
}

// ---- Clock -----------------------------------------------------------------------------

class Clock extends Widget {
  #timer: ReturnType<typeof setTimeout> | undefined;
  protected css = `
    .clocks { display: flex; height: 100%; align-items: center; justify-content: space-around;
      gap: var(--colony-space-3); padding: var(--colony-space-2) var(--colony-space-3); box-sizing: border-box; flex-wrap: wrap; }
    .clock { display: flex; flex-direction: column; align-items: center; min-width: 0; }
    .time { font-size: clamp(var(--colony-text-lg), 9cqi, 3.2rem); font-weight: var(--colony-weight-medium);
      font-variant-numeric: tabular-nums; line-height: 1.1; letter-spacing: -0.01em; }
    .many .time { font-size: var(--colony-text-xl); }
    .label, .date { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); white-space: nowrap; }
    :host { container-type: inline-size; }
  `;

  connectedCallback() {
    super.connectedCallback();
    this.tick();
  }
  disconnectedCallback() {
    clearTimeout(this.#timer);
  }
  private tick() {
    this.render();
    const ms = this.options.seconds ? 1000 - (Date.now() % 1000) : 60_000 - (Date.now() % 60_000);
    this.#timer = setTimeout(() => this.isConnected && this.tick(), ms + 5);
  }

  protected view() {
    const prefs = this.format?.prefs;
    const zones = String(this.options.zones ?? '')
      .split(',')
      .map((z) => z.trim())
      .filter(Boolean)
      .slice(0, 8);
    const labels = String(this.options.labels ?? '')
      .split(',')
      .map((l) => l.trim());
    const tf = this.options.timeFormat;
    const hour12 = tf === '12h' ? true : tf === '24h' ? false : prefs?.timeFormat === '12h';
    const list = zones.length ? zones : [prefs?.timezone ?? undefined];
    const now = new Date();
    const wrap = el('div', `clocks${list.length > 1 ? ' many' : ''}`);
    list.forEach((zone, i) => {
      const box = el('div', 'clock');
      let time: string;
      let date: string;
      try {
        time = new Intl.DateTimeFormat(undefined, {
          timeZone: zone,
          hour: 'numeric',
          minute: '2-digit',
          ...(this.options.seconds ? { second: '2-digit' } : {}),
          hour12,
        }).format(now);
        date = new Intl.DateTimeFormat(undefined, {
          timeZone: zone,
          weekday: 'short',
          day: 'numeric',
          month: 'short',
        }).format(now);
      } catch {
        time = '--:--';
        date = `Unknown time zone "${zone}"`;
      }
      box.append(el('span', 'time', time));
      const label =
        labels[i] || (zones.length ? (zone ?? '').split('/').pop()!.replace(/_/g, ' ') : '');
      if (label) box.append(el('span', 'label', label));
      if (this.options.date !== false) box.append(el('span', 'date', date));
      box.setAttribute('role', 'timer');
      wrap.append(box);
    });
    return wrap;
  }
}

// ---- Weather ---------------------------------------------------------------------------

const SKY_PATHS: Record<Sky | 'night', string> = {
  clear:
    '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>',
  night: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  partly:
    '<path d="M9 3.5v1.5M3.5 9H5M5 5l1 1M13 5l-1 1"/><path d="M6.3 11.2A3.5 3.5 0 1 1 12.6 8"/><path d="M8 20h9a4 4 0 0 0 .5-8 5 5 0 0 0-9.6 1.6A3.2 3.2 0 0 0 8 20z"/>',
  cloudy: '<path d="M7 19h10.5a4.5 4.5 0 0 0 .4-9 6 6 0 0 0-11.6 2A3.6 3.6 0 0 0 7 19z"/>',
  fog: '<path d="M7 14h10.5a4 4 0 0 0 .3-8 5.5 5.5 0 0 0-10.6 1.8"/><path d="M4 17h16M6 20.5h12"/>',
  drizzle:
    '<path d="M7 15h10.5a4.5 4.5 0 0 0 .4-9 6 6 0 0 0-11.6 2A3.6 3.6 0 0 0 7 15z"/><path d="M9 18v1M13 18v1M17 18v1"/>',
  rain: '<path d="M7 15h10.5a4.5 4.5 0 0 0 .4-9 6 6 0 0 0-11.6 2A3.6 3.6 0 0 0 7 15z"/><path d="M8.5 17.5l-1 3M12.5 17.5l-1 3M16.5 17.5l-1 3"/>',
  snow: '<path d="M7 15h10.5a4.5 4.5 0 0 0 .4-9 6 6 0 0 0-11.6 2A3.6 3.6 0 0 0 7 15z"/><path d="M8 19h.01M12 18h.01M16 19h.01M10 21.5h.01M14 21.5h.01"/>',
  storm:
    '<path d="M7 15h10.5a4.5 4.5 0 0 0 .4-9 6 6 0 0 0-11.6 2A3.6 3.6 0 0 0 7 15z"/><path d="M12.5 15l-2 3.5h3l-2 3.5"/>',
};

function skyIcon(sky: Sky, isDay = true, size = 24): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  // Fixed path data from SKY_PATHS (no user input), parsed as SVG.
  const doc = new DOMParser().parseFromString(
    `<svg xmlns="${ns}">${SKY_PATHS[sky === 'clear' && !isDay ? 'night' : sky]}</svg>`,
    'image/svg+xml',
  );
  svg.append(...[...doc.documentElement.childNodes].map((n) => document.importNode(n, true)));
  svg.classList.add(`sky-${sky}`);
  return svg;
}

class Weather extends Widget {
  protected css = `
    :host { container-type: size; }
    .wx { display: flex; flex-direction: column; gap: var(--colony-space-2); height: 100%;
      padding: var(--colony-space-3); box-sizing: border-box; justify-content: center; }
    .now { display: flex; align-items: center; gap: var(--colony-space-3); }
    .now svg { color: var(--colony-color-accent); flex: none; }
    .now svg.sky-clear { color: var(--colony-color-warning, var(--colony-color-accent)); }
    .temp { font-size: clamp(var(--colony-text-xl), 14cqmin, 2.6rem); font-weight: var(--colony-weight-medium); line-height: 1; }
    .meta { display: flex; flex-direction: column; min-width: 0; }
    .place { font-weight: var(--colony-weight-medium); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .days { display: grid; grid-template-columns: repeat(auto-fit, minmax(44px, 1fr)); gap: var(--colony-space-1);
      border-top: 1px solid var(--colony-color-border); padding-top: var(--colony-space-2); }
    .day { display: flex; flex-direction: column; align-items: center; gap: 2px; font-size: var(--colony-text-xs); }
    .day svg { color: var(--colony-color-text-muted); }
    .lo { color: var(--colony-color-text-muted); }
    @container (max-height: 120px) { .days { display: none; } }
  `;

  /** `4°C`, or `4°` when compact; in the widget's unit or the user's. */
  private temp(c: number | null | undefined, compact = false): string {
    if (typeof c !== 'number' || !Number.isFinite(c)) return '–';
    const o = this.options.unit;
    const unit = o === 'C' || o === 'F' ? o : (this.format?.prefs?.temperatureUnit ?? 'C');
    const v = Math.round(unit === 'F' ? (c * 9) / 5 + 32 : c);
    return compact ? `${v}°` : `${v}°${unit}`;
  }

  protected view() {
    const d = this.data as WeatherData | null;
    if (!d) return el('div', 'empty', this.status === 'error' ? '' : '…');
    const wrap = el('div', 'wx');
    const now = el('div', 'now');
    const { w, h } = this.cells;
    now.append(skyIcon(d.current.sky, d.current.isDay, h > 1 ? 44 : 30));
    now.append(el('span', 'temp', this.temp(d.current.tempC)));
    const meta = el('div', 'meta');
    meta.append(el('span', 'place', d.place));
    meta.append(el('span', 'muted', d.current.text));
    if (w >= 3 && Number.isFinite(d.current.feelsC))
      meta.append(
        el(
          'span',
          'muted',
          `Feels like ${this.temp(d.current.feelsC)} · ${Math.round(d.current.humidity)}% humidity`,
        ),
      );
    now.append(meta);
    wrap.append(now);
    const days = d.days.slice(0, Math.max(0, w * 2 - 1));
    if (h > 1 && days.length) {
      const row = el('div', 'days');
      for (const day of days) {
        const cell = el('div', 'day');
        const name = new Intl.DateTimeFormat(undefined, {
          weekday: 'short',
          timeZone: 'UTC',
        }).format(new Date(`${day.date}T12:00:00Z`));
        cell.append(el('span', 'muted', name), skyIcon(day.sky, true, 18));
        const t = el('span');
        t.append(
          el('span', '', this.temp(day.maxC, true)),
          ' ',
          el('span', 'lo', this.temp(day.minC, true)),
        );
        cell.append(t);
        cell.title = day.text;
        row.append(cell);
      }
      wrap.append(row);
    }
    wrap.setAttribute('aria-label', `${d.place}: ${this.temp(d.current.tempC)}, ${d.current.text}`);
    return wrap;
  }
}

// ---- Search bar ------------------------------------------------------------------------

const ENGINES: Record<string, { name: string; url: string }> = {
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q={q}' },
  google: { name: 'Google', url: 'https://www.google.com/search?q={q}' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q={q}' },
  startpage: { name: 'Startpage', url: 'https://www.startpage.com/sp/search?query={q}' },
  kagi: { name: 'Kagi', url: 'https://kagi.com/search?q={q}' },
};

class SearchBar extends Widget {
  protected css = `
    form { display: flex; align-items: center; height: 100%; padding: var(--colony-space-2); box-sizing: border-box; gap: var(--colony-space-2); }
    input { flex: 1; min-width: 0; font: inherit; font-size: var(--colony-text-md, var(--colony-text-sm)); color: var(--colony-color-text);
      background: var(--colony-color-surface-raised, var(--colony-color-surface)); border: 1px solid var(--colony-color-border);
      border-radius: var(--colony-radius); padding: var(--colony-space-2) var(--colony-space-3); height: 100%; max-height: 44px; box-sizing: border-box; }
    input:focus { outline: 2px solid var(--colony-color-focus); outline-offset: 0; border-color: transparent; }
  `;
  // Keep typed text across re-renders.
  #input: HTMLInputElement | null = null;

  protected view() {
    const o = this.options;
    const custom =
      typeof o.custom === 'string' && /^https?:\/\/.*\{q\}/.test(o.custom) ? o.custom : null;
    const engine =
      o.engine === 'custom' && custom
        ? { name: new URL(custom.replace('{q}', '')).hostname, url: custom }
        : (ENGINES[String(o.engine)] ?? ENGINES.duckduckgo!);
    const form = el('form');
    form.setAttribute('role', 'search');
    const input = this.#input ?? el('input');
    this.#input = input;
    input.type = 'search';
    input.name = 'q';
    input.placeholder = `Search ${engine.name}`;
    input.setAttribute('aria-label', `Search ${engine.name}`);
    input.autocomplete = 'off';
    form.append(input);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = input.value.trim();
      if (!q) return;
      const url = engine.url.replace('{q}', encodeURIComponent(q));
      if (o.newTab) window.open(url, '_blank', 'noopener,noreferrer');
      else window.location.assign(url);
    });
    return form;
  }
}

// ---- Bookmarks -------------------------------------------------------------------------

export function parseLinks(text: unknown): { name: string; url: string; icon: string | null }[] {
  if (typeof text !== 'string') return [];
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .flatMap((l) => {
      const parts = l.split('|').map((p) => p.trim());
      const url = parts.find((p) => /^https?:\/\//i.test(p));
      if (!url) return [];
      const rest = parts.filter((p) => p !== url);
      return [{ name: rest[0] || new URL(url).hostname, url, icon: iconSrc(rest[1]) }];
    })
    .slice(0, 200);
}

const favicon = (url: string) => {
  try {
    return `${new URL(url).origin}/favicon.ico`;
  } catch {
    return null;
  }
};

/** No favicon: the name's first letter or digit, else a generic link icon. */
export function fallbackIcon(name: string): HTMLElement {
  const span = el('span', 'fallback');
  span.setAttribute('aria-hidden', 'true');
  const first = /[\p{L}\p{N}]/u.exec(name)?.[0];
  if (first) span.textContent = first;
  else {
    const icon = document.createElement('colony-icon');
    icon.setAttribute('name', 'link');
    icon.setAttribute('size', '12');
    span.append(icon);
  }
  return span;
}

class Bookmarks extends Widget {
  protected css = `
    ul { list-style: none; margin: 0; padding: var(--colony-space-1) var(--colony-space-2) var(--colony-space-2); }
    li a { display: flex; align-items: center; gap: var(--colony-space-2); padding: var(--colony-space-1) var(--colony-space-2);
      border-radius: var(--colony-radius-sm); text-decoration: none; min-width: 0; }
    li a:hover { background: var(--colony-color-surface-raised, var(--colony-color-hover)); color: var(--colony-color-accent); }
    img, .fallback { width: 16px; height: 16px; flex: none; border-radius: 3px; object-fit: contain; }
    .fallback { display: inline-grid; place-items: center; font-size: 10px; font-weight: var(--colony-weight-medium);
      line-height: 1; background: var(--colony-color-accent); color: var(--colony-color-accent-contrast);
      text-transform: uppercase; }
    .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    ul.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(72px, 1fr)); gap: var(--colony-space-1); }
    .grid a { flex-direction: column; text-align: center; padding: var(--colony-space-2) var(--colony-space-1); font-size: var(--colony-text-xs); }
    .grid img, .grid .fallback { width: 28px; height: 28px; font-size: var(--colony-text-sm); border-radius: var(--colony-radius-sm); }
    .grid .name { max-width: 100%; }
  `;
  protected view() {
    const links = parseLinks(this.options.links);
    if (!links.length) return el('div', 'empty', 'Add links in the widget settings.');
    const ul = el('ul', this.options.layout === 'grid' ? 'grid' : '');
    for (const l of links) {
      const a = el('a');
      a.href = l.url;
      if (this.options.newTab !== false) {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
      const src = l.icon ?? favicon(l.url);
      if (src) {
        const img = el('img');
        img.src = src;
        img.alt = '';
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', () => img.replaceWith(fallbackIcon(l.name)));
        // Some sites answer /favicon.ico with a blank 1×1 image: that's no icon either.
        img.addEventListener('load', () => {
          if (img.naturalWidth <= 1 || img.naturalHeight <= 1)
            img.replaceWith(fallbackIcon(l.name));
        });
        a.append(img);
      } else a.append(fallbackIcon(l.name));
      a.append(el('span', 'name', l.name));
      const li = el('li');
      li.append(a);
      ul.append(li);
    }
    return ul;
  }
}

// ---- Notes -----------------------------------------------------------------------------

class Notes extends Widget {
  #editing = false;
  #saving = false;
  #error: string | null = null;
  #draft = '';
  /** Shown until the next data push after a save. */
  #local: NoteData | null = null;
  #area: HTMLTextAreaElement | null = null;

  protected css = `
    .note { height: 100%; box-sizing: border-box; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3);
      overflow: auto; line-height: 1.5; position: relative; }
    .note > :first-child { margin-top: 0; }
    h3, h4, h5, h6 { margin: var(--colony-space-3) 0 var(--colony-space-1); font-size: var(--colony-text-md, var(--colony-text-sm)); }
    h3 { font-size: var(--colony-text-lg); }
    p, ul, ol, blockquote, pre { margin: 0 0 var(--colony-space-2); }
    ul, ol { padding-left: var(--colony-space-5); }
    li.task { list-style: none; margin-left: calc(-1 * var(--colony-space-4)); }
    li.task input { margin: 0 var(--colony-space-1) 0 0; vertical-align: middle; }
    blockquote { border-left: 3px solid var(--colony-color-border); padding-left: var(--colony-space-3); color: var(--colony-color-text-muted); }
    code { font-family: var(--colony-font-mono); font-size: 0.92em; background: var(--colony-color-surface-raised, var(--colony-color-border));
      padding: 0 3px; border-radius: 3px; }
    pre { background: var(--colony-color-surface-raised, var(--colony-color-border)); padding: var(--colony-space-2); border-radius: var(--colony-radius-sm); overflow: auto; }
    pre code { background: none; padding: 0; }
    hr { border: 0; border-top: 1px solid var(--colony-color-border); }
    a { color: var(--colony-color-accent); }
    .edit { position: absolute; top: var(--colony-space-1); right: var(--colony-space-1); opacity: 0; transition: opacity var(--colony-motion-fast) var(--colony-ease); }
    :host(:hover) .edit, .edit:focus-within, .empty-note .edit { opacity: 1; }
    .editor { display: flex; flex-direction: column; height: 100%; padding: var(--colony-space-2); box-sizing: border-box; gap: var(--colony-space-2); }
    textarea { flex: 1; resize: none; font: inherit; font-family: var(--colony-font-mono); font-size: var(--colony-text-sm);
      color: var(--colony-color-text); background: var(--colony-color-surface); border: 1px solid var(--colony-color-border);
      border-radius: var(--colony-radius-sm); padding: var(--colony-space-2); }
    .row { display: flex; gap: var(--colony-space-2); align-items: center; justify-content: flex-end; }
    .error { color: var(--colony-color-down); margin-right: auto; font-size: var(--colony-text-xs); }
    .placeholder { color: var(--colony-color-text-muted); }
  `;

  private button(text: string, variant: string, onClick: () => void) {
    const b = document.createElement('colony-button');
    b.textContent = text;
    b.setAttribute('variant', variant);
    b.setAttribute('size', 'sm');
    b.addEventListener('click', onClick);
    return b;
  }

  private current(): NoteData {
    const fromServer = this.data as NoteData | null;
    if (this.#local && (!fromServer?.updatedAt || fromServer.updatedAt < this.#local.updatedAt!))
      return this.#local;
    return fromServer ?? { text: '', updatedAt: null };
  }

  private async save() {
    const run = this.context?.runAction;
    if (!run || !this.context) return;
    this.#saving = true;
    this.#error = null;
    this.render();
    try {
      const r = await run('essentials.save-note', null, {
        widgetId: this.context.widgetId,
        text: this.#draft,
      });
      if (r.status !== 'ok') throw new Error(r.message ?? 'Saving failed.');
      this.#local = (r.data as NoteData | undefined) ?? {
        text: this.#draft,
        updatedAt: new Date().toISOString(),
      };
      this.#editing = false;
    } catch (err) {
      this.#error = (err as Error).message;
    } finally {
      this.#saving = false;
      this.render();
    }
  }

  protected view() {
    const note = this.current();
    const canEdit = Boolean(this.context?.runAction) && !this.context?.readOnly;
    if (this.#editing && canEdit) {
      const box = el('div', 'editor');
      // One text box for the whole edit: every data push re-renders the widget, and a new
      // box each time put the caret at the end while typing.
      const kept = this.#area;
      const was = kept && {
        start: kept.selectionStart,
        end: kept.selectionEnd,
        top: kept.scrollTop,
        focused: this.root.activeElement === kept,
      };
      const area = kept ?? el('textarea');
      if (!kept) {
        this.#area = area;
        area.value = this.#draft;
        area.maxLength = 20_000;
        area.setAttribute('aria-label', 'Note (Markdown)');
        area.addEventListener('input', () => (this.#draft = area.value));
        area.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void this.save();
          if (e.key === 'Escape') {
            this.#editing = false;
            this.render();
          }
        });
      }
      const row = el('div', 'row');
      if (this.#error) row.append(el('span', 'error', this.#error));
      row.append(
        this.button('Cancel', 'ghost', () => {
          this.#editing = false;
          this.render();
        }),
        this.button(this.#saving ? 'Saving…' : 'Save', 'primary', () => void this.save()),
      );
      box.append(area, row);
      queueMicrotask(() => {
        if (!area.isConnected) return;
        if (!was || was.focused) area.focus();
        if (was) {
          area.setSelectionRange(was.start, was.end);
          area.scrollTop = was.top;
        }
      });
      return box;
    }
    this.#area = null;
    const wrap = el('div', `note${note.text.trim() ? '' : ' empty-note'}`);
    if (note.text.trim()) wrap.append(renderMarkdown(note.text));
    else
      wrap.append(
        el(
          'p',
          'placeholder',
          canEdit ? 'An empty note. Edit it to write something.' : 'An empty note.',
        ),
      );
    if (canEdit) {
      const edit = el('div', 'edit');
      edit.append(
        this.button('Edit', 'ghost', () => {
          this.#draft = note.text;
          this.#editing = true;
          this.render();
        }),
      );
      wrap.append(edit);
    }
    return wrap;
  }
}

// ---- Web page (iframe) -----------------------------------------------------------------

class Frame extends Widget {
  #timer: ReturnType<typeof setInterval> | undefined;
  #key = '';
  protected css = `iframe { width: 100%; height: 100%; border: 0; display: block; border-radius: inherit; background: var(--colony-color-surface); }`;

  disconnectedCallback() {
    clearInterval(this.#timer);
    this.#key = '';
  }

  protected render() {
    // Rebuilding the iframe reloads it: only do so when its settings change.
    const key = JSON.stringify([this.options.url, this.options.scripts, this.options.refreshMin]);
    if (key === this.#key) return;
    this.#key = key;
    super.render();
    clearInterval(this.#timer);
    const min = Number(this.options.refreshMin) || 0;
    const url = httpUrl(this.options.url);
    if (min > 0 && url) {
      this.#timer = setInterval(() => {
        const f = this.root.querySelector('iframe');
        if (f) f.setAttribute('src', f.getAttribute('src') ?? url);
      }, min * 60_000);
    }
  }

  protected view() {
    const url = httpUrl(this.options.url);
    if (!url) return el('div', 'empty', 'Set the address in the widget settings.');
    const f = el('iframe');
    f.src = url;
    f.title = this.getAttribute('aria-label') ?? new URL(url).hostname;
    f.loading = 'lazy';
    f.referrerPolicy = 'no-referrer';
    f.setAttribute(
      'sandbox',
      this.options.scripts === false
        ? ''
        : 'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads',
    );
    return f;
  }
}

// ---- RSS -------------------------------------------------------------------------------

class Rss extends Widget {
  protected css = `
    ol { list-style: none; margin: 0; padding: 0 var(--colony-space-3) var(--colony-space-2); }
    li { padding: var(--colony-space-2) 0; border-bottom: 1px solid var(--colony-color-border); }
    li:last-child { border-bottom: 0; }
    a { text-decoration: none; font-weight: var(--colony-weight-medium); display: -webkit-box; -webkit-line-clamp: 2;
      -webkit-box-orient: vertical; overflow: hidden; }
    a:hover { color: var(--colony-color-accent); }
    .meta, .sum { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
    .sum { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; margin-top: 2px; }
    .feed { padding: var(--colony-space-2) var(--colony-space-3) 0; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
  `;
  protected view() {
    const d = this.data as FeedData | null;
    if (!d) return el('div', 'empty', '…');
    if (!d.items.length) return el('div', 'empty', 'This feed has no items.');
    const nodes: Node[] = [];
    if (d.title) nodes.push(el('div', 'feed', d.title));
    const ol = el('ol');
    for (const it of d.items) {
      const li = el('li');
      const a = el('a', '', it.title);
      if (it.link) {
        a.href = it.link;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
      li.append(a);
      if (it.date)
        li.append(el('div', 'meta', this.format?.relative(it.date) ?? it.date.slice(0, 10)));
      if (this.options.summary && it.summary) li.append(el('div', 'sum', it.summary));
      ol.append(li);
    }
    nodes.push(ol);
    return nodes;
  }
}

// ---- Calendar --------------------------------------------------------------------------

class Calendar extends Widget {
  protected css = `
    .cal { padding: 0 var(--colony-space-3) var(--colony-space-2); }
    h4 { margin: var(--colony-space-3) 0 var(--colony-space-1); font-size: var(--colony-text-xs); text-transform: uppercase;
      letter-spacing: 0.04em; color: var(--colony-color-text-muted); font-weight: var(--colony-weight-medium); }
    h4.today { color: var(--colony-color-accent); }
    ul { list-style: none; margin: 0; padding: 0; }
    li { display: grid; grid-template-columns: 4.5em 1fr; gap: var(--colony-space-2); padding: 3px 0; }
    .when { color: var(--colony-color-text-muted); font-variant-numeric: tabular-nums; font-size: var(--colony-text-xs); padding-top: 1px; }
    .what { min-width: 0; }
    .title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block; }
    .where { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
  `;
  protected view() {
    const d = this.data as CalendarData | null;
    if (!d) return el('div', 'empty', '…');
    if (!d.events.length) return el('div', 'empty', 'Nothing coming up.');
    const prefs = this.format?.prefs;
    const zone = prefs?.timezone;
    const dayKey = (iso: string, allDay: boolean) =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: allDay ? 'UTC' : zone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(iso));
    const today = dayKey(new Date().toISOString(), false);
    const tomorrow = dayKey(new Date(Date.now() + 86_400_000).toISOString(), false);
    const wrap = el('div', 'cal');
    let lastDay = '';
    let list: HTMLUListElement | null = null;
    for (const e of d.events) {
      // An all-day event that began earlier still shows under today.
      let key = dayKey(e.start, e.allDay);
      if (key < today) key = today;
      if (key !== lastDay) {
        lastDay = key;
        const label =
          key === today
            ? 'Today'
            : key === tomorrow
              ? 'Tomorrow'
              : new Intl.DateTimeFormat(undefined, {
                  weekday: 'long',
                  day: 'numeric',
                  month: 'short',
                  timeZone: 'UTC',
                }).format(new Date(`${key}T12:00:00Z`));
        wrap.append(el('h4', key === today ? 'today' : '', label));
        list = el('ul');
        wrap.append(list);
      }
      const li = el('li');
      const when = e.allDay
        ? 'All day'
        : new Intl.DateTimeFormat(undefined, {
            timeZone: zone,
            hour: 'numeric',
            minute: '2-digit',
            hour12: prefs?.timeFormat === '12h',
          }).format(new Date(e.start));
      li.append(el('span', 'when', when));
      const what = el('span', 'what');
      what.append(el('span', 'title', e.title));
      if (e.location) what.append(el('span', 'where', e.location));
      what.title = e.location ? `${e.title} — ${e.location}` : e.title;
      li.append(what);
      list!.append(li);
    }
    return wrap;
  }
}

// ---- Image -----------------------------------------------------------------------------

class Picture extends Widget {
  #timer: ReturnType<typeof setInterval> | undefined;
  #key = '';
  protected css = `
    a, .frame { display: block; width: 100%; height: 100%; }
    img { width: 100%; height: 100%; display: block; border-radius: inherit; }
  `;
  disconnectedCallback() {
    clearInterval(this.#timer);
    this.#key = '';
  }
  protected render() {
    const key = JSON.stringify([
      this.options.src,
      this.options.fit,
      this.options.refreshSec,
      this.options.link,
      this.options.alt,
    ]);
    if (key === this.#key) return;
    this.#key = key;
    super.render();
    clearInterval(this.#timer);
    const sec = Number(this.options.refreshSec) || 0;
    const src = iconSrc(this.options.src);
    if (sec > 0 && src) {
      this.#timer = setInterval(
        () => {
          const img = this.root.querySelector('img');
          if (!img) return;
          const u = new URL(src, location.href);
          u.searchParams.set('_colony', String(Date.now()));
          img.src = u.toString();
        },
        Math.max(5, sec) * 1000,
      );
    }
  }
  protected view() {
    const src = iconSrc(this.options.src);
    if (!src) return el('div', 'empty', 'Choose an image in the widget settings.');
    const img = el('img');
    img.src = src;
    img.alt = typeof this.options.alt === 'string' ? this.options.alt : '';
    img.style.objectFit = this.options.fit === 'contain' ? 'contain' : 'cover';
    img.referrerPolicy = 'no-referrer';
    const link = httpUrl(this.options.link);
    if (!link) {
      const f = el('div', 'frame');
      f.append(img);
      return f;
    }
    const a = el('a');
    a.href = link;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.append(img);
    return a;
  }
}

// ---- Spacer ----------------------------------------------------------------------------

class Spacer extends Widget {
  protected css = `
    .sp { height: 100%; display: flex; align-items: center; gap: var(--colony-space-3); padding: 0 var(--colony-space-1); }
    .line { flex: 1; border-top: 1px solid var(--colony-color-border); }
    .label { font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.06em; color: var(--colony-color-text-muted);
      font-weight: var(--colony-weight-medium); white-space: nowrap; }
  `;
  protected view() {
    const wrap = el('div', 'sp');
    const style = this.options.style ?? 'line';
    if (style === 'blank') {
      wrap.setAttribute('aria-hidden', 'true');
      return wrap;
    }
    const label = typeof this.options.label === 'string' ? this.options.label.trim() : '';
    if (style === 'label' && label) wrap.append(el('span', 'label', label));
    wrap.append(el('span', 'line'));
    wrap.setAttribute('role', 'separator');
    return wrap;
  }
}

export function register() {
  const defs: [string, CustomElementConstructor][] = [
    ['clock', Clock],
    ['weather', Weather],
    ['search', SearchBar],
    ['bookmarks', Bookmarks],
    ['notes', Notes],
    ['iframe', Frame],
    ['rss', Rss],
    ['calendar', Calendar],
    ['image', Picture],
    ['spacer', Spacer],
  ];
  for (const [name, cls] of defs) customElements.define(`colony-essentials-${name}`, cls);
}
