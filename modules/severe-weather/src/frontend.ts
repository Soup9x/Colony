import type { WidgetElementContext } from '@colony/sdk';
import type { AlertsData } from './backend.ts';
import type { Hazard } from './nws.ts';

/**
 * The widget and the page with every word, drawn with design-system tokens; text goes in through
 * textContent. The shell draws the error and stale states around them.
 */

type Shown = AlertsData['alerts'][number];
type Child = Node | string | null | undefined | false;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...children: Child[]) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...children.filter((c): c is Node | string => !!c));
  return e;
}

const CLOUD = '<path d="M14 33a9 9 0 01-1-17.9A12.5 12.5 0 0137 18a7.6 7.6 0 01-1 15z"/>';
const DRAWINGS: Record<Hazard | 'calm', string> = {
  tornado:
    '<path d="M8 9h32M11 15h27M15 21h20M19 27h13M22 33h8M24 39h4"/><path class="faint" d="M5 21h4M40 27h4M12 35h4"/>',
  storm: `${CLOUD}<path class="solid" d="M26 24l-8 11h6l-3 9 10-13h-6l4-7z"/><path class="faint" d="M13 38l-2 4M36 38l-2 4"/>`,
  flood:
    '<path d="M14 25V15l10-8 10 8v10M21 25v-7h6v7"/><path d="M5 31q4.750-5 9.500 0t9.500 0 9.500 0 9.500 0"/><path class="faint" d="M5 39q4.750-5 9.500 0t9.500 0 9.500 0 9.500 0"/>',
  winter:
    '<path d="M24 5v38M7.500 14.500l33 19M40.500 14.500l-33 19"/><path class="faint" d="M19 9l5 5 5-5M19 39l5-5 5 5M8 21.500l7-2-2-7M40 26.500l-7 2 2 7M40 21.500l-7-2 2-7M8 26.500l7 2-2 7"/>',
  wind: '<path d="M5 19h24a6 6 0 10-6-6M5 27h32a6 6 0 11-6 6"/><path class="faint" d="M5 35h16a4 4 0 11-4 4M9 11h7"/>',
  heat: '<circle cx="24" cy="24" r="8.500"/><path class="faint" d="M24 5v5M24 38v5M5 24h5M38 24h5M10.500 10.500l3.500 3.500M34 34l3.500 3.500M10.500 37.500L14 34M34 14l3.500-3.500"/>',
  fire: '<path d="M24 5c2 8 12 12 12 23a12 12 0 01-24 0c0-5 3-8 5-11 1 3 2 4 4 5 0-6 0-11 3-17z"/><path class="solid" d="M24 28c1 3 4 4 4 7a4 4 0 01-8 0c0-3 3-4 4-7z"/>',
  other: '<path d="M24 7l19 33H5z"/><path d="M24 19v10M24 34.500v.5"/>',
  calm: '<circle cx="19" cy="18" r="7"/><path class="faint" d="M19 4v3M5 18h3M9 8l2 2M29 8l-2 2"/><path class="fill" d="M19 39a7 7 0 01-.6-14A9.500 9.500 0 0136.500 27a6 6 0 01-.5 12z"/>',
};

function drawing(name: Hazard | 'calm') {
  const box = el('div', 'art');
  box.setAttribute('aria-hidden', 'true');
  // Only the constants above.
  box.innerHTML = `<svg viewBox="0 0 48 48">${DRAWINGS[name] ?? DRAWINGS.other}</svg>`;
  return box;
}

