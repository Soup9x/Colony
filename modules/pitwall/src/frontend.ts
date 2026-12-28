import type { ElementContext } from '@colony/sdk';
import type { StandingsData, WeekendData } from './backend.ts';
import type { Row, Session, Weather } from './pitwall.ts';

/**
 * Pitwall's widgets, drawn with design-system tokens and the teams' own colors; text goes in
 * through textContent. The shell draws the error and stale states around them.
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

const SVG = 'http://www.w3.org/2000/svg';
/** Drawn here, as an older Colony has no such icon. */
function flag(size: number) {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', String(size));
  s.setAttribute('height', String(size));
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', 'M5 21V4h14l-2.5 5L19 14H5M5 9h11.5M9.5 4v10M14 4v10');
  s.append(p);
  return s;
}

const CSS = `
  :host { display: block; height: 100%; container-type: size; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  * { box-sizing: border-box; }
  svg { fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .pad { height: 100%; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3); overflow-y: auto;
    display: flex; flex-direction: column; gap: var(--colony-space-3); }
  .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .muted { color: var(--colony-color-text-muted); }
  .num { font-variant-numeric: tabular-nums; }
  .quiet { margin: auto; text-align: center; display: flex; flex-direction: column; align-items: center; gap: var(--colony-space-2); max-width: 30em; }
  .quiet svg { color: var(--colony-color-text-faint); flex: none; }
  .quiet b { font-family: var(--colony-font-display); font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .quiet span { color: var(--colony-color-text-muted); }
  @container (max-height: 170px) { .quiet svg { display: none; } }
`;

const quiet = (title: string, text: string) =>
  el('div', 'quiet', flag(34), el('b', '', title), el('span', '', text));

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D> extends HTMLElement {
  #data: D | null = null;
  #context: ElementContext | null = null;
  #queued = false;
  protected readonly root = this.attachShadow({ mode: 'open' });
  protected abstract css: string;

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
  connectedCallback() {
    this.queue();
  }
  protected queue() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      // Keep the place in a long list over a refresh.
      const scroll = this.root.querySelector('.pad')?.scrollTop ?? 0;
      this.root.replaceChildren(
        el('style', '', CSS + this.css),
        ...(this.data ? [el('div', 'pad', ...this.view(this.data))] : []),
      );
      const after = this.root.querySelector('.pad');
      if (after && scroll) after.scrollTop = scroll;
    });
  }
  protected abstract view(d: D): Child[];
}

// ---- Race weekend ----------------------------------------------------------------------

/** Chance of rain worth pointing out, as Pitwall does in its own alerts. */
const RAIN = 40;

/** Days, hours, minutes and seconds to go; days only when there are any. */
function parts(ms: number): [number, string][] {
  const s = Math.max(0, Math.floor(ms / 1000));
  const all: [number, string][] = [
    [Math.floor(s / 86_400), 'days'],
    [Math.floor((s % 86_400) / 3600), 'hrs'],
    [Math.floor((s % 3600) / 60), 'min'],
    [s % 60, 'sec'],
  ];
  return all[0]![0] ? all : all.slice(1);
}

class Weekend extends Base<WeekendData> {
  #timer: ReturnType<typeof setInterval> | undefined;
  /** Whether the last drawing still counted down to a session. */
  #counting = false;

