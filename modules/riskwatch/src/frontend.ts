import type { Format, WidgetElementContext } from '@colony/sdk';
import type {
  Card,
  Game,
  GamesData,
  RedZoneData,
  ScoreboardData,
  ServerData,
  Side,
  WatchingData,
} from './riskwatch.ts';

/**
 * Riskwatch in the browser: widget elements built from design-system elements and
 * tokens. Text goes in through textContent. Watch links open Riskwatch's own player in a new
 * tab (Riskwatch refuses to be framed, and video never passes through Colony).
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

// ---- Games -----------------------------------------------------------------------------

class Games extends Widget<GamesData> {
  protected css = `
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
    li { display: flex; align-items: center; gap: var(--colony-space-2); padding: var(--colony-space-1) 0; min-width: 0;
      border-bottom: 1px solid color-mix(in srgb, var(--colony-color-border) 50%, transparent); }
    li:last-child { border-bottom: 0; }
    .when { flex: none; width: 5.2em; font-variant-numeric: tabular-nums; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
    .live-when { color: var(--colony-color-down); font-weight: var(--colony-weight-medium); }
    .main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .sub { display: flex; gap: var(--colony-space-2); align-items: center; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
    .score { font-variant-numeric: tabular-nums; color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--colony-color-down); flex: none; }
    :host([data-narrow]) .sub colony-badge { display: none; }
  `;

  private row(g: Game) {
    const f = this.format;
    const li = el('li');
    const when = g.live
      ? el('span', 'when live-when', 'LIVE')
      : el('span', 'when', g.timeTbd ? 'TBD' : f ? f.time(g.start) : g.start.slice(11, 16));
    const main = el('span', 'main');
    main.append(link(g.detailsUrl, g.title, 'title'));
    const sub = el('span', 'sub');
    sub.append(badge(g.league));
    if (g.score) sub.append(el('span', 'score', g.score));
    if (g.detail) sub.append(el('span', '', g.detail));
    if (g.waiting) sub.append(el('span', '', 'Waiting for signal'));
    if (!g.live && f) sub.append(el('span', '', f.relative(g.start)));
    main.append(sub);
    li.append(when, main);
    if (g.watchUrl) li.append(link(g.watchUrl, 'Watch', g.live ? 'watch live' : 'watch'));
    li.title = g.title;
    return li;
  }

  /** Days apart from today get their own heading when the list spans more than one day. */
  private dayOf(iso: string) {
    const f = this.format;
    return f ? f.date(iso) : iso.slice(0, 10);
  }

  protected view(d: GamesData) {
    this.toggleAttribute('data-narrow', this.cells.w <= 2);
    const wrap = el('div', 'scroll');
    if (!d.live.length && !d.upcoming.length) {
      wrap.append(el('div', 'muted', 'No games on now or coming up.'));
      return wrap;
    }
    if (d.live.length) {
      const h = el('h4');
      h.append(el('span', 'dot'), document.createTextNode(`Live now · ${d.live.length}`));
      const ul = el('ul');
      for (const g of d.live) ul.append(this.row(g));
      wrap.append(h, ul);
    }
    const today = this.dayOf(new Date().toISOString());
    let day = '';
    let ul: HTMLUListElement | null = null;
    for (const g of d.upcoming) {
      const gd = this.dayOf(g.start);
      if (!ul || gd !== day) {
        day = gd;
        wrap.append(el('h4', '', gd === today ? 'Coming up' : gd));
        ul = el('ul');
        wrap.append(ul);
      }
      ul.append(this.row(g));
    }
    if (d.more > 0) wrap.append(el('div', 'foot', `${d.more} more not shown`));
    return wrap;
  }
}

// ---- Scoreboard ------------------------------------------------------------------------

/** Team colors arrive as "#rrggbb"; anything else falls back to the accent color. */
const teamColor = (s: Side) =>
  s.color && /^#[0-9a-f]{6}$/i.test(s.color) ? s.color : 'var(--colony-color-accent)';

class Scoreboard extends Widget<ScoreboardData> {
  protected css = `
    .grid { display: grid; gap: var(--colony-space-3); grid-template-columns: repeat(auto-fill, minmax(min(100%, 210px), 1fr)); }
    .card { --away: var(--colony-color-accent); --home: var(--colony-color-accent);
      display: flex; flex-direction: column; gap: var(--colony-space-2); min-width: 0; box-sizing: border-box;
      padding: var(--colony-space-3); border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius);
      background:
        linear-gradient(115deg, color-mix(in srgb, var(--away) 26%, transparent), transparent 48%),
        linear-gradient(295deg, color-mix(in srgb, var(--home) 26%, transparent), transparent 48%),
        var(--colony-color-surface-raised); }
    .top, .foot2 { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0;
      font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
    .foot2 { margin-top: auto; justify-content: space-between; min-height: 24px; }
    .clock { margin-left: auto; white-space: nowrap; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; }
    .live { display: inline-flex; align-items: center; gap: var(--colony-space-1); color: var(--colony-color-down); font-weight: var(--colony-weight-bold); }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--colony-color-down); flex: none; }
    @media (prefers-reduced-motion: no-preference) {
      .dot { animation: pulse 2s var(--colony-ease) infinite; }
      @keyframes pulse { 50% { opacity: 0.35; } }
    }
    .team { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
    .mark { flex: none; width: 32px; height: 32px; display: grid; place-items: center; }
    .mark img { max-width: 100%; max-height: 100%; object-fit: contain; }
    .mono { width: 100%; height: 100%; box-sizing: border-box; display: grid; place-items: center; border-radius: 50%;
      border: 2px solid color-mix(in srgb, var(--team) 72%, var(--colony-color-text)); background: color-mix(in srgb, var(--team) 30%, var(--colony-color-surface));
      font-size: 10px; font-weight: var(--colony-weight-bold); }
    .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--colony-text-md); }
    .score { font-size: var(--colony-text-xl); line-height: 1; font-variant-numeric: tabular-nums; color: var(--colony-color-text-muted); }
    .leading { font-weight: var(--colony-weight-bold); color: var(--colony-color-text); }
    .solo { font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  `;