const CSS = `
  :host { display: block; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  :host(:not([data-page])) { height: 100%; container-type: size; }
  .critical { --tone: var(--colony-color-down); }
  .warning { --tone: var(--colony-color-degraded); }
  .advisory { --tone: var(--colony-color-text-muted); }
  .calm { --tone: var(--colony-color-up); }
  .off { --tone: var(--colony-color-text-faint); }
  p { margin: 0; }
  a { color: inherit; text-decoration: none; }
  a:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 1px; }
  .muted { color: var(--colony-color-text-muted); }
  .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }

  .art svg { display: block; width: 100%; height: 100%; fill: none; stroke: var(--tone); stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; }
  .art .faint { opacity: 0.5; }
  .art .solid { fill: var(--tone); }
  .art .fill { fill: color-mix(in srgb, var(--tone) 22%, var(--colony-color-surface)); }

  .wrap { height: 100%; box-sizing: border-box; padding: var(--colony-space-1) var(--colony-space-3) var(--colony-space-3); display: flex; flex-direction: column; gap: var(--colony-space-2); overflow-y: auto; }
  .card { position: relative; flex: none; display: flex; gap: var(--colony-space-3); min-width: 0; padding: var(--colony-space-3); border-radius: var(--colony-radius); overflow: hidden;
    border: 1px solid color-mix(in srgb, var(--tone) 40%, transparent);
    background: linear-gradient(120deg, color-mix(in srgb, var(--tone) 24%, transparent), color-mix(in srgb, var(--tone) 6%, transparent) 70%); }
  .card.first:only-of-type { flex: 1 0 auto; }
  a.card:hover { border-color: var(--tone); }
  .card .art { flex: none; width: 34px; height: 34px; }
  .card.first .art { width: 56px; height: 56px; }
  .body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .name { font-weight: var(--colony-weight-bold); line-height: 1.2; }
  .first .name { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-lg); }
  .time { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
  .time b { color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }
  .summary { margin-top: var(--colony-space-1); display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
  .bar { height: 4px; margin-top: var(--colony-space-1); border-radius: 2px; background: color-mix(in srgb, var(--tone) 22%, transparent); overflow: hidden; }
  .bar i { display: block; height: 100%; border-radius: 2px; background: var(--tone); }

  .quiet { height: 100%; box-sizing: border-box; padding: var(--colony-space-3); display: flex; align-items: center; justify-content: center; gap: var(--colony-space-4); }
  .quiet .art { flex: none; width: 64px; height: 64px; }
  .quiet .big { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-lg); font-weight: var(--colony-weight-medium); line-height: 1.2; }
  .quiet .words { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .quiet .muted { font-size: var(--colony-text-xs); }
  .note { flex: none; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
  .note.bad { color: var(--colony-color-degraded); }

  @container (max-width: 270px) {
    .card.first { flex-direction: column; gap: var(--colony-space-2); }
    .card.first .art { width: 40px; height: 40px; }
    .first .name, .quiet .big { font-size: var(--colony-text-md); }
    .quiet { flex-direction: column; text-align: center; gap: var(--colony-space-2); }
    .quiet .art { width: 48px; height: 48px; }
  }
  @container (max-width: 270px) and (max-height: 190px) {
    .card.first .art { display: none; }
    .card.first { padding: var(--colony-space-2) var(--colony-space-3); }
  }
  @container (max-height: 150px) {
    .card { padding: var(--colony-space-2) var(--colony-space-3); }
    .summary { -webkit-line-clamp: 1; }
  }

  .page { display: flex; flex-direction: column; gap: var(--colony-space-4); max-width: 820px; }
  .page .card { flex-direction: column; padding: var(--colony-space-4); }
  .page .head { display: flex; gap: var(--colony-space-4); align-items: center; }
  .page .quiet { height: auto; justify-content: flex-start; }
  .page h2 { margin: 0; font-size: var(--colony-text-lg); }
  .page h3 { margin: 0 0 var(--colony-space-1); font-size: var(--colony-text-sm); }
  .page .text { line-height: 1.5; overflow-wrap: anywhere; }
  .page .text + .text { margin-top: var(--colony-space-2); }
  .page .foot a { color: var(--colony-color-accent-text); }
`;

const toneOf = (a: Shown) =>
  a.severity === 'critical' ? 'critical' : a.kind === 'advisory' ? 'advisory' : 'warning';

/** Paragraphs, with "* WHAT...Heavy snow" as "What: Heavy snow". */
const texts = (text: string) =>
  text.split('\n\n').map((p) => {
    const m = /^(?:\* )?([A-Z][A-Z /]+)\.{3}\s*/.exec(p);
    if (!m) return el('p', 'text', p);
    const label = m[1]!.charAt(0) + m[1]!.slice(1).toLowerCase();
    return el('p', 'text', el('b', '', `${label}: `), p.slice(m[0].length));
  });

abstract class Base extends HTMLElement {
  #data: AlertsData | null = null;
  #context: WidgetElementContext | null = null;
  #queued = false;
  #timer: ReturnType<typeof setInterval> | undefined;
  protected readonly root = this.attachShadow({ mode: 'open' });