  protected css = `
    .hero { position: relative; overflow: hidden; flex: none; display: flex; flex-direction: column; gap: var(--colony-space-2);
      padding: var(--colony-space-3); border-radius: var(--colony-radius);
      border: 1px solid color-mix(in srgb, var(--colony-color-accent) 35%, var(--colony-color-border));
      background: linear-gradient(115deg, color-mix(in srgb, var(--colony-color-accent) 20%, var(--colony-color-surface-raised)), var(--colony-color-surface-raised) 65%); }
    /* A checkered flag, fading in from the right. */
    .hero::before { content: ''; position: absolute; inset: 0 0 0 auto; width: 46%; opacity: 0.09;
      background: conic-gradient(var(--colony-color-text) 25%, transparent 0 50%, var(--colony-color-text) 0 75%, transparent 0) 0 0 / 28px 28px;
      mask-image: linear-gradient(100deg, transparent 10%, black); }
    .hero > * { position: relative; }
    .title { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
    .title b { font-family: var(--colony-font-display); font-size: var(--colony-text-lg); font-weight: var(--colony-weight-bold); line-height: 1.2; }
    .place { font-size: var(--colony-text-xs); }
    .tag { flex: none; padding: 0 var(--colony-space-2); border-radius: var(--colony-radius-pill); font-size: var(--colony-text-xs);
      border: 1px solid var(--colony-color-border); background: var(--colony-color-surface); }
    .count { display: flex; gap: var(--colony-space-2); }
    .count > span { display: flex; flex-direction: column; align-items: center; min-width: 3.1em; padding: var(--colony-space-1) var(--colony-space-2);
      border-radius: var(--colony-radius-sm); background: color-mix(in srgb, var(--colony-color-surface) 80%, transparent); }
    .count b { font-family: var(--colony-font-display); font-size: var(--colony-text-xl); line-height: 1.15; font-weight: var(--colony-weight-bold); }
    .count i { font-style: normal; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
    .now { display: flex; align-items: center; gap: var(--colony-space-2); font-family: var(--colony-font-display); font-size: var(--colony-text-xl);
      line-height: 1.2; font-weight: var(--colony-weight-bold); }
    .dot { flex: none; width: 10px; height: 10px; border-radius: 50%; background: var(--colony-color-down); }
    .what { display: flex; flex-wrap: wrap; column-gap: var(--colony-space-2); min-width: 0; }
    .what b { font-weight: var(--colony-weight-bold); }

    .list { flex: none; display: flex; flex-direction: column; gap: 2px; margin: 0; padding: 0; list-style: none; }
    .list li { display: grid; grid-template-columns: 14px minmax(4.5em, auto) 1fr auto; align-items: center; gap: var(--colony-space-2);
      padding: var(--colony-space-1) var(--colony-space-2); border-radius: var(--colony-radius-sm); min-width: 0; }
    .list .mark { width: 8px; height: 8px; margin: auto; border-radius: 50%; border: 1.5px solid var(--colony-color-text-faint); }
    .list .name { font-weight: var(--colony-weight-medium); white-space: nowrap; }
    .sky { color: var(--colony-color-text-muted); white-space: nowrap; }
    .list .sky { font-size: var(--colony-text-xs); text-align: end; }
    .wet { color: var(--colony-color-text); font-weight: var(--colony-weight-bold); }
    .done { color: var(--colony-color-text-muted); }
    .done .mark { background: var(--colony-color-text-faint); }
    .next { background: color-mix(in srgb, var(--colony-color-accent) 13%, transparent); }
    .next .mark { border-color: var(--colony-color-accent); background: var(--colony-color-accent); }
    .live { background: color-mix(in srgb, var(--colony-color-down) 14%, transparent); }
    .live .mark { border-color: var(--colony-color-down); background: var(--colony-color-down); }
    .cancelled .name { text-decoration: line-through; }

    .more { flex: none; display: flex; flex-wrap: wrap; gap: var(--colony-space-2) var(--colony-space-5); }
    .fact { display: flex; flex-direction: column; gap: var(--colony-space-1); min-width: 0; }
    .fact > .muted { font-size: var(--colony-text-xs); }
    .tires { display: flex; gap: var(--colony-space-3); }
    .tire { display: flex; align-items: center; gap: 5px; }
    .tire::before { content: ''; width: 16px; height: 16px; border-radius: 50%; border: 4px solid var(--ring); background: var(--colony-color-surface); }
    .hard { --ring: var(--colony-color-text); } .medium { --ring: var(--colony-color-degraded); } .soft { --ring: var(--colony-color-down); }

    @media (prefers-reduced-motion: no-preference) {
      .dot { animation: pulse 2s var(--colony-ease) infinite; }
      @keyframes pulse { 50% { opacity: 0.35; } }
    }
    /* Wide: the weekend beside the countdown. */
    @container (min-width: 620px) {
      .pad:has(> .list) { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); grid-template-rows: max-content 1fr; align-items: start; }
      .list { grid-column: 2; grid-row: 1 / span 2; }
    }
    @container (max-width: 300px) {
      .hero { padding: var(--colony-space-2) var(--colony-space-3); }
      .count { gap: var(--colony-space-1); }
      .count > span { flex: 1; min-width: 0; padding: var(--colony-space-1) 0; }
      .count b { font-size: var(--colony-text-lg); }
      .title b { font-size: var(--colony-text-md); }
      .list .sky { display: none; }
      .list li { grid-template-columns: 14px 1fr auto; }
    }
    @container (max-height: 200px) {
      .hero { gap: var(--colony-space-1); padding: var(--colony-space-2) var(--colony-space-3); }
      .place { display: none; }
    }
    @container (max-width: 300px) and (max-height: 200px) { .hero .sky { display: none; } }
  `;

