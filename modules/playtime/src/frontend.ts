import type { ElementContext } from '@colony/sdk';
import type { Common, Game, GamesData, WeeksData } from './views.ts';

/**
 * The two widgets, drawn with design-system tokens; text goes in through textContent. The shell
 * draws the error and stale states around them.
 */

type Child = Node | string | null | undefined | false;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...children: Child[]) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(
    ...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false),
  );
  return e;
}

/**
 * Colors for up to five games, told apart also with color blindness, for dark and light themes.
 * The names are always in the legend too.
 */
const CSS = `
  :host { display: block; height: 100%; container-type: size; color: var(--colony-color-text); font-size: var(--colony-text-sm);
    --s0: light-dark(#257de0, #338ced); --s1: light-dark(#f47230, #e76624); --s2: light-dark(#00b894, #00a888);
    --s3: light-dark(#f2a600, #d28e05); --s4: light-dark(#ee7fac, #e24d8b); --other: var(--colony-color-unknown); }
  * { box-sizing: border-box; }
  .pad { height: 100%; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3); overflow: hidden auto;
    display: flex; flex-direction: column; gap: var(--colony-space-3); }
  p { margin: 0; }
  .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .note { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); flex: none; }
  .quiet { margin: auto; text-align: center; display: flex; flex-direction: column; gap: var(--colony-space-2); max-width: 32em; }
  .quiet b { font-family: var(--colony-font-display); font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .quiet span { color: var(--colony-color-text-muted); }

  .total { flex: none; display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 var(--colony-space-2); }
  .total b { font-family: var(--colony-font-display); font-size: var(--colony-text-2xl); font-weight: var(--colony-weight-bold); line-height: 1.15; }
  .total span { color: var(--colony-color-text-muted); }

  .chart { position: relative; flex: none; display: grid; grid-template-columns: auto 1fr; column-gap: var(--colony-space-2); }
  .axis { position: relative; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); text-align: end; font-variant-numeric: tabular-nums; }
  .axis span { display: block; visibility: hidden; height: 0; }
  .axis i { position: absolute; inset-inline-end: 0; transform: translateY(-50%); font-style: normal; }
  .plot { position: relative; display: flex; align-items: stretch; gap: var(--gap, 6px); min-width: 0; }
  .line { position: absolute; inset-inline: 0; height: 1px; background: var(--colony-color-border); }
  .col { position: relative; flex: 1 1 0; min-width: 0; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 2px; border-radius: var(--colony-radius-sm); outline: none; }
  .col:hover, .col:focus-visible { background: color-mix(in srgb, var(--colony-color-text) 7%, transparent); }
  .col:focus-visible { box-shadow: 0 0 0 2px var(--colony-color-focus); }
  .col i { display: block; flex: none; width: 100%; max-width: 34px; background: var(--c, var(--colony-color-accent)); }
  .col i:first-of-type { border-radius: 4px 4px 0 0; }
  .labels { grid-column: 2; display: flex; gap: var(--gap, 6px); min-width: 0; padding-top: 4px; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
  .labels span { flex: 1 1 0; min-width: 0; text-align: center; white-space: nowrap; }
  .labels .now { color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }
  .tip { position: absolute; z-index: 2; bottom: calc(100% - var(--colony-space-2)); max-width: 240px; width: max-content; pointer-events: none; padding: var(--colony-space-2) var(--colony-space-3);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); background: var(--colony-color-surface-raised); box-shadow: var(--colony-shadow); font-size: var(--colony-text-xs); }
  .tip[hidden] { display: none; }
  .tip div { display: flex; align-items: center; gap: var(--colony-space-2); }
  .tip div > span:last-child, .legend .h { margin-inline-start: auto; color: var(--colony-color-text-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .sw { flex: none; width: 10px; height: 10px; border-radius: 3px; background: var(--c); }

  .games { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 230px), 1fr)); gap: var(--colony-space-2); flex: none; }
  .game { position: relative; overflow: hidden; min-width: 0; height: 66px; padding: var(--colony-space-2) var(--colony-space-3); border-radius: var(--colony-radius);
    display: flex; align-items: center; gap: var(--colony-space-3); border: 1px solid color-mix(in srgb, var(--hue) 40%, var(--colony-color-border));
    background: linear-gradient(110deg, color-mix(in srgb, var(--hue) 20%, var(--colony-color-surface-raised)), var(--colony-color-surface-raised)); }
  .game > .art { position: absolute; inset: 0 0 0 auto; width: 66%; height: 100%; object-fit: cover; }
  .game > .shade { position: absolute; inset: 0; background: linear-gradient(90deg, var(--colony-color-surface-raised) 36%, color-mix(in srgb, var(--colony-color-surface-raised) 74%, transparent) 66%, color-mix(in srgb, var(--colony-color-surface-raised) 30%, transparent)); }
  .game > .in { position: relative; min-width: 0; flex: 1; }
  .game > .bar { position: absolute; inset: auto auto 0 0; height: 3px; background: var(--colony-color-accent); border-start-end-radius: 3px; }
  .title { font-family: var(--colony-font-display); font-weight: var(--colony-weight-bold); }
  .sub { font-size: var(--colony-text-xs); color: color-mix(in srgb, var(--colony-color-text) 78%, transparent); }
  .game > .hours { position: relative; flex: none; font-family: var(--colony-font-display); font-size: var(--colony-text-md); font-weight: var(--colony-weight-bold); white-space: nowrap;
    padding: 2px var(--colony-space-2); border-radius: var(--colony-radius-sm); background: color-mix(in srgb, var(--colony-color-surface-raised) 82%, transparent); }
  .head { flex: none; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }

  .weeks { min-height: 100%; height: auto; }
  .weeks .chart { flex: 1 1 auto; min-height: 100px; grid-template-rows: 1fr auto; }
  .legend { flex: none; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 170px), 1fr)); gap: 4px var(--colony-space-4); font-size: var(--colony-text-xs); }
  .legend > div { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }

  @container (max-height: 190px) { .days { display: none; } }
  @container (max-width: 380px) { .labels .thin { visibility: hidden; } }
`;

