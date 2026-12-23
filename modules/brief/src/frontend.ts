import type { WidgetElementContext } from '@colony/sdk';
import type { Brief, Car, Day, Event, Task, Weather } from './backend.ts';
import type { Night, Problem } from './night.ts';
import { colorsOf, phaseOf, scene, skyIcon } from './sky.ts';
import { count, greeting, isOverdue, summary, wetFrom, type Clock } from './words.ts';

/**
 * The Morning brief in the browser. What the board hands out has nobody's calendar in it, so
 * for someone who is signed in the element asks again as them (`context.load`) and draws that.
 * Text goes in through textContent.
 */

interface Options {
  calendar?: boolean;
  todos?: boolean;
}

type Child = Node | string | null | undefined | false;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...children: Child[]) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...children.filter((c): c is Node | string => !!c));
  return e;
}
function icon(name: string, size = 16) {
  const i = document.createElement('colony-icon');
  i.setAttribute('name', name);
  i.setAttribute('size', String(size));
  return i;
}

const CALENDAR = '/m/planner/calendar';

const CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm); line-height: 1.4;
    --soft: color-mix(in srgb, var(--colony-color-text) 70%, transparent);
    /* The colors a person can give an item in the calendar. */
    --p-red: #e5484d; --p-orange: #f5793b; --p-yellow: #e2b203; --p-green: #2f9e62; --p-blue: #1f9fdc;
    --p-indigo: #5b6ee1; --p-purple: #a04fc7; --p-pink: #e77f8f; }
  .box { height: 100%; display: flex; flex-direction: column; container-type: inline-size; border-radius: inherit; overflow: hidden; }
  p, h2, h3, ul { margin: 0; padding: 0; }
  ul { list-style: none; }
  button { all: unset; box-sizing: border-box; cursor: pointer; }
  a { color: inherit; text-decoration: none; }
  a:focus-visible, button:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; border-radius: var(--colony-radius-sm); }

  .hero { position: relative; flex: none; isolation: isolate; overflow: hidden; color: #fff; padding: var(--colony-space-4) var(--colony-space-5);
    display: flex; flex-direction: column; gap: var(--colony-space-3);
    background: linear-gradient(100deg, var(--sky-1), var(--sky-2) 55%, var(--sky-3)); text-shadow: 0 1px 3px rgb(0 0 0 / 0.35); }
  .hero > svg { position: absolute; z-index: -1; }
  .art { width: 220px; height: 160px; top: -8px; right: 96px; }
  /* A low sun stands on the horizon, however tall the card's top is. */
  .art.low { top: auto; bottom: -8px; }
  .hills { left: 0; bottom: 0; width: 100%; height: 70%; }
  .small .art { height: 130px; right: 84px; }
  .top { display: flex; align-items: flex-start; gap: var(--colony-space-4); }
  .words { flex: 1; min-width: 0; }
  .date { font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium); opacity: 0.88; }
  h2 { font-family: var(--colony-font-display); font-size: var(--colony-text-xl); font-weight: var(--colony-weight-bold); line-height: 1.2; }
  .sum { margin-top: var(--colony-space-1); font-size: var(--colony-text-md); line-height: 1.4; text-wrap: pretty;
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
  .wx { flex: none; text-align: right; max-width: 45%; }
  .temp { font-family: var(--colony-font-display); font-size: 2.6rem; font-weight: var(--colony-weight-bold); line-height: 1; }
  .wx p { font-size: var(--colony-text-xs); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .wx .what { margin-top: 2px; font-size: var(--colony-text-sm); font-weight: var(--colony-weight-medium); }
  .hours { display: flex; gap: 2px; border-radius: var(--colony-radius); background: rgb(0 0 0 / 0.24); padding: var(--colony-space-2) var(--colony-space-1); }
  .hour { flex: 1; min-width: 0; display: grid; justify-items: center; gap: 1px; font-size: var(--colony-text-xs); font-variant-numeric: tabular-nums; }
  .hour b { font-weight: var(--colony-weight-medium); font-size: var(--colony-text-sm); }
  .hour .wet { color: #bfe0ff; }
  .chips { display: flex; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-2); max-height: 26px; overflow: hidden; }
  .chip { display: inline-flex; align-items: center; gap: 5px; height: 26px; box-sizing: border-box; padding: 0 var(--colony-space-3); border-radius: var(--colony-radius-pill);
    background: rgb(0 0 0 / 0.3); font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium); white-space: nowrap; }
  .chip.bad { background: color-mix(in srgb, var(--colony-color-down) 78%, black); }

  .small .hero { flex: 1; justify-content: center; padding: var(--colony-space-3) var(--colony-space-4); gap: var(--colony-space-2); min-height: 0; }
  .small .sum { -webkit-line-clamp: 2; font-size: var(--colony-text-sm); }
  .small h2 { font-size: var(--colony-text-lg); }
  .small .temp { font-size: 2rem; }

  /* Little room: the drawing is behind the sentence. */
  @container (max-width: 520px) { .art { opacity: 0.5; right: 64px; } h2 { font-size: var(--colony-text-lg); } }

  .body { flex: 1; min-height: 0; overflow-y: auto; box-sizing: border-box; padding: var(--colony-space-3);
    display: grid; gap: var(--colony-space-3); grid-template-columns: minmax(0, 1fr); align-content: start; }
  .side { display: grid; gap: var(--colony-space-3); align-content: start; grid-template-columns: minmax(0, 1fr); }
  .part { min-width: 0; box-sizing: border-box; border-radius: var(--colony-radius); padding: var(--colony-space-3);
    border: 1px solid color-mix(in srgb, var(--tone) 30%, var(--colony-color-border));
    background: linear-gradient(135deg, color-mix(in srgb, var(--tone) 17%, transparent), transparent 70%), var(--colony-color-surface-raised); }
  .day { --tone: var(--p-indigo); } .todo { --tone: var(--colony-color-accent); } .car { --tone: var(--p-blue); }
  .good { --tone: var(--colony-color-up); } .warning { --tone: var(--colony-color-degraded); }
  .critical { --tone: var(--colony-color-down); } .unsure { --tone: var(--colony-color-unknown); }
  @container (min-width: 440px) {
    .body.n2, .body.n3 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .n3 .side { grid-column: 1 / -1; }
    .n3 .side.two, .n1 .side.two { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  @container (min-width: 680px) {
    .body.n2, .body.n3 { align-content: stretch; }
    .body.n3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
    .n3 .side { grid-column: auto; }
    .n3 .side.two { grid-template-columns: minmax(0, 1fr); }
  }
  @container (min-width: 900px) {
    .body.n3:has(.two) { grid-template-columns: repeat(4, minmax(0, 1fr)); }
    .body.n3 .side.two { display: contents; }
  }

  .head { display: flex; align-items: center; gap: var(--colony-space-2); margin-bottom: var(--colony-space-2); min-width: 0; }
  .head .mark { flex: none; width: 28px; height: 28px; display: grid; place-items: center; border-radius: var(--colony-radius-sm);
    color: color-mix(in srgb, var(--tone) 75%, var(--colony-color-text)); background: color-mix(in srgb, var(--tone) 20%, transparent); }
  h3 { flex: 1; min-width: 0; font-size: var(--colony-text-sm); font-weight: var(--colony-weight-bold); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  a.name:hover { color: var(--colony-color-accent-text); }
  .aside { flex: none; color: var(--soft); font-size: var(--colony-text-xs); }
  .soft { color: var(--soft); font-size: var(--colony-text-xs); }
  .rows { display: grid; gap: var(--colony-space-2); }
  .row { display: flex; gap: var(--colony-space-2); min-width: 0; }
  .row > .text, .row > a.text { flex: 1; min-width: 0; }
  .title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; font-weight: var(--colony-weight-medium); }
  a.text:hover .title { color: var(--colony-color-accent-text); }
  .bar { flex: none; width: 4px; border-radius: 2px; background: var(--c, var(--p-indigo)); }
  .over { opacity: 0.55; }
  .tag { display: inline-block; padding: 0 6px; margin-left: 6px; border-radius: var(--colony-radius-pill); background: color-mix(in srgb, var(--colony-color-up) 24%, transparent);
    color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }
  .late { color: color-mix(in srgb, var(--colony-color-down) 70%, var(--colony-color-text)); }
  .label { margin-top: var(--colony-space-3); margin-bottom: var(--colony-space-1); color: var(--soft); font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium); }

  .tick { flex: none; width: 24px; height: 24px; margin: -2px 0 0 -3px; display: grid; place-items: center; }
  .tick span { width: 18px; height: 18px; box-sizing: border-box; display: grid; place-items: center; border-radius: 50%; border: 2px solid var(--c, color-mix(in srgb, var(--colony-color-text) 48%, transparent)); color: transparent; }
  .tick:hover span { color: var(--colony-color-text); }
  .done .tick span { background: var(--colony-color-up); border-color: var(--colony-color-up); color: var(--colony-color-surface); }
  .done .title { text-decoration: line-through; color: var(--soft); }

  .gas { display: flex; align-items: baseline; gap: var(--colony-space-2); }
  .gas b { font-family: var(--colony-font-display); font-size: var(--colony-text-xl); font-weight: var(--colony-weight-bold); line-height: 1.1; }
  .tank { height: 8px; margin: var(--colony-space-2) 0 var(--colony-space-1); border-radius: 4px; overflow: hidden; background: color-mix(in srgb, var(--colony-color-text) 14%, transparent); }
  .tank i { display: block; height: 100%; border-radius: inherit; background: var(--tone); }

  .state { flex: none; margin-top: 1px; color: var(--tone); }
  .calm { display: flex; align-items: center; gap: var(--colony-space-2); }
  .note { padding: 0 var(--colony-space-4) var(--colony-space-2); color: var(--soft); font-size: var(--colony-text-xs); }
  .error { color: color-mix(in srgb, var(--colony-color-down) 70%, var(--colony-color-text)); font-size: var(--colony-text-xs); margin-top: var(--colony-space-2); }
`;

class Today extends HTMLElement {
  #shared: Brief | null = null;
  #mine: Brief | null = null;
  #context: WidgetElementContext | null = null;
  #options: Options = {};
  #size = '6x6';
  #queued = false;
  /** Asking as the signed-in person failed: what everyone sees is better than nothing. */
  #failed = false;
  #asked = 0;
  #ticked = new Set<string>();
  #error: string | null = null;
  readonly #root = this.attachShadow({ mode: 'open' });

  get data() {
    return this.#shared;
  }
  set data(v: Brief | null) {
    // The shell sets it again with every status message; only new data needs a new question.
    const news = v !== this.#shared;
    this.#shared = v;
    if (news && v) void this.#ask();
    this.#queue();
  }
  get context() {
    return this.#context;
  }
  set context(v: WidgetElementContext | null) {
    const first = !this.#context?.load && !!v?.load;
    this.#context = v;
    if (first && this.#shared) void this.#ask();
    this.#queue();
  }
  get options() {
    return this.#options;
  }
  set options(v: Options) {
    this.#options = v ?? {};
    this.#queue();
  }
  get size() {
    return this.#size;
  }
  set size(v: string) {
    this.#size = v || '6x6';
    this.#queue();
  }
  connectedCallback() {
    // The sky reaches the card's edges.
    this.setAttribute('data-bleed', '');
    this.#queue();
  }

  async #ask() {
    const load = this.#context?.load;
    if (!load) return;
    const n = ++this.#asked;
    try {
      const mine = await load<Brief>({ view: 'mine' });
      if (n !== this.#asked) return;
      this.#mine = mine;
      this.#failed = false;
      this.#ticked.clear();
    } catch {
      if (n !== this.#asked) return;
      this.#failed = true;
    }
    this.#queue();
  }

  #queue() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      this.#render();
    });
  }

  #render() {
    const style = el('style');
    style.textContent = CSS;
    // New data redraws the card: keep the reader's place and the keyboard's.
    const top = this.#root.querySelector('.body')?.scrollTop ?? 0;
    const focus = (this.#root.activeElement as HTMLElement | null)?.dataset.id;
    const b = this.#mine ?? this.#shared;
    this.#root.replaceChildren(style, ...(b && this.#context ? [this.#view(b)] : []));
    const body = this.#root.querySelector('.body');
    if (body) body.scrollTop = top;
    if (focus)
      [...this.#root.querySelectorAll<HTMLElement>('[data-id]')]
        .find((e) => e.dataset.id === focus)
        ?.focus({ preventScroll: true });
  }

  // ---- words and numbers -----------------------------------------------------------------------

  get #format() {
    return this.#context!.format;
  }
  #clock(): Clock {
    const timeZone = this.#format.prefs?.timezone;
    const parts = (at: number, o: Intl.DateTimeFormatOptions) =>
      new Intl.DateTimeFormat('en-CA', { ...(timeZone ? { timeZone } : {}), ...o }).format(at);
    return {
      time: (at) => this.#format.time(at),
      hour: (at) => Number(parts(at, { hour: '2-digit', hourCycle: 'h23' })),
      day: (at) => parts(at, { year: 'numeric', month: '2-digit', day: '2-digit' }),
    };
  }
  #degrees(c: number | null): string {
    if (c === null) return '–';
    return `${Math.round(this.#format.prefs?.temperatureUnit === 'F' ? (c * 9) / 5 + 32 : c)}°`;
  }

  // ---- the card --------------------------------------------------------------------------------

  #view(b: Brief) {
    const [w = 6, h = 5] = this.#size.split('x').map(Number);
    const small = h <= 2;
    const box = el('div', `box${small ? ' small' : ''}`);
    box.append(this.#hero(b, w, h));
    if (small) return box;

    // Whose day it is comes a moment later: don't draw the card twice.
    if (this.#context?.load && !this.#mine && !this.#failed) return box;
    const o = this.#options;
    const side = [b.night && this.#night(b.night), b.car && this.#car(b.car)].filter((x) => !!x);
    const parts = [
      b.day && o.calendar !== false ? this.#day(b, b.day) : null,
      b.day && o.todos !== false ? this.#todo(b, b.day) : null,
      side.length ? el('div', `side${side.length > 1 ? ' two' : ''}`, ...side) : null,
    ].filter((x) => !!x);
    box.append(el('div', `body n${parts.length}`, ...parts));
    if (b.trouble.length) {
      const note = el(
        'p',
        'note',
        b.trouble.map((t) => t.split(':')[0]).join(', '),
        " couldn't be read.",
      );
      note.title = b.trouble.join('\n');
      box.append(note);
    }
    return box;
  }

  #hero(b: Brief, w: number, h: number) {
    const clock = this.#clock();
    const phase = phaseOf(b.now, clock.hour(b.now), b.weather);
    const hero = el('div', 'hero');
    colorsOf(b.weather?.sky ?? null, phase).forEach((c, i) =>
      hero.style.setProperty(`--sky-${i + 1}`, c),
    );
    const timeZone = this.#format.prefs?.timezone;
    const date = new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      ...(timeZone ? { timeZone } : {}),
    }).format(b.now);
    const show = {
      calendar: this.#options.calendar !== false,
      todos: this.#options.todos !== false,
    };
    const sum = summary(b, clock, show);
    const words = el(
      'div',
      'words',
      el('p', 'date', date),
      el('h2', '', greeting(b.now, clock, b.name)),
      sum ? el('p', 'sum', sum) : null,
    );
    if (!b.weather && !b.trouble.length && this.#context?.runAction && h > 2)
      words.append(el('p', 'date', "For the weather, choose a place in this widget's settings."));
    hero.append(
      ...scene(b.weather?.sky ?? null, phase),
      el('div', 'top', words, b.weather && this.#weather(b.weather, w)),
    );
    if (h <= 2) hero.append(this.#chips(b, show));
    else if (h >= 5 && b.weather && b.weather.hours.length > 2)
      hero.append(this.#hours(b.weather, w));
    return hero;
  }

  #weather(x: Weather, w: number) {
    const wx = el(
      'div',
      'wx',
      el('div', 'temp', this.#degrees(x.tempC)),
      el('p', 'what', x.text),
      el(
        'p',
        '',
        `${this.#degrees(x.highC)} / ${this.#degrees(x.lowC)}${w >= 4 && x.feelsC !== null ? ` · feels ${this.#degrees(x.feelsC)}` : ''}`,
      ),
    );
    wx.title = x.place;
    wx.setAttribute(
      'aria-label',
      `${x.place}: ${this.#degrees(x.tempC)}, ${x.text}, high ${this.#degrees(x.highC)}, low ${this.#degrees(x.lowC)}`,
    );
    wx.setAttribute('role', 'group');
    return wx;
  }

  /** Every other hour, as many as fit. */
  #hours(x: Weather, w: number) {
    const strip = el('div', 'hours');
    const n = Math.min(9, Math.max(5, w + 1));
    x.hours
      .filter((_, i) => i % 2 === 0)
      .slice(0, n)
      .forEach((hour, i) => {
        const wet = hour.rain !== null && hour.rain >= 20;
        const cell = el(
          'div',
          'hour',
          el('span', '', i ? this.#format.time(hour.at).replace(/:00/, '') : 'Now'),
          skyIcon(hour.sky, hour.isDay),
          el('b', '', this.#degrees(i ? hour.tempC : x.tempC)),
          el('span', 'wet', wet ? `${Math.round(hour.rain!)}%` : '\u00a0'),
        );
        if (wet) cell.title = `${Math.round(hour.rain!)}% chance of rain or snow`;
        strip.append(cell);
      });
    return strip;
  }

  #chips(b: Brief, show: { calendar: boolean; todos: boolean }) {
    const chips = el('div', 'chips');
    const add = (name: string, text: string, bad = false) =>
      chips.append(el('span', `chip${bad ? ' bad' : ''}`, icon(name, 14), text));
    const now = b.night ? b.night.fresh.length + b.night.older.length : 0;
    if (now) add('alert', count(now, 'problem'), !!b.night!.fresh.length);
    if (b.day && show.calendar) {
      const left = b.day.events.filter((e) => e.end > b.now).length;
      add('calendar', left ? count(left, 'event') : 'No events');
    }
    if (b.day && show.todos) add('check', count(b.day.tasks.length, 'to-do'));
    if (b.car?.fuel) add('car', `${b.car.fuel.percent}% gas`, b.car.fuel.low);
    const wet = wetFrom(b, this.#clock());
    if (wet) add('cloud', `${wet.what} ${this.#format.time(wet.at)}`);
    return chips;
  }

  // ---- the parts -------------------------------------------------------------------------------

  #part(cls: string, glyph: string, title: string, aside: string, href?: string) {
    const name = href ? this.#link(href, 'name', `head ${cls}`, title) : title;
    return el(
      'section',
      `part ${cls}`,
      el(
        'div',
        'head',
        el('span', 'mark', icon(glyph)),
        el('h3', '', name),
        aside ? el('span', 'aside', aside) : null,
      ),
    );
  }

  #link(href: string, cls: string, id: string, ...children: Child[]) {
    const a = el('a', cls, ...children);
    a.href = href;
    a.dataset.id = id;
    if (/^https?:/i.test(href)) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    } else
      a.addEventListener('click', (e) => {
        if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        this.#context?.navigate(href);
      });
    return a;
  }

  #day(b: Brief, d: Day) {
    const part = this.#part(
      'day',
      'calendar',
      'Today',
      d.events.length ? String(d.events.length) : '',
      CALENDAR,
    );
    const next = d.events.find((e) => e.time && e.start > b.now);
    if (d.events.length)
      part.append(el('ul', 'rows', ...d.events.map((e) => this.#event(b, e, e === next))));
    else part.append(el('p', 'soft', 'Nothing on your calendar.'));
    // Once today is over, or empty, the next day is what matters.
    if (!d.events.some((e) => e.end > b.now) && d.tomorrow.length)
      part.append(
        el('p', 'label', 'Tomorrow'),
        el('ul', 'rows', ...d.tomorrow.slice(0, 4).map((e) => this.#event(b, e, false))),
      );
    if (d.problem) part.append(el('p', 'error', d.problem));
    return part;
  }

  #event(b: Brief, e: Event, next: boolean) {
    const on = !!e.time && e.start <= b.now && e.end > b.now;
    const when = !e.time
      ? 'All day'
      : e.end > e.start
        ? `${this.#format.time(e.start)} – ${this.#format.time(e.end)}`
        : this.#format.time(e.start);
    const line = el(
      'span',
      'soft',
      [when, e.where].filter(Boolean).join(' · '),
      on || next ? el('span', 'tag', on ? 'Now' : this.#format.relative(e.start)) : null,
    );
    const href = e.source === 'google' ? e.href : `${CALENDAR}?item=${e.id}`;
    const text = [el('span', 'title', e.title || '(No title)'), line];
    const bar = el('span', 'bar');
    const color = e.color ? `var(--p-${e.color})` : e.tint;
    if (color) bar.style.setProperty('--c', color);
    return el(
      'li',
      `row${e.time && e.end <= b.now ? ' over' : ''}`,
      bar,
      href && /^(https?:|\/)/i.test(href)
        ? this.#link(href, 'text', `event ${e.id} ${e.key}`, ...text)
        : el('span', 'text', ...text),
    );
  }

  #todo(b: Brief, d: Day) {
    const all = d.tasks.length + d.doneToday;
    const part = this.#part(
      'todo',
      'check',
      'To-dos',
      all ? `${d.doneToday + this.#ticked.size} of ${all} done` : '',
      CALENDAR,
    );
    if (d.tasks.length) {
      const late = (t: Task) => isOverdue(t, d.today, b.now);
      const sorted = [...d.tasks].sort(
        (x, y) => Number(late(y)) - Number(late(x)) || (x.due ?? 0) - (y.due ?? 0),
      );
      part.append(el('ul', 'rows', ...sorted.map((t) => this.#task(t, late(t), d.today))));
    } else part.append(el('p', 'soft', all ? 'All done for today.' : 'Nothing to do today.'));
    if (this.#error) part.append(el('p', 'error', this.#error));
    return part;
  }

  #task(t: Task, late: boolean, today: string) {
    const id = `${t.id} ${t.key}`;
    const done = this.#ticked.has(id);
    const tick = el('button', 'tick', el('span', '', icon('check', 12)));
    tick.type = 'button';
    tick.dataset.id = `tick ${id}`;
    tick.title = 'Done';
    tick.setAttribute('aria-label', `Done: ${t.title}`);
    tick.setAttribute('aria-pressed', String(done));
    tick.addEventListener('click', () => void this.#done(t, id));
    const at = t.time && t.due !== null ? this.#format.time(t.due) : '';
    const day = t.day && t.day < today ? this.#format.date(`${t.day}T12:00:00Z`) : '';
    const when = [day, at].filter(Boolean).join(', ');
    return el(
      'li',
      `row${done ? ' done' : ''}`,
      this.#context?.runUserAction ? tick : null,
      this.#link(
        `${CALENDAR}?item=${t.id}`,
        'text',
        `task ${id}`,
        el('span', 'title', t.title),
        when || late
          ? el('span', `soft${late ? ' late' : ''}`, late ? `Overdue: ${when}` : when)
          : null,
      ),
    );
  }

  async #done(t: Task, id: string) {
    const run = this.#context?.runUserAction;
    if (!run || this.#ticked.has(id)) return;
    this.#ticked.add(id);
    this.#error = null;
    this.#queue();
    try {
      await run('planner.done', { id: t.id, key: t.key, done: true });
      await this.#ask();
    } catch (err) {
      this.#ticked.delete(id);
      this.#error = (err as Error).message;
      this.#queue();
    }
  }

  #car(c: Car) {
    const bad = c.fuel?.low || c.problems.length;
    const part = this.#part(bad ? 'car warning' : 'car', 'car', c.name, '');
    if (c.fuel) {
      const fill = el('i');
      fill.style.width = `${Math.min(100, Math.max(0, c.fuel.percent))}%`;
      part.append(
        el(
          'div',
          'gas',
          el(
            'b',
            '',
            c.range
              ? `${this.#format.number(c.range.value)} ${c.range.unit}`
              : `${c.fuel.percent}%`,
          ),
          el('span', 'soft', c.range ? `${c.fuel.percent}% gas` : 'gas'),
        ),
        el('div', 'tank', fill),
      );
    }
    const problems = c.problems.map((p) => p.charAt(0).toUpperCase() + p.slice(1));
    if (problems.length) part.append(el('p', '', problems.join('. ') + '.'));
    if (c.at) part.append(el('p', 'soft', `Read ${this.#format.relative(c.at)}`));
    return part;
  }

  /** Where a line leads for this reader: Admin only for admins, Colony only when signed in. */
  #href(href: string | undefined) {
    const c = this.#context;
    if (!href || (href.startsWith('/') && !c?.load)) return null;
    return href.startsWith('/admin') && !c?.runAction ? null : href;
  }

  #night(n: Night) {
    const worst = n.fresh.some((p) => p.severity === 'critical')
      ? 'critical'
      : n.fresh.length
        ? 'warning'
        : n.unchecked.length
          ? 'unsure'
          : 'good';
    const part = this.#part(worst, 'moon', 'Overnight', `since ${this.#format.time(n.since)}`);
    const problem = (p: Problem) => {
      const text = [
        el('span', 'title', p.title),
        el(
          'span',
          'soft',
          [p.source, p.from ? this.#format.relative(p.from) : ''].filter(Boolean).join(' · '),
        ),
      ];
      const href = this.#href(p.href);
      const state = el('span', 'state', icon('alert'));
      return el(
        'li',
        `row ${p.severity}`,
        state,
        href ? this.#link(href, 'text', `problem ${p.key}`, ...text) : el('span', 'text', ...text),
      );
    };
    if (n.fresh.length) part.append(el('ul', 'rows', ...n.fresh.slice(0, 8).map(problem)));
    else if (!n.unchecked.length)
      part.append(
        el('p', '', n.fixed.length ? 'Nothing new is wrong now.' : 'A quiet night. Nothing broke.'),
      );
    if (n.fixed.length)
      part.append(
        el('p', 'label', 'Broke, but works again'),
        el(
          'ul',
          'rows',
          ...n.fixed
            .slice(0, 6)
            .map((f) =>
              el(
                'li',
                'row good',
                el('span', 'state', icon('check')),
                el(
                  'span',
                  'text',
                  el('span', 'title', f.title),
                  el(
                    'span',
                    'soft',
                    `${this.#format.time(f.from)} – ${this.#format.time(f.to)}${f.times > 1 ? `, ${f.times} times` : ''}`,
                  ),
                ),
              ),
            ),
        ),
      );
    if (n.older.length)
      part.append(
        el('p', 'label', 'Still there from before'),
        el('ul', 'rows', ...n.older.slice(0, 5).map(problem)),
      );
    const more =
      Math.max(0, n.fresh.length - 8) +
      Math.max(0, n.fixed.length - 6) +
      Math.max(0, n.older.length - 5);
    if (more) part.append(el('p', 'soft', `${more} more not shown`));
    if (n.unchecked.length)
      part.append(el('p', 'soft', `Couldn't check ${n.unchecked.join(', ')}.`));
    return part;
  }
}

export function register() {
  if (!customElements.get('colony-brief-today')) customElements.define('colony-brief-today', Today);
}