  override connectedCallback() {
    super.connectedCallback();
    this.#timer ??= setInterval(() => this.#tick(), 1000);
  }
  disconnectedCallback() {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  protected view(d: WeekendData): Child[] {
    const { event, sessions } = d;
    this.#counting = false;
    if (!event && !d.next)
      return [
        quiet(
          'No races are scheduled',
          'The countdown starts once Pitwall has the next season’s calendar.',
        ),
      ];
    return [
      this.#hero(d),
      sessions.length > 0 && el('ul', 'list', ...sessions.map((s) => this.#session(s))),
      (d.tires || d.penalties.length > 0) && this.#more(d),
    ];
  }

  /** A session Pitwall called live, or one whose start has passed since it answered. */
  #live(d: WeekendData): string | null {
    const live = d.sessions.find((s) => s.state === 'live');
    if (live) return live.label;
    return d.next && Date.parse(d.next.start) <= Date.now() ? d.next.session : null;
  }

  #hero(d: WeekendData) {
    const { event, next } = d;
    const live = this.#live(d);
    // During the last session of a weekend, what comes next is another event's.
    const name = live && event ? event.name : (next?.event ?? event?.name ?? '');
    const about = event?.name === name ? event : null;
    const title = el('b', 'cut', name);
    title.title = name;
    const hero = el(
      'div',
      'hero',
      el('div', 'title', title, about?.sprint && el('span', 'tag', 'Sprint')),
      about &&
        el(
          'div',
          'place muted cut',
          [`Round ${about.round}`, about.place].filter(Boolean).join(' · '),
        ),
    );
    if (live) {
      hero.append(
        el('div', 'now', el('span', 'dot'), el('span', 'cut', `${live} is on`)),
        next
          ? el(
              'div',
              'muted cut',
              `Next: ${next.event === name ? next.session : next.event}, ${this.#when(next.start)}`,
            )
          : '',
      );
    } else if (next) {
      this.#counting = true;
      hero.append(
        el('div', 'count num'),
        el(
          'div',
          'what',
          el('b', '', next.session),
          el('span', '', this.#when(next.start)),
          next.forecast && this.#sky(next.forecast),
        ),
      );
      this.#count(hero.querySelector('.count')!, next.start);
    } else {
      hero.append(el('div', 'muted', 'No more sessions are scheduled.'));
    }
    return hero;
  }

  #count(box: Element, start: string) {
    const left = parts(Date.parse(start) - Date.now());
    box.setAttribute('role', 'timer');
    // Not read out every second, and left alone by the board's own number animation.
    box.setAttribute('aria-live', 'off');
    box.replaceChildren(
      ...left.map(([n, unit], i) =>
        el('span', '', el('b', '', i ? String(n).padStart(2, '0') : String(n)), el('i', '', unit)),
      ),
    );
  }

  #tick() {
    const next = this.data?.next;
    if (!this.#counting || !next) return;
    const box = this.root.querySelector('.count');
    if (box && Date.parse(next.start) > Date.now()) this.#count(box, next.start);
    else this.queue();
  }

  /** "Sat, Oct 25, 5:00 PM" in Colony's time zone and clock; brief leaves out what isn't needed. */
  #when(t: string, brief = false) {
    const f = this.context?.format;
    return f ? `${this.#day(t, brief)}, ${f.time(t)}` : '';
  }
  #day(t: string, brief: boolean) {
    const timeZone = this.context?.format.prefs?.timezone;
    const day = (at: number) =>
      new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(at);
    const at = Date.parse(t);
    if (day(at) === day(Date.now())) return 'Today';
    const far = Math.abs(at - Date.now()) > 6 * 86_400_000;
    return new Intl.DateTimeFormat(undefined, {
      timeZone,
      ...(far && brief ? {} : { weekday: 'short' }),
      ...(far ? { month: 'short', day: 'numeric' } : {}),
    }).format(at);
  }

  /** "⛅ 21°C · 10% rain", in Colony's unit. */
  #sky(w: Weather) {
    const unit = this.context?.format.prefs?.temperatureUnit ?? 'C';
    const degrees = w.celsius !== null && (unit === 'F' ? (w.celsius * 9) / 5 + 32 : w.celsius);
    const temp = degrees === false ? '' : `${Math.round(degrees)} °${unit}`;
    const rain = w.rain === null ? '' : `${w.rain}% rain`;
    const sky = el(
      'span',
      'sky num',
      [w.icon, temp].filter(Boolean).join(' '),
      temp && rain && ' · ',
      rain && el('span', w.rain! >= RAIN ? 'wet' : '', rain),
    );
    return sky;
  }

  #session(s: Session) {
    const state =
      s.state === 'cancelled'
        ? 'Cancelled'
        : s.start
          ? this.#when(s.start, true)
          : 'Time not known yet';
    const li = el(
      'li',
      s.state,
      el('span', 'mark'),
      el('span', 'name', s.label),
      el('span', 'cut num', s.state === 'live' ? 'On now' : state),
      s.weather && s.state !== 'done'
        ? this.#sky(s.weather)
        : s.state === 'done' && el('span', 'sky', 'Done'),
    );
    return li;
  }

  #more(d: WeekendData) {
    const box = el('div', 'more');
    if (d.tires) {
      const { hard, medium, soft } = d.tires;
      const tire = (kind: string, compound: string) => {
        const t = el('span', `tire ${kind.toLowerCase()}`, compound);
        t.title = kind;
        t.setAttribute('aria-label', `${kind}: ${compound}`);
        return t;
      };
      box.append(
        el(
          'div',
          'fact',
          el('span', 'muted', 'Tires'),
          el('div', 'tires num', tire('Hard', hard), tire('Medium', medium), tire('Soft', soft)),
        ),
      );
    }
    if (d.penalties.length)
      box.append(
        el(
          'div',
          'fact',
          el('span', 'muted', 'Grid penalties'),
          ...d.penalties.map((p) =>
            el('span', '', el('b', '', p.driver), p.text ? `: ${p.text}` : ''),
          ),
        ),
      );
    return box;
  }
}