/** "3 h 20 min", or "45 min". */
export function hours(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (!h) return `${m} min`;
  // Nobody needs the minutes of hundreds of hours.
  return h >= 100 || !m ? `${h.toLocaleString('en')} h` : `${h} h ${m} min`;
}

/** Whole hours (or quarters of one) for the axis, so that it ends just above the longest bar. */
export function axisOf(minutes: number): { max: number; step: number } {
  const step =
    [15, 30, 60, 120, 180, 300, 600, 1200, 1800, 3000].find((s) => minutes <= s * 3) ?? 6000;
  return { max: Math.max(step, Math.ceil(minutes / step) * step), step };
}

const date = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en', { ...options, timeZone: 'UTC' });
const short = (day: string) => date(day, { month: 'short', day: 'numeric' });
const long = (day: string) => date(day, { weekday: 'long', month: 'short', day: 'numeric' });

/** A color of its own for each name, for what has no picture. */
function hue(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) % 360;
  return `hsl(${h} 55% 50%)`;
}

const quiet = (title: string, text: string, notes: string[] = []) =>
  el(
    'div',
    'quiet',
    el('b', '', title),
    el('span', '', text),
    ...notes.map((n) => el('span', '', n)),
  );

/** What stands in for a widget with nothing to show yet. */
function waiting(d: Common): HTMLElement | null {
  if (d.state === 'reading')
    return quiet('Reading your hours', 'The first time takes up to a minute.');
  if (d.state === 'setup')
    return d.notes.length
      ? quiet('Your hours can’t be read yet', '', d.notes)
      : quiet(
          'Connect Steam or Xbox',
          'Playtime gets your hours from the Steam module (1.1.0 or newer) and the Xbox module (1.1.0 or newer). An admin installs them and connects your account there.',
        );
  return null;
}

interface Bar {
  label: string;
  /** Left out where there's little room. */
  thin: boolean;
  now: boolean;
  title: string;
  minutes: number;
  /** From the top of the bar down. */
  parts: { minutes: number; color?: string }[];
  lines: { name: string; minutes: number; color?: string }[];
  empty: string;
}

