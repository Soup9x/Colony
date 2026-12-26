import type { Format, WidgetElementContext } from '@colony/sdk';
import type {
  Card,
  GamesData,
  Playable,
  PlayerChannels,
  PlayerData,
  PlayerGame,
  RedZoneData,
  ScoreboardData,
  ServerData,
  Side,
  WatchingData,
} from './riskwatch.ts';

/**
 * Riskwatch in the browser: widget elements built from design-system elements and
 * tokens. Text goes in through textContent. Watch links open Riskwatch's own player in a new
 * tab; the player widget shows that player in a frame, once Riskwatch allows it. Video never
 * passes through Colony.
 */

type Opts = Record<string, unknown>;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function badge(text: string, tone = 'neutral') {
  const b = document.createElement('colony-badge');
  b.setAttribute('tone', tone);
  b.textContent = text;
  return b;
}

/** A link that opens in a new tab, only for http(s) URLs. */
function link(href: string | null, text: string, cls = '') {
  if (!href || !/^https?:\/\//i.test(href)) return el('span', cls, text);
  const a = el('a', cls, text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

const BASE_CSS = `
  :host { display: block; height: 100%; box-sizing: border-box; color: var(--colony-color-text);
    font-size: var(--colony-text-sm); }
  .scroll { height: 100%; overflow: auto; box-sizing: border-box; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3); }
  .muted { color: var(--colony-color-text-muted); }
  .empty { color: var(--colony-color-text-muted); padding: var(--colony-space-3); }
  a { color: inherit; text-decoration: none; }
  a:hover { color: var(--colony-color-accent); }
  a:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; border-radius: var(--colony-radius-sm); }
  h4 { margin: var(--colony-space-2) 0 var(--colony-space-1); font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium);
    text-transform: uppercase; letter-spacing: 0.06em; color: var(--colony-color-text-muted); display: flex; align-items: center; gap: var(--colony-space-2); }
  h4:first-child { margin-top: 0; }
  .watch { flex: none; font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium); padding: 2px var(--colony-space-2);
    border-radius: var(--colony-radius-pill); border: 1px solid var(--colony-color-border); }
  .watch.live { background: var(--colony-color-accent); color: var(--colony-color-accent-contrast); border-color: transparent; }
  .watch.live:hover { color: var(--colony-color-accent-contrast); filter: brightness(1.1); }
  .mark { flex: none; width: 32px; height: 32px; display: grid; place-items: center; }
  .mark img { max-width: 100%; max-height: 100%; object-fit: contain; }
  .mono { width: 100%; height: 100%; box-sizing: border-box; display: grid; place-items: center; border-radius: 50%;
    border: 2px solid color-mix(in srgb, var(--team) 72%, var(--colony-color-text)); background: color-mix(in srgb, var(--team) 30%, var(--colony-color-surface));
    font-size: 10px; font-weight: var(--colony-weight-bold); }
  .live { display: inline-flex; align-items: center; gap: var(--colony-space-1); color: var(--colony-color-down); font-weight: var(--colony-weight-bold); }
  .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--colony-color-down); flex: none; }
  @media (prefers-reduced-motion: no-preference) {
    .dot { animation: pulse 2s var(--colony-ease) infinite; }
    @keyframes pulse { 50% { opacity: 0.35; } }
  }
  /* The two teams' colors, one from each side. */
  .teams { --away: var(--colony-color-accent); --home: var(--colony-color-accent);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius);
    background:
      linear-gradient(115deg, color-mix(in srgb, var(--away) 26%, transparent), transparent 48%),
      linear-gradient(295deg, color-mix(in srgb, var(--home) 26%, transparent), transparent 48%),
      var(--colony-color-surface-raised); }
  .calm { height: 100%; box-sizing: border-box; padding: var(--colony-space-3); display: flex; flex-direction: column;
    align-items: center; justify-content: center; gap: var(--colony-space-1); text-align: center; color: var(--colony-color-text-muted); }
  .calm b { color: var(--colony-color-text); font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .calm .chip { display: grid; place-items: center; width: 44px; height: 44px; margin-bottom: var(--colony-space-1); border-radius: var(--colony-radius);
    color: var(--colony-color-accent); background: color-mix(in srgb, var(--colony-color-accent) 16%, transparent); }
  .foot { margin-top: var(--colony-space-2); font-size: var(--colony-text-xs); color: var(--colony-color-text-faint); }
`;

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Widget<D> extends HTMLElement {
  #options: Opts = {};
  #data: D | null = null;
  #size = '2x2';
  #context: WidgetElementContext | null = null;
  #status = 'ok';
  #queued = false;
  protected readonly root = this.attachShadow({ mode: 'open' });

  protected abstract css: string;
  protected abstract view(d: D): Node | Node[];

  get options(): Opts {
    return this.#options;
  }
  set options(v: Opts) {
    this.#options = v ?? {};
    this.queue();
  }
  get data(): D | null {
    return this.#data;
  }
  set data(v: D | null) {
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
    const d = this.data;
    const v = d ? this.view(d) : el('div', 'empty', this.status === 'error' ? '' : '…');
    this.root.replaceChildren(style, ...(Array.isArray(v) ? v : [v]));
  }
}

// ---- Teams ------------------------------------------------------------------------------

/** Team colors arrive as "#rrggbb"; anything else falls back to the accent color. */
const teamColor = (s: Side) =>
  s.color && /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : 'var(--colony-color-accent)';

/** Gives a `.teams` box the colors of the game's two teams. */
function paint(box: HTMLElement, c: Card) {
  if (!c.away || !c.home) return;
  box.style.setProperty('--away', teamColor(c.away));
  box.style.setProperty('--home', teamColor(c.home));
}

/** A team's logo, or its initials in its color. */
function mark(s: Side) {
  const box = el('span', 'mark');
  const mono = el('span', 'mono', s.abbreviation.slice(0, 4));
  mono.style.setProperty('--team', teamColor(s));
  if (s.logo && /^https:\/\//i.test(s.logo)) {
    const img = el('img');
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => box.replaceChildren(mono));
    img.src = s.logo;
    box.append(img);
  } else box.append(mono);
  return box;
}

function liveMark() {
  const live = el('span', 'live');
  live.append(el('span', 'dot'), document.createTextNode('LIVE'));
  return live;
}

function icon(name: string, size = 16) {
  const i = document.createElement('colony-icon');
  i.setAttribute('name', name);
  i.setAttribute('size', String(size));
  return i;
}

/** Nothing to show: an icon and a friendly line instead of an empty box. */
function calm(glyph: string, title: string, text: string) {
  const box = el('div', 'calm');
  const chip = el('span', 'chip');
  chip.append(icon(glyph, 22));
  box.append(chip, el('b', '', title), el('span', '', text));
  return box;
}

/** "Hawks 91 – 88 Lakers": away on the left, what matters now in the middle, home on the right. */
const DUEL_CSS = `
  .duel { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center; gap: var(--colony-space-2) var(--colony-space-3); min-width: 0; }
  .side { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .side.home { flex-direction: row-reverse; text-align: end; }
  .side .team { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--colony-text-md); }
  .side .short { display: none; }
  .mid { display: flex; flex-direction: column; align-items: center; min-width: 0; text-align: center; }
  .big { font-family: var(--colony-font-display); font-size: var(--colony-text-xl); line-height: 1.15; font-weight: var(--colony-weight-bold);
    font-variant-numeric: tabular-nums; white-space: nowrap; }
  .big .behind { color: var(--colony-color-text-muted); font-weight: var(--colony-weight-medium); }
  .big .dash { margin: 0 0.3em; color: var(--colony-color-text-faint); }
  .big.time { font-size: var(--colony-text-lg); }
  .under { display: flex; align-items: center; gap: 5px; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); white-space: nowrap; }
  .lead { font-weight: var(--colony-weight-bold); }
  @container (max-width: 430px) { .side .full { display: none; } .side .short { display: inline; } }
  @container (max-width: 270px) { .side .team { display: none; } .duel { gap: var(--colony-space-2); } .big { font-size: var(--colony-text-lg); } }
`;

function side(s: Side, at: 'away' | 'home') {
  const box = el('span', `side ${at}`);
  const name = el('span', s.leading ? 'team lead' : 'team');
  name.title = s.name;
  name.append(el('span', 'full', s.name), el('span', 'short', s.abbreviation || s.name));
  box.append(mark(s), name);
  return box;
}

function score(away: Side, home: Side) {
  const big = el('span', 'big');
  const behind = (me: Side, other: Side) => (other.leading && !me.leading ? 'behind' : '');
  big.append(
    el('span', behind(away, home), away.score ?? ''),
    el('span', 'dash', '–'),
    el('span', behind(home, away), home.score ?? ''),
  );
  return big;
}

// ---- Games -----------------------------------------------------------------------------

class Games extends Widget<GamesData> {
  protected css = `${DUEL_CSS}
    .scroll { container-type: inline-size; }
    .list { display: grid; gap: var(--colony-space-2); }
    .game { display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0; padding: var(--colony-space-2) var(--colony-space-3); }
    .body { flex: 1; min-width: 0; }
    .body:hover { color: inherit; } a.body:hover :is(.team, .solo) { text-decoration: underline; }
    .next { background:
      linear-gradient(115deg, color-mix(in srgb, var(--away) 13%, transparent), transparent 40%),
      linear-gradient(295deg, color-mix(in srgb, var(--home) 13%, transparent), transparent 40%), var(--colony-color-surface); }
    .next .mark { width: 26px; height: 26px; }
    .single { display: flex; align-items: center; justify-content: space-between; gap: var(--colony-space-3); }
    .solo { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--colony-text-md); }
    h4 { color: var(--colony-color-text-muted); }
    h4::after { content: ''; flex: 1; height: 1px; background: var(--colony-color-border); }
    * + h4 { margin-top: var(--colony-space-3); }
    @container (min-width: 760px) { .list { grid-template-columns: 1fr 1fr; } }
    @container (max-width: 340px) { .game { padding: var(--colony-space-2); gap: var(--colony-space-2); } .game .opt { display: none; } }
  `;

  /** The score, or when it starts, with the clock or the league under it. */
  private middle(c: Card) {
    const f = this.format;
    const mid = el('span', 'mid');
    const scored = c.away?.score != null && c.home?.score != null;
    const under = el('span', 'under');
    if (scored) mid.append(score(c.away!, c.home!));
    if (c.live) {
      if (!scored) mid.append(liveMark());
      else under.append(el('span', 'dot'));
      const now = c.detail || (c.waiting ? 'Waiting for signal' : '');
      if (now) under.append(el('span', '', now));
      under.append(el('span', now ? 'opt' : '', now ? `· ${c.league}` : c.league));
    } else {
      const time = c.timeTbd ? 'TBD' : f ? f.time(c.start) : c.start.slice(11, 16);
      mid.append(el('span', 'big time', time));
      under.append(el('span', '', c.league));
      if (f && !c.timeTbd) under.append(el('span', 'opt', `· ${f.relative(c.start)}`));
    }
    mid.append(under);
    return mid;
  }

  private row(c: Card) {
    const row = el('article', `game teams${c.live ? '' : ' next'}`);
    paint(row, c);
    const body = link(c.detailsUrl, '', 'body');
    body.title = `${c.title}: details`;
    const inner = el('span', c.away && c.home ? 'duel' : 'single');
    if (c.away && c.home) inner.append(side(c.away, 'away'), this.middle(c), side(c.home, 'home'));
    else inner.append(el('span', 'solo', c.title), this.middle(c));
    body.append(inner);
    row.append(body);
    if (c.watchUrl) {
      const watch = link(c.watchUrl, 'Watch', c.live ? 'watch live' : 'watch');
      watch.setAttribute('aria-label', `Watch ${c.title}`);
      row.append(watch);
    }
    return row;
  }

  /** Days apart from today get their own heading when the list spans more than one day. */
  private dayOf(iso: string) {
    const f = this.format;
    return f ? f.date(iso) : iso.slice(0, 10);
  }

  protected view(d: GamesData) {
    if (!d.live.length && !d.upcoming.length)
      return calm('calendar', 'No games', 'Nothing on now or coming up.');
    const wrap = el('div', 'scroll');
    if (d.live.length) {
      const h = el('h4');
      h.append(el('span', 'dot'), document.createTextNode(`Live now · ${d.live.length}`));
      const list = el('div', 'list');
      for (const c of d.live) list.append(this.row(c));
      wrap.append(h, list);
    }
    const today = this.dayOf(new Date().toISOString());
    let day = '';
    let list: HTMLElement | null = null;
    for (const c of d.upcoming) {
      const gd = this.dayOf(c.start);
      if (!list || gd !== day) {
        day = gd;
        wrap.append(el('h4', '', gd === today ? 'Coming up' : gd));
        list = el('div', 'list');
        wrap.append(list);
      }
      list.append(this.row(c));
    }
    if (d.more > 0) wrap.append(el('div', 'foot', `${d.more} more not shown`));
    return wrap;
  }
}

// ---- Scoreboard ------------------------------------------------------------------------

class Scoreboard extends Widget<ScoreboardData> {
  protected css = `
    .grid { display: grid; gap: var(--colony-space-3); grid-template-columns: repeat(auto-fill, minmax(min(100%, 210px), 1fr)); }
    .card { display: flex; flex-direction: column; gap: var(--colony-space-2); min-width: 0; box-sizing: border-box; padding: var(--colony-space-3); }
    .top, .foot2 { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0;
      font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
    .foot2 { margin-top: auto; justify-content: space-between; min-height: 24px; }
    .clock { margin-left: auto; white-space: nowrap; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; }
    .team { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
    .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--colony-text-md); }
    .score { font-size: var(--colony-text-xl); line-height: 1; font-variant-numeric: tabular-nums; color: var(--colony-color-text-muted); }
    .leading { font-weight: var(--colony-weight-bold); color: var(--colony-color-text); }
    .solo { font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  `;

  private team(s: Side) {
    const row = el('div', 'team');
    const lead = s.leading ? ' leading' : '';
    row.append(mark(s), el('span', `name${lead}`, s.name));
    if (s.score !== null) row.append(el('span', `score${lead}`, s.score));
    return row;
  }

  private when(c: Card) {
    const f = this.format;
    if (c.timeTbd) return f ? `${f.date(c.start)}, time TBD` : 'Time TBD';
    if (!f) return c.start.slice(11, 16);
    const today = f.date(new Date().toISOString()) === f.date(c.start);
    return today ? f.time(c.start) : f.dateTime(c.start);
  }

  private card(c: Card) {
    const card = el('article', 'card teams');
    const top = el('div', 'top');
    top.append(badge(c.league));
    if (c.live) {
      top.append(liveMark(), el('span', 'clock', c.detail));
    } else top.append(el('span', 'clock', this.when(c)));
    card.append(top);
    if (c.away && c.home) {
      paint(card, c);
      card.append(this.team(c.away), this.team(c.home));
    } else card.append(el('div', 'solo', c.title));
    const foot = el('div', 'foot2');
    foot.append(link(c.detailsUrl, 'Details'));
    if (c.waiting && c.live) foot.append(el('span', '', 'Waiting for signal'));
    else if (!c.live && !c.timeTbd && this.format)
      foot.append(el('span', '', this.format.relative(c.start)));
    if (c.watchUrl) {
      const watch = link(c.watchUrl, 'Watch', c.live ? 'watch live' : 'watch');
      watch.setAttribute('aria-label', `Watch ${c.title}`);
      foot.append(watch);
    }
    card.append(foot);
    return card;
  }

  protected view(d: ScoreboardData) {
    const wrap = el('div', 'scroll');
    if (!d.cards.length) {
      wrap.append(el('div', 'muted', 'No games on now or coming up.'));
      return wrap;
    }
    const grid = el('div', 'grid');
    for (const c of d.cards) grid.append(this.card(c));
    wrap.append(grid);
    if (d.more > 0) wrap.append(el('div', 'foot', `${d.more} more not shown`));
    return wrap;
  }
}

// ---- Now watching ----------------------------------------------------------------------

/** The accent turned around the color wheel: colors that follow the theme. */
const HUES = [0, 190, 250, 145, 60, 300, 100, 220];
const hue = (n: number) =>
  `oklch(from var(--colony-color-accent) l c calc(h + ${HUES[n % HUES.length]}))`;
function hash(name: string) {
  let n = 0;
  for (const ch of name) n = (n * 31 + ch.codePointAt(0)!) >>> 0;
  return n;
}

/** A color per person, and no two the same while there are enough. */
function colorsOf(names: string[]) {
  const colors = new Map<string, string>();
  const taken = new Set<number>();
  for (const name of [...names].sort()) {
    let n = hash(name) % HUES.length;
    for (let i = 0; i < HUES.length && taken.has(n); i++) n = (n + 1) % HUES.length;
    taken.add(n);
    colors.set(name, hue(n));
  }
  return colors;
}

function face(name: string | null, color = '') {
  const f = el('span', 'face');
  f.setAttribute('aria-hidden', 'true');
  if (name) {
    f.textContent = [...name][0] ?? '';
    if (color) f.style.setProperty('--c', color);
  } else f.append(icon('user'));
  return f;
}

class Watching extends Widget<WatchingData> {
  protected css = `${DUEL_CSS}
    .sum { display: flex; align-items: center; gap: var(--colony-space-2); margin-bottom: var(--colony-space-3); color: var(--colony-color-text-muted); }
    .sum b { font-family: var(--colony-font-display); font-size: var(--colony-text-2xl); line-height: 1; color: var(--colony-color-text); font-variant-numeric: tabular-nums; }
    .sum .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .crowd { display: flex; flex: none; }
    .crowd .face { box-shadow: 0 0 0 2px var(--colony-color-surface); }
    .crowd .face + .face { margin-inline-start: -8px; }
    .grid { display: grid; gap: var(--colony-space-3); grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr)); }
    .ch { container-type: inline-size; min-width: 0; padding: var(--colony-space-3); display: flex; flex-direction: column; gap: var(--colony-space-2); }
    .ch.plain { --away: var(--c); --home: var(--c); }
    .head { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
    .head .fill { flex: 1; }
    .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium);
      color: var(--colony-color-text); }
    .chip2 { flex: none; display: grid; place-items: center; width: 32px; height: 32px; border-radius: var(--colony-radius); color: var(--c);
      background: color-mix(in srgb, var(--c) 18%, transparent); }
    .low.ch { padding: var(--colony-space-2) var(--colony-space-3); }
    .low .row { display: flex; align-items: center; gap: var(--colony-space-3); } .low .duel { flex: 1; }
    @container (max-width: 230px) { .q { display: none; } }
    @container (max-width: 340px) { .low .side .team { display: none; } }
    ul { list-style: none; margin: 0; padding: var(--colony-space-2) 0 0; display: grid; gap: var(--colony-space-2);
      border-top: 1px solid color-mix(in srgb, var(--colony-color-text) 10%, transparent); }
    li { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
    .face { --c: var(--colony-color-accent); flex: none; width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; text-transform: uppercase;
      font-size: var(--colony-text-xs); font-weight: var(--colony-weight-bold); color: var(--colony-color-text);
      background: color-mix(in srgb, var(--c) 42%, var(--colony-color-surface)); }
    .who { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.25; }
    .who > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .small { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
    .time { flex: none; display: inline-flex; align-items: center; gap: var(--colony-space-1); font-variant-numeric: tabular-nums; }
  `;

  private colors = new Map<string, string>();

  /** "1h 36m": whole minutes, so the seconds don't jump at every refresh. */
  private since(iso: string) {
    const min = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
    if (!(min >= 1)) return 'just now';
    return this.format ? this.format.duration(min * 60_000) : `${min}m`;
  }

  private viewer(v: WatchingData['channels'][number]['viewers'][number]) {
    const li = el('li');
    const who = el('span', 'who');
    const device = v.device || 'Unknown device';
    if (v.name) who.append(el('span', '', v.name), el('span', 'small', device));
    else who.append(el('span', '', device));
    const time = el('span', 'small time');
    time.append(icon('clock', 12), document.createTextNode(this.since(v.startedAt)));
    li.append(face(v.name, this.colors.get(v.name ?? '')), who, time);
    return li;
  }

  /** `low`: a widget two rows high, where who is watching should still fit under the game. */
  private channel(c: WatchingData['channels'][number], low: boolean) {
    const g = c.game;
    const box = el('article', `ch teams${low ? ' low' : ''}`);
    box.title = c.name;
    const watch = c.watchUrl ? link(c.watchUrl, 'Watch', 'watch live') : null;
    watch?.setAttribute('aria-label', `Watch ${c.name}`);
    const quality = c.quality ? [badge(c.quality, 'accent')] : [];
    for (const q of quality) q.classList.add('q');
    const head = el('div', 'head');
    if (g?.away && g.home) {
      paint(box, g);
      const mid = el('span', 'mid');
      if (g.away.score !== null && g.home.score !== null) mid.append(score(g.away, g.home));
      else mid.append(liveMark());
      if (g.detail) mid.append(el('span', 'under', g.detail));
      const duel = el('div', 'duel');
      duel.append(side(g.away, 'away'), mid, side(g.home, 'home'));
      if (low) {
        const row = el('div', 'row');
        row.append(duel, ...(watch ? [watch] : []));
        box.append(row);
      } else {
        head.append(badge(g.league), ...quality, el('span', 'fill'), ...(watch ? [watch] : []));
        box.append(head, duel);
      }
    } else {
      const name = g?.title ?? c.name;
      box.classList.add('plain');
      box.style.setProperty('--c', hue(hash(name)));
      const chip = el('span', 'chip2');
      chip.append(icon('monitor', 18));
      head.append(chip, el('span', 'title', name), ...(watch ? [watch] : []));
      box.append(head);
      const sub = el('div', 'head');
      if (g) sub.append(badge(g.league));
      sub.append(...quality);
      if (g?.detail) sub.append(el('span', '', g.detail));
      if (sub.childElementCount && !low) box.append(sub);
    }
    const ul = el('ul');
    for (const v of c.viewers) ul.append(this.viewer(v));
    box.append(ul);
    return box;
  }

  protected view(d: WatchingData) {
    if (!d.admin)
      return calm('lock', "Needs an admin's key", "Who is watching needs an admin's API key.");
    if (!d.channels.length) return calm('monitor', 'All quiet', 'Nobody is watching right now.');
    const wrap = el('div', 'scroll');
    const low = this.cells.h <= 2;
    const sum = el('div', 'sum');
    const n = d.channels.length;
    sum.append(
      el('b', '', String(d.viewers)),
      el('span', 'label', `watching ${n} ${n === 1 ? 'channel' : 'channels'}`),
    );
    const names = new Set(d.channels.flatMap((c) => c.viewers.map((v) => v.name)));
    const known = [...names].filter((x) => x !== null);
    this.colors = colorsOf(known);
    if (known.length > 1) {
      const crowd = el('span', 'crowd');
      crowd.append(...known.slice(0, 5).map((x) => face(x, this.colors.get(x))));
      sum.append(crowd);
    }
    const grid = el('div', 'grid');
    for (const c of d.channels) grid.append(this.channel(c, low));
    if (!low) wrap.append(sum);
    wrap.append(grid);
    return wrap;
  }
}

// ---- Player ----------------------------------------------------------------------------

const PLAYER_CSS = `
  .box { position: relative; height: 100%; display: flex; flex-direction: column; overflow: hidden; border-radius: inherit; }
  .bar { flex: none; display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0;
    padding: var(--colony-space-1) var(--colony-space-2) var(--colony-space-1) var(--colony-space-3); }
  .bar .now { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--colony-weight-medium); }
  .screen { position: relative; flex: 1; min-height: 0; }
  iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: black; }
  /* Over the picture, so choosing something else doesn't stop what plays. */
  .pick { position: absolute; inset: 0; overflow: auto; box-sizing: border-box; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3);
    background: var(--colony-color-surface); }
  [hidden] { display: none !important; }
  input { width: 100%; box-sizing: border-box; padding: var(--colony-space-2) var(--colony-space-3); font: inherit; color: inherit;
    background: var(--colony-color-surface-raised); border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); }
  input:focus-visible, button:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 1px; }
  ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--colony-space-1); }
  .game { padding: var(--colony-space-1); border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); background: var(--colony-color-surface-raised); }
  button { font: inherit; color: inherit; background: none; border: 0; border-radius: var(--colony-radius-sm); cursor: pointer; }
  .row { width: 100%; display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; padding: var(--colony-space-1) var(--colony-space-2); text-align: start; }
  .row .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row .m { flex: none; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); font-variant-numeric: tabular-nums; }
  .row colony-icon { flex: none; color: var(--colony-color-accent); }
  .row:hover, .way:hover { background: color-mix(in srgb, var(--colony-color-accent) 14%, transparent); }
  .ways { display: flex; flex-wrap: wrap; gap: var(--colony-space-1); padding: 0 var(--colony-space-2) var(--colony-space-1); }
  .way { font-size: var(--colony-text-xs); padding: 2px var(--colony-space-2); border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius-pill); }
  [aria-current='true'] { color: var(--colony-color-accent); }
  .pick h4 { margin-top: var(--colony-space-3); }
  .help { display: grid; gap: var(--colony-space-2); justify-items: start; }
  .help p { margin: 0; }
  code { font-size: var(--colony-text-xs); overflow-wrap: anywhere; user-select: all; }
`;

/** Riskwatch's page with only the player. */
const embedUrl = (base: string, p: Playable) =>
  `${base}/embed/watch/${p.kind === 'stream' ? 'stream/' : ''}${p.id}`;

/** What stops a page at `here` from showing the player, or null. */
export function playerProblem(
  d: Pick<PlayerData, 'url' | 'allowed'>,
  here: string,
): 'insecure' | 'not-allowed' | null {
  if (here.startsWith('https:') && !d.url.startsWith('https:')) return 'insecure';
  return d.allowed?.includes(here) ? null : 'not-allowed';
}

/** Built once and then changed: drawing it anew would start the video over. */
class Player extends HTMLElement {
  #data: PlayerData | null = null;
  #context: WidgetElementContext | null = null;
  #playing: Playable | null = null;
  #open = true;
  #found: PlayerChannels['channels'] = [];
  #query = '';
  #searchNote = '';
  #timer: ReturnType<typeof setTimeout> | undefined;
  #drawn = '';
  #now = el('span', 'now');
  #switch = document.createElement('colony-button');
  #stop = document.createElement('colony-button');
  #bar = el('div', 'bar');
  #screen = el('div', 'screen');
  #pick = el('div', 'pick');
  #search = el('input');
  #results = el('div');
  #list = el('div');
  #frame: HTMLIFrameElement | null = null;

  constructor() {
    super();
    const style = el('style');
    style.textContent = BASE_CSS + PLAYER_CSS;
    for (const b of [this.#switch, this.#stop]) {
      b.setAttribute('size', 'sm');
      b.setAttribute('variant', 'ghost');
    }
    this.#stop.textContent = 'Stop';
    this.#switch.addEventListener('click', () => {
      this.#open = !this.#open;
      this.#draw();
    });
    this.#stop.addEventListener('click', () => this.#play(null));
    this.#bar.append(this.#now, this.#switch, this.#stop);
    this.#search.type = 'search';
    this.#search.maxLength = 100;
    this.#search.placeholder = 'Find a channel';
    this.#search.setAttribute('aria-label', 'Find a channel');
    this.#search.addEventListener('input', () => {
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => void this.#find(this.#search.value.trim()), 300);
    });
    this.#results.setAttribute('role', 'status');
    this.#pick.append(this.#search, this.#results, this.#list);
    this.#screen.append(this.#pick);
    const box = el('div', 'box');
    box.append(this.#bar, this.#screen);
    this.attachShadow({ mode: 'open' }).append(style, box);
  }

  get data() {
    return this.#data;
  }
  set data(v: PlayerData | null) {
    this.#data = v;
    this.#draw();
  }
  get context() {
    return this.#context;
  }
  set context(v: WidgetElementContext | null) {
    this.#context = v;
    this.#draw();
  }
  connectedCallback() {
    this.dataset.bleed = '';
    this.#draw();
  }
  disconnectedCallback() {
    clearTimeout(this.#timer);
  }

  /** What this browser watched here last: offered again, never started by itself. */
  get #lastKey() {
    return `colony-riskwatch-player-${this.#context?.widgetId ?? ''}`;
  }
  #last(): Playable | null {
    try {
      const v = JSON.parse(localStorage.getItem(this.#lastKey) ?? 'null') as Playable | null;
      return v && Number.isInteger(v.id) && typeof v.title === 'string' ? v : null;
    } catch {
      return null;
    }
  }

  #play(p: Playable | null) {
    this.#playing = p;
    this.#open = !p;
    // Taking the frame away ends the stream at once.
    this.#frame?.remove();
    this.#frame = null;
    if (p && this.#data) {
      const f = el('iframe');
      f.title = `Riskwatch player: ${p.title}`;
      f.allow = 'autoplay; fullscreen; picture-in-picture';
      f.referrerPolicy = 'no-referrer';
      // Signing in opens Riskwatch in a tab of its own, which must work like any other.
      f.setAttribute(
        'sandbox',
        'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox',
      );
      f.src = embedUrl(this.#data.url, p);
      this.#frame = f;
      this.#screen.prepend(f);
      try {
        localStorage.setItem(this.#lastKey, JSON.stringify(p));
      } catch {
        // Not remembered.
      }
    }
    this.#draw();
    // The button that was pressed may be gone.
    if (this.#open) this.#search.focus();
    else this.#switch.focus();
  }

  async #find(q: string) {
    this.#query = q;
    this.#found = [];
    this.#searchNote = q ? 'Searching…' : '';
    this.#drawResults();
    if (!q) return;
    try {
      const r = await this.#context?.load?.<PlayerChannels>({ q });
      if (q !== this.#query) return;
      this.#found = r?.channels ?? [];
      this.#searchNote = this.#found.length ? '' : 'No channel found.';
    } catch (e) {
      if (q !== this.#query) return;
      this.#searchNote = e instanceof Error ? e.message : 'The search failed.';
    }
    this.#drawResults();
  }

  #isPlaying = (p: Playable) => this.#playing?.kind === p.kind && this.#playing.id === p.id;

  #row(p: Playable, text: string, before: string, after = '') {
    const b = el('button', 'row');
    b.type = 'button';
    b.setAttribute('aria-current', String(this.#isPlaying(p)));
    if (before) b.append(el('span', 'm', before));
    b.append(el('span', 't', text));
    if (after) b.append(el('span', 'm', after));
    b.append(icon('play', 14));
    b.addEventListener('click', () => this.#play(p));
    return b;
  }

  #drawResults() {
    const list = el('ul');
    for (const c of this.#found) {
      const li = el('li');
      const p: Playable = { kind: 'channel', id: c.id, label: c.name, title: c.name };
      li.append(this.#row(p, c.name, c.number === null ? '' : String(c.number)));
      list.append(li);
    }
    const nodes: Node[] = [];
    if (this.#searchNote) nodes.push(el('p', 'muted', this.#searchNote));
    if (this.#found.length) nodes.push(el('h4', '', 'Channels'), list);
    this.#results.replaceChildren(...nodes);
  }

  #game(g: PlayerGame) {
    const f = this.#context?.format;
    const li = el('li', 'game');
    const main = g.ways[0]!;
    const when = g.live ? (g.waiting ? 'Waiting for signal' : g.detail) : f ? f.time(g.start) : '';
    li.append(this.#row(main, g.title, g.league, when));
    if (g.ways.length > 1) {
      const ways = el('div', 'ways');
      for (const w of g.ways) {
        const b = el('button', 'way', w.label);
        b.type = 'button';
        b.setAttribute('aria-current', String(this.#isPlaying(w)));
        b.setAttribute('aria-label', `Watch ${g.title}: ${w.label}`);
        b.addEventListener('click', () => this.#play(w));
        ways.append(b);
      }
      li.append(ways);
    }
    return li;
  }

  #games(d: PlayerData): Node[] {
    const nodes: Node[] = [];
    const last = this.#playing ? null : this.#last();
    if (last) nodes.push(el('h4', '', 'Watched last'), this.#row(last, last.title, ''));
    for (const [name, games] of [
      ['Live now', d.games.filter((g) => g.live)],
      ['Starting soon', d.games.filter((g) => !g.live)],
    ] as const) {
      if (!games.length) continue;
      const ul = el('ul');
      ul.append(...games.map((g) => this.#game(g)));
      nodes.push(el('h4', '', name), ul);
    }
    if (!d.games.length)
      nodes.push(el('h4', '', 'Live now'), el('p', 'muted', 'No game with a channel is on.'));
    return nodes;
  }

  #help(d: PlayerData, problem: 'insecure' | 'not-allowed'): Node[] {
    const box = el('div', 'help');
    if (problem === 'insecure') {
      box.append(
        el('b', '', 'Riskwatch needs an https address'),
        el(
          'p',
          'muted',
          `Colony is open over https, and browsers don't show ${d.url} inside it. Give Riskwatch an https address and put it in Public address (for links), under Admin → Integrations.`,
        ),
      );
    } else {
      box.append(
        el('b', '', 'Let Colony show the player'),
        el(
          'p',
          'muted',
          'Update Riskwatch, add this line to the .env file in its folder, and run “docker compose up -d” there. It can take a minute to show here. If the line is there already, add this address after a comma.',
        ),
        el('code', '', `RISKWATCH_EMBED_ORIGINS=${location.origin}`),
      );
    }
    box.append(link(d.url, 'Open Riskwatch', 'watch'));
    return [box];
  }

  #draw() {
    const d = this.#data;
    if (!this.isConnected || !d || !this.#context) return;
    const problem = playerProblem(d, location.origin);
    const playing = this.#playing;
    this.#bar.hidden = !playing;
    this.#now.textContent = playing?.title ?? '';
    this.#now.title = playing?.title ?? '';
    this.#switch.textContent = this.#open ? 'Back' : 'Switch';
    this.#pick.hidden = !this.#open;
    this.#search.hidden = problem !== null || !this.#context.load;
    this.#results.hidden = this.#search.hidden;
    // The same list again would take the focus from whoever is choosing.
    const key = JSON.stringify([d, playing, this.#open]);
    if (key === this.#drawn) return;
    this.#drawn = key;
    this.#list.replaceChildren(...(problem ? this.#help(d, problem) : this.#games(d)));
    if (!problem) this.#drawResults();
  }
}

// ---- Server ----------------------------------------------------------------------------

class Server extends Widget<ServerData> {
  protected css = `
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(90px, 1fr)); gap: var(--colony-space-3); margin-bottom: var(--colony-space-3); }
    .meters { display: grid; gap: var(--colony-space-2); }
    .notes { margin-top: var(--colony-space-3); display: flex; flex-wrap: wrap; gap: var(--colony-space-1); }
    .head { display: flex; align-items: center; justify-content: space-between; gap: var(--colony-space-2); margin-bottom: var(--colony-space-2); }
  `;

  protected view(d: ServerData) {
    const wrap = el('div', 'scroll');
    const head = el('div', 'head');
    const st = document.createElement('colony-status');
    st.setAttribute('state', d.state);
    st.setAttribute('label', d.state === 'up' ? 'Healthy' : 'Needs a look');
    if (d.reasons.length) st.setAttribute('reason', d.reasons.join('; '));
    head.append(st, link(d.url, `${d.server} · v${d.version}`, 'muted'));
    wrap.append(head);
    if (!d.admin) {
      wrap.append(
        el(
          'div',
          'muted',
          "Server health needs an admin's API key. This key can show games and RedZone.",
        ),
      );
      return wrap;
    }
    const stats = el('div', 'stats');
    const stat = (label: string, value: number, status?: string) => {
      const s = document.createElement('colony-stat');
      s.setAttribute('label', label);
      s.setAttribute('value', String(value));
      if (status) s.setAttribute('status', status);
      return s;
    };
    stats.append(
      stat('Watching', d.viewers),
      stat('Games on air', d.eventChannels),
      stat('To fix', d.openIssues, d.openIssues ? 'degraded' : undefined),
    );
    wrap.append(stats);
    const meters = el('div', 'meters');
    for (const p of d.providers) {
      const m = document.createElement('colony-meter');
      m.setAttribute('label', p.error ? `${p.name} (refresh failed)` : p.name);
      m.setAttribute('value', String(p.inUse));
      if (p.max > 0) {
        m.setAttribute('max', String(p.max));
        m.setAttribute('warn', String(Math.max(1, p.max - 1)));
        m.setAttribute('crit', String(p.max));
      } else m.setAttribute('max', String(Math.max(p.inUse, 1)));
      m.setAttribute('unit', p.max > 0 ? ` / ${p.max}` : ' (no limit)');
      meters.append(m);
    }
    wrap.append(meters);
    const notes = el('div', 'notes');
    if (d.updateAvailable) notes.append(badge('Update available', 'accent'));
    for (const r of d.reasons) notes.append(badge(r, 'degraded'));
    if (notes.childElementCount) wrap.append(notes);
    return wrap;
  }
}

// ---- RedZone ---------------------------------------------------------------------------

class RedZone extends Widget<RedZoneData> {
  protected css = `
    section + section { margin-top: var(--colony-space-3); }
    .ch { display: flex; align-items: center; gap: var(--colony-space-2); margin-bottom: var(--colony-space-1); }
    .name { font-weight: var(--colony-weight-medium); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .on { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); margin-bottom: var(--colony-space-1); }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
    li { display: grid; grid-template-columns: 1fr auto; gap: 0 var(--colony-space-2); font-size: var(--colony-text-xs); padding: 2px 0; }
    .g { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
    .clock { font-variant-numeric: tabular-nums; color: var(--colony-color-text-muted); }
    .why { grid-column: 1 / -1; color: var(--colony-color-text-muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  `;

  protected view(d: RedZoneData) {
    const wrap = el('div', 'scroll');
    if (!d.channels.length) {
      wrap.append(el('div', 'muted', 'No RedZone channel. Add one in Riskwatch: Watch → RedZone.'));
      return wrap;
    }
    for (const c of d.channels) {
      const s = el('section');
      const head = el('div', 'ch');
      head.append(el('span', 'name', c.name));
      if (c.locked) head.append(badge('Locked'));
      if (c.playing) head.append(badge('Playing', 'up'));
      head.append(link(c.watchUrl, 'Watch', 'watch live'));
      s.append(head);
      if (c.onAir) s.append(el('div', 'on', `On screen: ${c.onAir}`));
      if (c.games.length) {
        const ul = el('ul');
        for (const g of c.games) {
          const li = el('li');
          const name = el('span', 'g', g.name);
          if (g.hot) name.prepend(badge('Moment', 'down'), document.createTextNode(' '));
          li.append(name, el('span', 'clock', g.clock));
          if (g.why) li.append(el('span', 'why', `${g.league} · ${g.why}`));
          ul.append(li);
        }
        s.append(ul);
      } else s.append(el('div', 'muted', 'No games in progress.'));
      wrap.append(s);
    }
    return wrap;
  }
}

export function register() {
  const defs: [string, CustomElementConstructor][] = [
    ['games', Games],
    ['scoreboard', Scoreboard],
    ['watching', Watching],
    ['player', Player],
    ['server', Server],
    ['redzone', RedZone],
  ];
  for (const [name, cls] of defs) customElements.define(`colony-riskwatch-${name}`, cls);
}