// ---- Standings -------------------------------------------------------------------------

/** 87.5 after a race cut short; whole points otherwise. */
const points = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

class Standings extends Base<StandingsData> {
  protected css = `
    .tables { display: flex; flex-direction: column; gap: var(--colony-space-3); }
    h4 { margin: 0 0 var(--colony-space-1); display: flex; align-items: baseline; justify-content: space-between; gap: var(--colony-space-2);
      font-size: var(--colony-text-sm); font-weight: var(--colony-weight-bold); }
    h4 .muted { font-size: var(--colony-text-xs); font-weight: var(--colony-weight-normal); }
    ol { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
    li { --team: var(--colony-color-text-faint); position: relative; overflow: hidden; display: grid; align-items: center;
      grid-template-columns: 1.5em minmax(0, 1fr) 2.2em 3.4em 3em; gap: var(--colony-space-2);
      padding: var(--colony-space-1) var(--colony-space-2) var(--colony-space-1) var(--colony-space-3); border-radius: var(--colony-radius-sm);
      background: var(--colony-color-surface-raised); }
    li::before { content: ''; position: absolute; inset: 0 auto 0 0; width: 4px; background: var(--team); }
    /* How far along the leader's points they are. */
    .bar { position: absolute; inset: 0 auto 0 0;
      background: linear-gradient(90deg, color-mix(in srgb, var(--team) 30%, transparent), color-mix(in srgb, var(--team) 10%, transparent)); }
    li > :not(.bar) { position: relative; }
    .pos { font-family: var(--colony-font-display); font-weight: var(--colony-weight-bold); text-align: end; }
    .who { display: flex; align-items: baseline; gap: var(--colony-space-2); min-width: 0; }
    .code { font-family: var(--colony-font-display); font-weight: var(--colony-weight-bold); }
    .star { flex: none; color: var(--colony-color-accent-text, var(--colony-color-accent)); }
    .change { font-size: var(--colony-text-xs); text-align: end; white-space: nowrap; }
    .up { color: var(--colony-color-up); } .down { color: var(--colony-color-down); }
    .gap { text-align: end; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
    .pts { text-align: end; font-weight: var(--colony-weight-bold); }
    .lead { padding-block: var(--colony-space-2); }
    .lead .pos, .lead .pts { font-size: var(--colony-text-md); }
    .lead .code, .lead .full { font-size: var(--colony-text-md); }
    @container (min-width: 620px) { .tables.two { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); align-items: start; } }
    @container (max-width: 330px) {
      li { grid-template-columns: 1.3em minmax(0, 1fr) 2em 2.6em; }
      .gap { display: none; }
      .code + .full { display: none; }
    }
  `;