function chart(bars: Bar[], height: number | null, what: string) {
  const { max, step } = axisOf(Math.max(...bars.map((b) => b.minutes), 0));
  const tip = el('div', 'tip');
  tip.hidden = true;
  const axis = el('div', 'axis');
  const plot = el('div', 'plot');
  plot.setAttribute('role', 'list');
  plot.setAttribute('aria-label', what);
  for (let at = 0; at <= max; at += step) {
    const place = `${(100 - (at / max) * 100).toFixed(2)}%`;
    const text = step < 60 ? `${at} min` : `${at / 60} h`;
    const mark = el('i', '', text);
    mark.style.top = place;
    // The hidden one gives the column its width.
    axis.append(el('span', '', text), mark);
    const line = el('div', 'line');
    line.style.top = place;
    plot.append(line);
  }
  if (height) plot.style.height = `${height}px`;
  if (bars.length > 14) plot.style.setProperty('--gap', '2px');
  const box = el('div', 'chart', axis, plot);
  bars.forEach((b, i) => {
    const col = el('div', 'col');
    col.tabIndex = 0;
    col.setAttribute('role', 'listitem');
    col.setAttribute(
      'aria-label',
      [
        `${b.title}: ${b.minutes ? hours(b.minutes) : b.empty}`,
        ...b.lines.map((l) => `${l.name} ${hours(l.minutes)}`),
      ].join(', '),
    );
    for (const p of b.parts) {
      if (!p.minutes) continue;
      const part = el('i');
      part.style.height = `max(2px, calc(${((p.minutes / max) * 100).toFixed(2)}% - 2px))`;
      if (p.color) part.style.setProperty('--c', p.color);
      col.append(part);
    }
    const show = () => {
      tip.replaceChildren(
        el('div', '', el('b', '', b.title), el('span', '', b.minutes ? hours(b.minutes) : b.empty)),
        ...b.lines.map((l) => {
          const sw = l.color ? el('span', 'sw') : null;
          sw?.style.setProperty('--c', l.color!);
          return el('div', '', sw, el('span', 'cut', l.name), el('span', '', hours(l.minutes)));
        }),
      );
      // On the side with more room, so that it stays inside the card.
      const left = i < bars.length / 2;
      tip.style.left = left ? `${plot.offsetLeft + col.offsetLeft}px` : 'auto';
      tip.style.right = left ? 'auto' : `${plot.offsetWidth - col.offsetLeft - col.offsetWidth}px`;
      tip.style.bottom = 'auto';
      tip.style.top = '0';
      if (left) tip.style.left = `${plot.offsetLeft + col.offsetLeft + col.offsetWidth + 6}px`;
      else tip.style.right = `${plot.offsetWidth - col.offsetLeft + 6}px`;
      tip.hidden = false;
    };
    const hide = () => (tip.hidden = true);
    col.addEventListener('pointerenter', show);
    col.addEventListener('pointerleave', hide);
    col.addEventListener('focus', show);
    col.addEventListener('blur', hide);
    plot.append(col);
  });
  const labels = el(
    'div',
    'labels',
    ...bars.map((b) => el('span', `${b.now ? 'now' : ''} ${b.thin ? 'thin' : ''}`, b.label)),
  );
  labels.setAttribute('aria-hidden', 'true');
  if (bars.length > 14) labels.style.setProperty('--gap', '2px');
  box.append(labels, tip);
  return box;
}

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D> extends HTMLElement {
  #data: D | null = null;
  #context: ElementContext | null = null;
  #queued = false;
  readonly #root = this.attachShadow({ mode: 'open' });

  get data(): D | null {
    return this.#data;
  }
  set data(v: D | null) {
    this.#data = v;
    this.#queue();
  }
  get context(): ElementContext | null {
    return this.#context;
  }
  set context(v: ElementContext | null) {
    this.#context = v;
    this.#queue();
  }
  connectedCallback() {
    this.#queue();
  }
  #queue() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      // Keep the place in a long list over a refresh.
      const scroll = this.#root.querySelector('.pad')?.scrollTop ?? 0;
      this.#root.replaceChildren(
        el('style', '', CSS),
        ...(this.data ? [el('div', `pad ${this.kind}`, ...this.view(this.data))] : []),
      );
      const after = this.#root.querySelector('.pad');
      if (after && scroll) after.scrollTop = scroll;
    });
  }
  protected readonly kind: string = '';
  protected abstract view(d: D): Child[];
}

const PERIODS = {
  week: { now: 'this week', before: 'last week', none: 'Nothing played this week yet' },
  '7days': {
    now: 'in the last 7 days',
    before: 'the 7 days before',
    none: 'Nothing played in the last 7 days',
  },
  month: { now: 'this month', before: 'last month', none: 'Nothing played this month yet' },
  all: { now: 'of all time', before: '', none: 'No hours yet' },
} as const;
const SOURCES = { steam: 'Steam', xbox: 'Xbox' } as const;