  private mark(s: Side) {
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

  private team(s: Side) {
    const row = el('div', 'team');
    const lead = s.leading ? ' leading' : '';
    row.append(this.mark(s), el('span', `name${lead}`, s.name));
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
    const card = el('article', 'card');
    const top = el('div', 'top');
    top.append(badge(c.league));
    if (c.live) {
      const live = el('span', 'live');
      live.append(el('span', 'dot'), document.createTextNode('LIVE'));
      top.append(live, el('span', 'clock', c.detail));
    } else top.append(el('span', 'clock', this.when(c)));
    card.append(top);
    if (c.away && c.home) {
      card.style.setProperty('--away', teamColor(c.away));
      card.style.setProperty('--home', teamColor(c.home));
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

class Watching extends Widget<WatchingData> {
  protected css = `
    .sum { display: flex; align-items: baseline; gap: var(--colony-space-2); margin-bottom: var(--colony-space-3); color: var(--colony-color-text-muted); }
    .sum b { font-size: var(--colony-text-2xl); line-height: 1; color: var(--colony-color-text); font-variant-numeric: tabular-nums; }
    .grid { display: grid; gap: var(--colony-space-3); grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); }
    .ch { min-width: 0; padding: var(--colony-space-3); border-radius: var(--colony-radius); border: 1px solid var(--colony-color-border);
      border-left: 3px solid var(--colony-color-accent); background: var(--colony-color-surface-raised); }
    .head { display: flex; align-items: center; gap: var(--colony-space-2); }
    .title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
    .sub { display: flex; flex-wrap: wrap; align-items: center; gap: var(--colony-space-2); margin: var(--colony-space-1) 0 var(--colony-space-2);
      font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
    ul { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--colony-space-2); }
    li { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
    .face { flex: none; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; text-transform: uppercase;
      font-size: var(--colony-text-xs); font-weight: var(--colony-weight-bold);
      background: color-mix(in srgb, var(--colony-color-accent) 22%, var(--colony-color-surface)); }
    .who { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.25; }
    .who > * { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .small { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
    .time { flex: none; font-variant-numeric: tabular-nums; }
  `;

  /** "1h 36m": whole minutes, so the seconds don't jump at every refresh. */
  private since(iso: string) {
    const min = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
    if (!(min >= 1)) return 'just now';
    return this.format ? this.format.duration(min * 60_000) : `${min}m`;
  }

  private viewer(v: WatchingData['channels'][number]['viewers'][number]) {
    const li = el('li');
    const face = el('span', 'face');
    face.setAttribute('aria-hidden', 'true');
    if (v.name) face.textContent = [...v.name][0] ?? '';
    else {
      const icon = document.createElement('colony-icon');
      icon.setAttribute('name', 'user');
      face.append(icon);
    }
    const who = el('span', 'who');
    const device = v.device || 'Unknown device';
    if (v.name) who.append(el('span', '', v.name), el('span', 'small', device));
    else who.append(el('span', '', device));
    li.append(face, who, el('span', 'small time', this.since(v.startedAt)));
    return li;
  }

  protected view(d: WatchingData) {
    const wrap = el('div', 'scroll');
    if (!d.admin) {
      wrap.append(el('div', 'muted', "Who is watching needs an admin's API key."));
      return wrap;
    }
    if (!d.channels.length) {
      wrap.append(el('div', 'muted', 'Nobody is watching right now.'));
      return wrap;
    }
    const sum = el('div', 'sum');
    const n = d.channels.length;
    sum.append(
      el('b', '', String(d.viewers)),
      el('span', '', `watching ${n} ${n === 1 ? 'channel' : 'channels'}`),
    );
    const grid = el('div', 'grid');
    for (const c of d.channels) {
      const box = el('article', 'ch');
      const head = el('div', 'head');
      const name = el('span', 'title', c.game?.title ?? c.name);
      name.title = c.name;
      head.append(name);
      if (c.watchUrl) {
        const watch = link(c.watchUrl, 'Watch', 'watch');
        watch.setAttribute('aria-label', `Watch ${c.name}`);
        head.append(watch);
      }
      box.append(head);
      const sub = el('div', 'sub');
      if (c.game) sub.append(badge(c.game.league));
      if (c.game?.detail) sub.append(el('span', '', c.game.detail));
      if (c.quality) sub.append(badge(c.quality, 'accent'));
      if (sub.childElementCount) box.append(sub);
      else head.style.marginBottom = 'var(--colony-space-2)';
      const ul = el('ul');
      for (const v of c.viewers) ul.append(this.viewer(v));
      box.append(ul);
      grid.append(box);
    }
    wrap.append(sum, grid);
    return wrap;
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
    ['server', Server],
    ['redzone', RedZone],
  ];
  for (const [name, cls] of defs) customElements.define(`colony-riskwatch-${name}`, cls);
}
