import type { Format, PageElementContext, WidgetElementContext } from '@colony/sdk';
import type { Home, Range, Signal } from './backend.ts';
import type { Entry } from './store.ts';
import { dayNumber, wallOf } from './time.ts';

/** Building blocks for the page and the widgets: elements, icons, dates in words, and data. */

export type Context = Partial<PageElementContext> & Partial<WidgetElementContext>;

type Child = Node | string | null | undefined | false;
type Props = {
  class?: string;
  text?: string;
  title?: string;
  label?: string;
  /** Says which thing this is, so that focus finds it again after a redraw. */
  key?: string;
  onclick?: (e: MouseEvent) => void;
  style?: Record<string, string>;
  attrs?: Record<string, string | boolean | null | undefined>;
};

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Props | null,
  ...children: Child[]
): HTMLElementTagNameMap[K];
export function h(tag: string, props?: Props | null, ...children: Child[]): HTMLElement;
export function h(tag: string, props: Props | null = {}, ...children: Child[]): HTMLElement {
  const e = document.createElement(tag);
  const p = props ?? {};
  if (p.class) e.className = p.class;
  if (p.text !== undefined) e.textContent = p.text;
  if (p.title) e.title = p.title;
  if (p.label) e.setAttribute('aria-label', p.label);
  if (p.key) e.dataset.key = p.key;
  if (p.onclick) e.addEventListener('click', p.onclick);
  for (const [k, v] of Object.entries(p.style ?? {})) e.style.setProperty(k, v);
  for (const [k, v] of Object.entries(p.attrs ?? {}))
    if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v === true ? '' : v);
  e.append(...children.filter((c): c is Node | string => !!c));
  if (tag === 'button' && !e.hasAttribute('type')) e.setAttribute('type', 'button');
  return e;
}

const PATHS = {
  bell: 'M6 16V11a6 6 0 1112 0v5l1.5 2h-15zM10 21h4',
  calendar:
    'M8 3v3M16 3v3M4 10h16M6 5h12a2 2 0 012 2v12a2 2 0 01-2 2H6a2 2 0 01-2-2V7a2 2 0 012-2z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  clock: 'M12 7v5l3 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  close: 'M6 6l12 12M18 6L6 18',
  external: 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5',
  gear: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 9.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5zM8 19.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z',
  left: 'M15 6l-6 6 6 6',
  note: 'M6 3h8l5 5v13H6zM14 3v5h5M9 13h6M9 17h4',
  people:
    'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM3 20c0-3.3 2.7-6 6-6s6 2.700 6 6M16 4.500a3.500 3.500 0 010 6M18 14.500c1.900.9 3 2.900 3 5.500',
  pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
  place:
    'M12 21s7-6 7-11a7 7 0 10-14 0c0 5 7 11 7 11zM12 12.500a2.500 2.500 0 100-5 2.500 2.500 0 000 5z',
  plus: 'M12 5v14M5 12h14',
  repeat: 'M4 11a6 6 0 016-6h8M15 2l3 3-3 3M20 13a6 6 0 01-6 6H6M9 22l-3-3 3-3',
  right: 'M9 6l6 6-6 6',
} as const;
export type IconName = keyof typeof PATHS;

const SVG = 'http://www.w3.org/2000/svg';
export function icon(name: IconName, size = 16): SVGSVGElement {
  const s = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({
    viewBox: '0 0 24 24',
    width: String(size),
    height: String(size),
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '2',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  }))
    s.setAttribute(k, v);
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', PATHS[name]);
  s.append(p);
  return s;
}

/** How much of something is done, as a ring. */
export function ring(part: number, size = 34): SVGSVGElement {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', '0 0 36 36');
  s.setAttribute('width', String(size));
  s.setAttribute('height', String(size));
  s.setAttribute('aria-hidden', 'true');
  s.classList.add('ring');
  for (const [cls, dash] of [
    ['track', '100 0'],
    ['value', `${Math.min(1, part) * 100} 100`],
  ] as const) {
    const c = document.createElementNS(SVG, 'circle');
    for (const [k, v] of Object.entries({ cx: '18', cy: '18', r: '15', pathLength: '100' }))
      c.setAttribute(k, v);
    c.setAttribute('class', cls);
    c.setAttribute('stroke-dasharray', dash);
    if (cls === 'value' && part <= 0) continue;
    s.append(c);
  }
  return s;
}

/**
 * Replace what's in a box, but only when it changed, and without losing the scroll position or
 * the focused button.
 */
export function redraw(box: HTMLElement, state: unknown, draw: () => Child[]): void {
  const key = JSON.stringify(state);
  if (box.dataset.state === key) return;
  box.dataset.state = key;
  const root = box.getRootNode() as ShadowRoot | Document;
  const focused = root.activeElement;
  const back =
    focused instanceof HTMLElement && box.contains(focused) ? focused.dataset.key : undefined;
  const top = box.scrollTop;
  box.replaceChildren(...draw().filter((c): c is Node | string => !!c));
  box.scrollTop = top;
  if (back)
    [...box.querySelectorAll<HTMLElement>('[data-key]')]
      .find((e) => e.dataset.key === back)
      ?.focus({ preventScroll: true });
}

// ---- dates in words --------------------------------------------------------------------------