  get data() {
    return this.#data;
  }
  set data(v: AlertsData | null) {
    this.#data = v;
    this.#queue();
  }
  get context() {
    return this.#context;
  }
  set context(v: WidgetElementContext | null) {
    this.#context = v;
    this.#queue();
  }
  connectedCallback() {
    this.#queue();
    // "33 min left" goes on counting between readings.
    this.#timer = setInterval(() => this.#queue(), 30_000);
  }
  disconnectedCallback() {
    clearInterval(this.#timer);
  }
  #queue() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      const scroll = this.root.querySelector('.wrap')?.scrollTop ?? 0;
      this.root.replaceChildren(el('style', '', CSS), ...(this.data ? [this.view(this.data)] : []));
      const after = this.root.querySelector('.wrap');
      if (after && scroll) after.scrollTop = scroll;
    });
  }
  protected abstract view(d: AlertsData): Node;

  /** The time, with the day when that isn't today. */
  #at(t: string) {
    const f = this.context?.format;
    if (!f) return '';
    return f.date(t) === f.date(Date.now()) ? f.time(t) : f.dateTime(t);
  }

  protected live(d: AlertsData) {
    return d.alerts.filter((a) => !a.ends || Date.parse(a.ends) > Date.now());
  }

  /** "Until 6:45 PM · 33m left", and how much of it is over. */
  protected timing(a: Shown): Child[] {
    const now = Date.now();
    const start = a.starts ? Date.parse(a.starts) : null;
    const end = a.ends ? Date.parse(a.ends) : null;
    const f = this.context?.format;
    if (start && start > now) {
      return [
        el(
          'span',
          'time',
          el('b', '', `Starts ${this.#at(a.starts!)}`),
          a.ends ? ` · until ${this.#at(a.ends)}` : ' · until further notice',
        ),
      ];
    }
    if (!end) return [el('span', 'time', el('b', '', 'Until further notice'))];
    const left = Math.max(60_000, Math.ceil((end - now) / 60_000) * 60_000);
    const line = el(
      'span',
      'time',
      el('b', '', `Until ${this.#at(a.ends!)}`),
      f ? ` · ${f.duration(left)} left` : '',
    );
    if (!start || end <= start) return [line];
    const fill = el('i');
    fill.style.width = `${Math.round(((end - now) / (end - start)) * 100)}%`;
    return [line, el('div', 'bar', fill)];
  }

  /** What to show when there is no alert: all quiet, or why we can't say so. */
  protected quiet(d: AlertsData) {
    const [tone, title, sub] = !d.place
      ? [
          'off',
          'Choose your place',
          "In Admin › Modules › Severe weather. It's for the United States only.",
        ]
      : d.old
        ? ['off', "Can't check for warnings", d.problem ?? 'The last reading is too old.']
        : !d.readAt
          ? ['off', 'Checking for warnings…', d.problem ?? d.place]
          : ['calm', 'No warnings', d.place];
    const box = el(
      'div',
      `quiet ${tone}`,
      drawing(tone === 'calm' ? 'calm' : 'other'),
      el('div', 'words', el('span', 'big', title), el('span', 'muted', sub)),
    );
    if (d.readAt && this.context)
      box.title = `National Weather Service, checked ${this.context.format.relative(d.readAt)}`;
    return box;
  }

  protected oldNote(d: AlertsData) {
    return (
      d.old &&
      el(
        'p',
        'note bad',
        `This may be out of date: ${d.problem ?? "Colony can't check right now."}`,
      )
    );
  }
}

class Widget extends Base {
  protected view(d: AlertsData) {
    const alerts = this.live(d);
    if (!alerts.length) return this.quiet(d);
    const cards = alerts.map((a, n) => {
      const cls = `card ${toneOf(a)}${n === 0 ? ' first' : ''}`;
      const inside = [
        drawing(a.hazard),
        el(
          'div',
          'body',
          el('span', 'name', a.event),
          ...this.timing(a),
          n === 0 && a.summary && el('p', 'summary', a.summary),
        ),
      ];
      // A visitor of a public board has no pages to open.
      if (!this.context?.load) return el('div', cls, ...inside);
      const link = el('a', cls, ...inside);
      link.href = '/m/severe-weather/alerts';
      link.title = `${a.event}: read all of it`;
      link.addEventListener('click', (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        this.context?.navigate('/m/severe-weather/alerts');
      });
      return link;
    });
    return el('div', 'wrap', this.oldNote(d), ...cards);
  }
}

class Page extends Base {
  connectedCallback() {
    this.setAttribute('data-page', '');
    super.connectedCallback();
  }
  protected view(d: AlertsData) {
    const alerts = this.live(d);
    const official = el('a', '', 'weather.gov');
    official.href = 'https://www.weather.gov/';
    official.target = '_blank';
    official.rel = 'noreferrer';
    return el(
      'div',
      'page',
      this.oldNote(d),
      ...(alerts.length
        ? alerts.map((a) =>
            el(
              'article',
              `card ${toneOf(a)}`,
              el(
                'div',
                'head',
                drawing(a.hazard),
                el('div', 'body', el('h2', '', a.event), ...this.timing(a)),
              ),
              a.instruction &&
                el('section', '', el('h3', '', 'What to do'), ...texts(a.instruction)),
              a.description && el('section', '', el('h3', '', 'Details'), ...texts(a.description)),
              el('p', 'note', [a.office, a.area].filter(Boolean).join(' · ')),
            ),
          )
        : [this.quiet(d)]),
      el(
        'p',
        'note foot',
        d.place && alerts.length ? `For ${d.place}. ` : '',
        d.readAt && this.context ? `Checked ${this.context.format.relative(d.readAt)}. ` : '',
        "From the National Weather Service. Don't rely on Colony alone in an emergency: ",
        official,
      ),
    );
  }
}

export function register() {
  customElements.define('colony-severe-weather-alerts', Widget);
  customElements.define('colony-severe-weather-page', Page);
}