  protected view(d: StandingsData): Child[] {
    if (d.held)
      return [
        quiet(
          'Hidden, so nothing is spoiled',
          `The standings come back once ${d.held} is marked as watched in Pitwall.`,
        ),
      ];
    const lists = (
      [
        ['Drivers', d.drivers],
        ['Teams', d.teams],
      ] as const
    ).filter((l): l is typeof l & [string, Row[]] => !!l[1]?.length);
    if (!lists.length)
      return [quiet('No standings yet', 'They appear once Pitwall has a race’s results.')];
    return [
      el(
        'div',
        `tables${lists.length > 1 ? ' two' : ''}`,
        ...lists.map(([title, rows], i) =>
          el(
            'section',
            '',
            el('h4', '', title, i === 0 && d.after && el('span', 'muted', d.after)),
            el('ol', '', ...rows.map((r) => this.#row(r, rows[0]!, title === 'Drivers'))),
          ),
        ),
      ),
    ];
  }

  #row(r: Row, leader: Row, driver: boolean) {
    const moved = Math.abs(r.change);
    const change = el(
      'span',
      `change num ${r.change > 0 ? 'up' : r.change < 0 ? 'down' : ''}`,
      moved ? `${r.change > 0 ? '▲' : '▼'}${moved}` : '',
    );
    if (moved)
      change.title = `${r.change > 0 ? 'Up' : 'Down'} ${moved} ${moved === 1 ? 'place' : 'places'}`;
    const star = r.followed && el('span', 'star', '★');
    if (star) star.title = driver ? 'You follow this driver' : 'A driver you follow races here';
    const gap = r.gap > 0 && el('span', 'gap num', `−${points(r.gap)}`);
    if (gap) gap.title = 'Points behind the leader';
    const bar = el('span', 'bar');
    bar.style.width = `${leader.points > 0 ? (r.points / leader.points) * 100 : 0}%`;
    const li = el(
      'li',
      r === leader ? 'lead' : '',
      bar,
      el('span', 'pos num', String(r.pos)),
      el(
        'span',
        'who',
        driver && el('span', 'code', r.code),
        el('span', `full cut${driver ? '' : ' code'}`, r.name),
        star,
      ),
      change,
      gap || el('span', 'gap'),
      el('span', 'pts num', points(r.points)),
    );
    li.title = [r.name, r.team].filter(Boolean).join(', ');
    if (r.color) li.style.setProperty('--team', r.color);
    return li;
  }
}

export function register() {
  customElements.define('colony-pitwall-weekend', Weekend);
  customElements.define('colony-pitwall-standings', Standings);
}