/** Days are shown as UTC noon, so no time zone can move them. */
export const dayText = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
const LONG = { weekday: 'long', month: 'long', day: 'numeric' } as const;
export const longDay = (day: string) => dayText(day, LONG);

export function dayName(day: string, today: string): string {
  const n = dayNumber(day) - dayNumber(today);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  if (n > 1 && n < 7) return dayText(day, { weekday: 'long' });
  const year = day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' as const };
  return dayText(day, { weekday: 'short', month: 'short', day: 'numeric', ...year });
}

export function clock(time: string, format: Format | undefined): string {
  if (format?.prefs?.timeFormat !== '12h') return time;
  const hour = Number(time.slice(0, 2));
  const min = time.slice(3);
  return `${hour % 12 || 12}${min === '00' ? '' : `:${min}`} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** "3 – 4:30 PM", "All day", "until Friday". */
export function when(e: Entry, format: Format | undefined): string {
  if (!e.time) return e.kind === 'task' ? '' : 'All day';
  if (!e.endTime) return clock(e.time, format);
  let from = clock(e.time, format);
  const to = clock(e.endTime, format);
  // One AM or PM is enough when both are the same.
  if (from.slice(-2) === to.slice(-2) && / [AP]M$/.test(from)) from = from.slice(0, -3);
  return `${from} – ${to}`;
}

/** Weeks start on Sunday where dates start with the month. */
export const weekStart = (format: Format | undefined) =>
  format?.prefs?.dateFormat === 'MM/DD/YYYY' ? 0 : 1;

/** An item's color, or its Google calendar's, or the theme's. */
export const colorOf = (e: { color: string | null; tint?: string }): Record<string, string> =>
  e.color ? { '--c': `var(--p-${e.color})` } : e.tint ? { '--c': e.tint } : {};

// ---- what all elements share -----------------------------------------------------------------

/**
 * Gets this person's things and gets them again when Colony says something changed. The data
 * Colony pushes to a widget is the same for everyone who sees the board, so it only holds a
 * counter; `load` answers for the person looking.
 */
export abstract class PlannerElement extends HTMLElement {
  protected readonly root = this.attachShadow({ mode: 'open' });
  ctx: Context | null = null;
  home: Home | null = null;
  protected range: Range | null = null;
  /** Something to say: an error, or what was just added. */
  protected notice: { text: string; bad: boolean } | null = null;
  #rev = '';
  #asked = 0;
  #timer: ReturnType<typeof setInterval> | undefined;
  #hush: ReturnType<typeof setTimeout> | undefined;

  /** Which days this element shows; null for none. */
  protected abstract days(): { from: string; to: string } | null;
  protected abstract draw(): void;

  connectedCallback() {
    // For "overdue", "in 5 minutes", and what others put on a Google calendar.
    let n = 0;
    this.#timer = setInterval(() => {
      if (document.hidden) return;
      if (++n % 4 === 0) void this.reload();
      else if (this.home) this.draw();
    }, 30_000);
  }
  disconnectedCallback() {
    clearInterval(this.#timer);
    clearTimeout(this.#hush);
  }

  set data(v: Signal | null) {
    if (!v || v.rev === this.#rev) return;
    this.#rev = v.rev;
    void this.reload();
  }

  protected setContext(v: Context | null) {
    const first = !this.ctx;
    this.ctx = v;
    if (first && v) void this.reload();
    else if (this.home) this.draw();
    if (v && !v.load) this.draw();
  }

  get format() {
    return this.ctx?.format;
  }
  /** Today, also when the page has been open since yesterday. */
  get today(): string {
    return wallOf(Date.now(), this.home?.zone ?? 'UTC').day;
  }

  async reload(): Promise<void> {
    const load = this.ctx?.load;
    if (!load) return;
    const mine = ++this.#asked;
    try {
      const home = await load<Home>({ view: 'home' });
      if (mine !== this.#asked) return;
      this.home = home;
      const days = this.days();
      // To-dos and notes needn't wait for Google.
      if (days) {
        this.draw();
        const range = await load<Range>({ view: 'range', ...days });
        if (mine !== this.#asked) return;
        this.range = range;
      }
      this.draw();
    } catch (err) {
      if (mine === this.#asked) this.say((err as Error).message, true);
    }
  }

  say(text: string, bad = false) {
    clearTimeout(this.#hush);
    this.notice = text ? { text, bad } : null;
    if (text) this.#hush = setTimeout(() => this.say(''), bad ? 8000 : 5000);
    this.draw();
  }

  /** Run one of the module's own actions; null when it failed (which is then said). */
  async act(
    action: string,
    params: Record<string, unknown> = {},
  ): Promise<{ message: string | null; data?: unknown } | null> {
    const run = this.ctx?.runUserAction;
    if (!run) return null;
    try {
      const r = await run(`planner.${action}`, params);
      void this.reload();
      return r;
    } catch (err) {
      this.say((err as Error).message, true);
      return null;
    }
  }

  /** The same for a form that shows what went wrong itself: that, or null. */
  async quiet(action: string, params: Record<string, unknown>): Promise<string | null> {
    try {
      await this.ctx?.runUserAction?.(`planner.${action}`, params);
      void this.reload();
      return null;
    } catch (err) {
      return (err as Error).message;
    }
  }
}