class Games extends Base<GamesData> {
  protected view(d: GamesData): Child[] {
    const wait = waiting(d);
    if (wait) return [wait];
    const words = PERIODS[d.period];
    const notes = d.notes.map((n) => el('p', 'note', n));
    // Days before the first look are empty because nobody counted, not because nobody played.
    const partly = !!d.since && !!d.days[0] && d.since >= d.days[0].day;
    const counting = partly && el('p', 'note', `Counting since ${short(d.since!)}.`);
    const list = [
      ...(d.games.length ? [this.#games(d.games, d.fallback || d.period === 'all')] : []),
      d.more > 0 && el('p', 'note', `And ${d.more} more ${d.more === 1 ? 'game' : 'games'}.`),
    ];
    if (d.fallback || !d.minutes)
      return [
        el('div', 'total', el('span', '', words.none)),
        counting,
        d.games.length > 0 && el('div', 'head', 'Most played of all time'),
        ...list,
        ...notes,
      ];
    const diff = d.before === null ? null : d.minutes - d.before;
    const then = `${words.before}${d.period === '7days' ? '' : ' by now'}`;
    const compared =
      diff === null
        ? ''
        : diff === 0
          ? `as much as ${then}`
          : `${hours(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than ${then}`;
    return [
      el(
        'div',
        'total',
        el('b', '', hours(d.minutes)),
        el('span', '', [words.now, compared].filter(Boolean).join(', ')),
      ),
      d.days.length > 0 && this.#days(d),
      counting,
      ...list,
      ...notes,
    ];
  }

  #days(d: GamesData) {
    const many = d.days.length > 7;
    const today = d.days.filter((x) => !x.ahead).at(-1)?.day;
    const box = chart(
      d.days.map((x, i) => ({
        label: many
          ? i % 7 === 0
            ? String(Number(x.day.slice(8)))
            : ''
          : date(x.day, { weekday: 'short' }),
        thin: false,
        now: x.day === today,
        title: long(x.day),
        minutes: x.minutes,
        parts: [{ minutes: x.minutes }],
        lines: x.top,
        empty: x.ahead
          ? 'Still to come'
          : d.since && x.day < d.since
            ? 'Not counted yet'
            : 'Not played',
      })),
      84,
      'Hours played per day',
    );
    box.classList.add('days');
    return box;
  }

  #games(games: Game[], ever: boolean) {
    const max = Math.max(...games.map((g) => g.minutes), 1);
    return el(
      'div',
      'games',
      ...games.map((g) => {
        const card = el('div', 'game');
        card.style.setProperty('--hue', hue(g.name));
        if (g.art) {
          const shade = el('div', 'shade');
          const img = el('img', 'art');
          img.alt = '';
          img.loading = 'lazy';
          img.referrerPolicy = 'no-referrer';
          img.addEventListener('error', () => {
            img.remove();
            shade.remove();
          });
          img.src = g.art;
          card.append(img, shade);
        }
        const bar = el('div', 'bar');
        bar.style.width = `${((g.minutes / max) * 100).toFixed(1)}%`;
        const from = g.sources.map((s) => SOURCES[s]).join(' and ');
        const title = el('div', 'title cut', g.name);
        title.title = g.name;
        card.append(
          el(
            'div',
            'in',
            title,
            el(
              'div',
              'sub cut',
              !ever && g.ever && g.ever > g.minutes
                ? `${hours(g.ever >= 600 ? Math.round(g.ever / 60) * 60 : g.ever)} in all · ${from}`
                : from,
            ),
          ),
          el('div', 'hours', hours(g.minutes)),
          bar,
        );
        return card;
      }),
    );
  }
}

class Weeks extends Base<WeeksData> {
  protected override readonly kind = 'weeks';

  protected view(d: WeeksData): Child[] {
    const wait = waiting(d);
    if (wait) return [wait];
    const color = (i: number) => (i < d.series.length ? `var(--s${i})` : 'var(--other)');
    const nameOf = (i: number) => d.series[i] ?? 'Other games';
    const last = d.weeks.length - 1;
    const totals = [...d.series, ''].map((_, i) => d.weeks.reduce((n, w) => n + w.parts[i]!, 0));
    const every = Math.ceil(d.weeks.length / 8);
    const partly = d.weeks.some((w) => !w.counted) || (!!d.since && d.since > d.weeks[0]!.from);
    return [
      el(
        'div',
        'total',
        el('b', '', hours(d.weeks[last]!.minutes)),
        el(
          'span',
          '',
          d.average === null ? 'this week' : `this week, ${hours(d.average)} a week on average`,
        ),
      ),
      chart(
        d.weeks.map((w, i) => {
          const parts = w.parts.map((minutes, n) => ({
            minutes,
            color: color(n),
            name: nameOf(n),
          }));
          return {
            label: (last - i) % every === 0 ? short(w.from) : '',
            thin: (last - i) % (every * 2) !== 0,
            now: i === last,
            title: `${short(w.from)} to ${short(w.to)}`,
            minutes: w.minutes,
            // The game played most stands on the ground.
            parts: [...parts].reverse(),
            lines: parts.filter((p) => p.minutes),
            empty: w.counted ? 'Not played' : 'Not counted yet',
          };
        }),
        null,
        'Hours played per week',
      ),
      el(
        'div',
        'legend',
        ...totals.flatMap((minutes, i) => {
          if (!minutes) return [];
          const sw = el('span', 'sw');
          sw.style.setProperty('--c', color(i));
          const name = el('span', 'cut', nameOf(i));
          name.title = nameOf(i);
          return [el('div', '', sw, name, el('span', 'h', hours(minutes)))];
        }),
      ),
      partly && el('p', 'note', `Counting since ${short(d.since!)}.`),
      ...d.notes.map((n) => el('p', 'note', n)),
    ];
  }
}

export function register() {
  customElements.define('colony-playtime-games', Games);
  customElements.define('colony-playtime-weeks', Weeks);
}
