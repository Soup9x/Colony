import type { ElementContext, PageElementContext, WidgetElementContext } from '@colony/sdk';
import type { AccountData, MenuData, MenuView, NowData } from './backend.ts';
import { tintOf } from './tint.ts';
import type { DeviceRow, Row } from './views.ts';

/**
 * The Spotify widget (cover, progress, buttons, a small menu) and the page where the owner
 * connects the account. Both are built once and updated in place, so a refresh never takes a
 * focused button, an open tab or something being typed.
 *
 * Spotify's design rules apply to what's shown: covers whole and unaltered with 4 or 8 px
 * corners and nothing on top, its logo next to its data, and a link to it.
 */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const SVG = 'http://www.w3.org/2000/svg';
function glyph(d: string, size = 18, stroke = false) {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', String(size));
  s.setAttribute('height', String(size));
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', d);
  s.setAttribute('fill', stroke ? 'none' : 'currentColor');
  if (stroke) {
    s.setAttribute('stroke', 'currentColor');
    s.setAttribute('stroke-width', '2');
    s.setAttribute('stroke-linecap', 'round');
    s.setAttribute('stroke-linejoin', 'round');
  }
  s.append(p);
  return s;
}

const ICON = {
  play: 'M8 5.2v13.6a.8.8 0 001.2.7l10.9-6.8a.8.8 0 000-1.4L9.2 4.5a.8.8 0 00-1.2.7z',
  pause:
    'M7.5 4.5h2a1 1 0 011 1v13a1 1 0 01-1 1h-2a1 1 0 01-1-1v-13a1 1 0 011-1zM14.5 4.5h2a1 1 0 011 1v13a1 1 0 01-1 1h-2a1 1 0 01-1-1v-13a1 1 0 011-1z',
  next: 'M5 5.6v12.8a.8.8 0 001.2.7L16 13v5.5a1 1 0 002 0v-13a1 1 0 00-2 0V11L6.2 4.9a.8.8 0 00-1.2.7z',
  previous:
    'M19 5.6v12.8a.8.8 0 01-1.2.7L8 13v5.5a1 1 0 01-2 0v-13a1 1 0 012 0V11l9.8-6.1a.8.8 0 011.2.7z',
  shuffle:
    'M3 7h3.5c5 0 5.5 10 10.5 10H20M3 17h3.5c1.5 0 2.6-.9 3.5-2.2M14 9.2C14.8 7.9 15.7 7 17 7h3M17.5 4.5L20 7l-2.5 2.5M17.5 14.5L20 17l-2.5 2.5',
  menu: 'M4 7h16M4 12h16M4 17h10',
  back: 'M15 6l-6 6 6 6',
  note: 'M9 18V6l11-2v12M9 18a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0zM20 16a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0z',
  screen: 'M4 5h16v11H4zM9 20h6M12 16v4',
  phone: 'M8 3h8a1 1 0 011 1v16a1 1 0 01-1 1H8a1 1 0 01-1-1V4a1 1 0 011-1zM11 18h2',
  speaker:
    'M7 3h10a1 1 0 011 1v16a1 1 0 01-1 1H7a1 1 0 01-1-1V4a1 1 0 011-1zM15 14.5a3 3 0 11-6 0 3 3 0 016 0zM12 7h.01',
  /** Spotify's own mark, which its rules want next to its data. */
  spotify:
    'M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.419 1.56-.299.421-1.02.599-1.559.3z',
} as const;

const deviceIcon = (type: string) =>
  /phone|tablet/i.test(type)
    ? ICON.phone
    : /speaker|audio|avr|stb|cast/i.test(type)
      ? ICON.speaker
      : ICON.screen;

const TABS: { id: MenuView; label: string; admin?: boolean; empty: string }[] = [
  { id: 'queue', label: 'Up next', empty: 'Nothing is queued.' },
  { id: 'recent', label: 'Recent', empty: 'Nothing was played recently.' },
  { id: 'playlists', label: 'Playlists', admin: true, empty: 'You have no playlists yet.' },
  {
    id: 'devices',
    label: 'Devices',
    admin: true,
    empty: 'No device is around. Open Spotify on one and look again.',
  },
];

/** From this height on, the menu has its own place under the player. */
const TALL = 300;

const CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm);
    --soft: color-mix(in srgb, var(--colony-color-text) 80%, transparent); }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  button { all: unset; box-sizing: border-box; cursor: pointer; }
  button:focus-visible, a:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; }
  .box { container-type: size; height: 100%; position: relative; border-radius: inherit; overflow: hidden; }
  .tint { position: absolute; inset: 0; opacity: 0; transition: opacity var(--colony-motion-slow) var(--colony-ease);
    background: linear-gradient(115deg, color-mix(in srgb, var(--tint, transparent) 38%, transparent),
      color-mix(in srgb, var(--tint, transparent) 12%, transparent)); }
  .tint.on { opacity: 1; }
  .in { position: relative; height: 100%; display: flex; flex-direction: column; gap: var(--colony-space-3); padding: var(--colony-space-3); }
  .player { display: flex; gap: var(--colony-space-4); min-width: 0; min-height: 0; flex: 1; align-items: center; }
  .art { flex: none; height: min(100cqh - 2 * var(--colony-space-3), 38cqw); aspect-ratio: 1; display: grid; place-items: center;
    border-radius: 8px; background: color-mix(in srgb, var(--colony-color-text) 8%, transparent); color: var(--soft);
    box-shadow: var(--colony-shadow); }
  .art img { width: 100%; height: 100%; object-fit: contain; border-radius: 8px; display: block; }
  .info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .top { display: flex; align-items: center; gap: var(--colony-space-2); min-height: 24px; font-size: var(--colony-text-xs); color: var(--soft); }
  .where { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .mark { flex: none; display: inline-flex; color: var(--colony-color-text); border-radius: 50%; }
  .eq { flex: none; display: inline-flex; align-items: flex-end; gap: 2px; height: 12px; }
  .eq i { width: 3px; height: 100%; border-radius: 1px; background: var(--colony-color-accent); transform-origin: bottom;
    animation: eq 0.9s ease-in-out infinite alternate; }
  .eq i:nth-child(2) { animation-duration: 0.65s; } .eq i:nth-child(3) { animation-duration: 1.1s; }
  @keyframes eq { from { transform: scaleY(0.25); } to { transform: scaleY(1); } }
  @media (prefers-reduced-motion: reduce) { .eq i { animation: none; transform: scaleY(0.7); } }
  .title { font-family: var(--colony-font-display); font-size: var(--colony-text-lg); font-weight: var(--colony-weight-bold); line-height: 1.25;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .by { color: var(--soft); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .time { display: flex; align-items: center; gap: var(--colony-space-2); margin-top: var(--colony-space-1);
    font-size: var(--colony-text-xs); color: var(--soft); font-variant-numeric: tabular-nums; }
  .bar { flex: 1; height: 4px; border-radius: 2px; background: color-mix(in srgb, var(--colony-color-text) 18%, transparent); overflow: hidden; }
  .bar i { display: block; height: 100%; width: 0; border-radius: 2px; background: var(--colony-color-text); }
  .buttons { display: flex; align-items: center; gap: var(--colony-space-1); margin-top: var(--colony-space-1); }
  .ib { width: 32px; height: 32px; display: grid; place-items: center; border-radius: 50%; color: var(--colony-color-text); flex: none;
    transition: background var(--colony-motion-fast) var(--colony-ease); }
  .ib:hover { background: color-mix(in srgb, var(--colony-color-text) 12%, transparent); }
  .ib[aria-disabled='true'] { opacity: 0.35; cursor: default; }
  .ib[aria-pressed='true'] { color: var(--colony-color-accent-text); }
  .ib.main { width: 36px; height: 36px; background: var(--colony-color-accent); color: var(--colony-color-accent-contrast); }
  .ib.main:hover { background: color-mix(in srgb, var(--colony-color-accent) 88%, white); }
  .push { margin-inline-start: auto; }
  .menu { flex: 1; min-height: 0; display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .head { display: flex; align-items: center; gap: var(--colony-space-1); flex: none; }
  .tabs { display: flex; gap: var(--colony-space-1); flex: 1; min-width: 0; overflow-x: auto; scrollbar-width: none; }
  .tab { flex: none; padding: var(--colony-space-1) var(--colony-space-3); border-radius: var(--colony-radius-pill); font-size: var(--colony-text-xs);
    font-weight: var(--colony-weight-medium); color: var(--soft); white-space: nowrap; }
  .tab:hover { background: color-mix(in srgb, var(--colony-color-text) 8%, transparent); }
  .tab[aria-selected='true'] { background: color-mix(in srgb, var(--colony-color-text) 16%, transparent); color: var(--colony-color-text); }
  .rows { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; }
  .row { display: flex; align-items: center; gap: var(--colony-space-3); padding: var(--colony-space-1) var(--colony-space-2); min-width: 0; width: 100%;
    border-radius: var(--colony-radius); flex: none; min-height: 46px; }
  button.row:hover { background: color-mix(in srgb, var(--colony-color-text) 8%, transparent); }
  .pic { flex: none; width: 38px; height: 38px; display: grid; place-items: center; color: var(--soft); border-radius: 4px;
    background: color-mix(in srgb, var(--colony-color-text) 8%, transparent); }
  .pic img { width: 100%; height: 100%; object-fit: contain; border-radius: 4px; display: block; }
  .words { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .words span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .words .t { font-weight: var(--colony-weight-medium); }
  .words .s, .side { font-size: var(--colony-text-xs); color: var(--soft); }
  .side { flex: none; }
  .row.on .t, .row.on .pic { color: var(--colony-color-accent-text); }
  .volume { display: flex; align-items: center; gap: var(--colony-space-3); padding: var(--colony-space-2); flex: none; font-size: var(--colony-text-xs); color: var(--soft); }
  .volume input { flex: 1; min-width: 0; accent-color: var(--colony-color-accent); }
  .quiet { margin: auto; padding: var(--colony-space-3); text-align: center; color: var(--soft); }
  .note { margin: 0; flex: none; font-size: var(--colony-text-xs); color: var(--soft); }
  .note.bad { color: var(--colony-color-down); }
  .welcome { margin: auto; display: flex; flex-direction: column; align-items: center; gap: var(--colony-space-2); text-align: center; max-width: 34em; }
  .welcome p { margin: 0; color: var(--soft); }
  .welcome strong { font-family: var(--colony-font-display); font-size: var(--colony-text-lg); }
  .disc { width: 44px; height: 44px; display: grid; place-items: center; border-radius: 50%; color: var(--colony-color-accent-text);
    background: color-mix(in srgb, var(--colony-color-accent) 16%, transparent); }
  @container (max-height: 175px) { .disc { display: none; } }
  @container (max-width: 360px) { .tab { padding-inline: var(--colony-space-2); } }
  @container (max-width: 270px) { .shuffle { display: none; } .player { gap: var(--colony-space-3); } }
  @container (min-height: ${TALL}px) {
    .player { flex: none; }
    .art { height: min(148px, 38cqw); }
  }
`;

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor(s / 60) % 60);
  return `${h ? `${h}:${mm.padStart(2, '0')}` : mm}:${String(s % 60).padStart(2, '0')}`;
};

function iconButton(cls: string, label: string, d: string, onClick: () => void, stroke = false) {
  const b = el('button', `ib ${cls}`.trim());
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.append(glyph(d, 18, stroke));
  b.addEventListener('click', () => b.getAttribute('aria-disabled') !== 'true' && onClick());
  return b;
}

/** A cover, or a note while there is none (or it doesn't load). */
function cover(box: HTMLElement, url: string | null, size: number, fallback: string = ICON.note) {
  if (box.dataset.url === (url ?? '')) return;
  box.dataset.url = url ?? '';
  const none = () => box.replaceChildren(glyph(fallback, size, true));
  if (!url) return none();
  const img = el('img');
  img.alt = '';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error', none);
  img.src = url;
  box.replaceChildren(img);
}

class Now extends HTMLElement {
  #data: NowData | null = null;
  #context: WidgetElementContext | null = null;
  /** When `data` arrived, on this browser's clock. */
  #at = 0;
  #tick: ReturnType<typeof setInterval> | undefined;
  #tab: MenuView = 'queue';
  #open = false;
  #tall = false;
  #busy = false;
  /** What the menu was last loaded for, so a refresh of the board doesn't load it again. */
  #loaded = '';
  #loads = 0;
  #noteTimer: ReturnType<typeof setTimeout> | undefined;
  #tintUrl: string | null = null;
  readonly #sizes = new ResizeObserver(() => this.#measure());

  readonly #box = el('div', 'box');
  readonly #tint = el('div', 'tint');
  readonly #in = el('div', 'in');
  readonly #player = el('div', 'player');
  readonly #art = el('div', 'art');
  readonly #eq = el('span', 'eq');
  readonly #where = el('span', 'where');
  readonly #mark = this.#spotifyMark();
  readonly #title = el('div', 'title');
  readonly #by = el('div', 'by');
  readonly #time = el('div', 'time');
  readonly #gone = el('span');
  readonly #bar = el('div', 'bar');
  readonly #fill = el('i');
  readonly #total = el('span');
  readonly #buttons = el('div', 'buttons');
  readonly #shuffle = iconButton(
    'shuffle',
    'Shuffle',
    ICON.shuffle,
    () => void this.#run('shuffle', { on: !this.#data?.shuffle }),
    true,
  );
  readonly #previous = iconButton('', 'Previous', ICON.previous, () => void this.#run('previous'));
  readonly #main = iconButton('main', 'Play', ICON.play, () => void this.#playPause());
  readonly #next = iconButton('', 'Next', ICON.next, () => void this.#run('next'));
  readonly #more = iconButton('push', 'Menu', ICON.menu, () => this.#toggle(true), true);
  readonly #menu = el('div', 'menu');
  readonly #tabs = el('div', 'tabs');
  readonly #back = iconButton('', 'Back to the player', ICON.back, () => this.#toggle(false), true);
  readonly #menuMark = this.#spotifyMark();
  readonly #rows = el('div', 'rows');
  readonly #note = el('p', 'note');
  readonly #welcome = el('div', 'welcome');

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    const style = el('style');
    style.textContent = CSS;
    this.#eq.append(el('i'), el('i'), el('i'));
    const top = el('div', 'top');
    top.append(this.#eq, this.#where, this.#mark);
    this.#bar.append(this.#fill);
    this.#bar.setAttribute('role', 'progressbar');
    this.#bar.setAttribute('aria-label', 'Position');
    this.#bar.setAttribute('aria-valuemin', '0');
    this.#time.append(this.#gone, this.#bar, this.#total);
    this.#buttons.append(this.#shuffle, this.#previous, this.#main, this.#next, this.#more);
    const info = el('div', 'info');
    info.append(top, this.#title, this.#by, this.#time, this.#buttons);
    this.#player.append(this.#art, info);
    this.#tabs.setAttribute('role', 'tablist');
    this.#rows.tabIndex = -1;
    const head = el('div', 'head');
    head.append(this.#back, this.#tabs, this.#menuMark);
    this.#menu.append(head, this.#rows);
    this.#note.setAttribute('role', 'status');
    this.#in.append(this.#player, this.#menu, this.#note, this.#welcome);
    this.#box.append(this.#tint, this.#in);
    root.append(style, this.#box);
    this.#draw();
  }

  set data(v: NowData | null) {
    this.#data = v;
    this.#at = Date.now();
    this.#draw();
  }
  set context(v: WidgetElementContext | null) {
    this.#context = v;
    this.#draw();
  }

  connectedCallback() {
    // The background goes up to the card's edges.
    this.dataset.bleed = '';
    this.#sizes.observe(this);
    this.#tick ??= setInterval(() => this.#progress(), 1000);
  }
  disconnectedCallback() {
    this.#sizes.disconnect();
    clearInterval(this.#tick);
    this.#tick = undefined;
  }

  get #admin() {
    return !!this.#context?.runAction && !this.#context.readOnly;
  }

  #spotifyMark() {
    const a = el('a', 'mark');
    a.target = '_blank';
    a.rel = 'noreferrer';
    a.append(glyph(ICON.spotify, 22));
    return a;
  }

  // ---- doing things --------------------------------------------------------------------------

  async #run(action: string, params: Record<string, unknown> = {}) {
    if (this.#busy || !this.#admin) return;
    this.#busy = true;
    this.#main.setAttribute('aria-busy', 'true');
    try {
      await this.#context!.runAction!(`spotify.${action}`, null, params);
      this.#say('');
      // The devices, or a queue whose first track didn't change, may be different now.
      this.#loaded = '';
    } catch (err) {
      this.#say((err as Error).message, true);
    } finally {
      this.#busy = false;
      this.#main.removeAttribute('aria-busy');
    }
    this.#loadTab();
  }

  #playPause() {
    const d = this.#data;
    if (d?.playing) return this.#run('pause');
    return this.#run('play', !d?.item && d?.last ? { uris: [d.last.uri] } : {});
  }

  #say(text: string, bad = false) {
    clearTimeout(this.#noteTimer);
    this.#note.classList.toggle('bad', bad);
    this.#note.textContent = text || (this.#data?.note ?? '');
    this.#note.hidden = !this.#note.textContent;
    if (text) this.#noteTimer = setTimeout(() => this.#say(''), 8000);
  }

  #toggle(open: boolean) {
    this.#open = open;
    this.#draw();
    (open ? this.#back : this.#more).focus();
  }

  #measure() {
    const tall = this.clientHeight >= TALL;
    if (tall === this.#tall) return;
    this.#tall = tall;
    this.#draw();
  }

  // ---- the player ----------------------------------------------------------------------------

  #draw() {
    const d = this.#data;
    const ready = d?.state === 'ok';
    this.#welcome.hidden = !d || ready;
    if (d && !ready) this.#greet(d.state === 'expired');
    const menu = ready && !!this.#context?.load && (this.#tall || this.#open);
    this.#player.hidden = !ready || (menu && !this.#tall);
    this.#menu.hidden = !menu;
    if (!this.#note.classList.contains('bad')) this.#say('');
    if (!d || !ready) {
      this.#tint.classList.remove('on');
      return;
    }

    const shown = d.item ?? (d.last ? { ...d.last, by: d.last.sub, album: '' } : null);
    this.#title.textContent = shown?.title ?? (d.playing ? 'Advertisement' : 'Nothing is playing');
    this.#title.title = this.#title.textContent;
    this.#by.textContent =
      shown?.by || (shown ? '' : 'Play something on Spotify and it shows here.');
    this.#by.title = [shown?.by, shown?.album].filter(Boolean).join(' — ');
    this.#eq.hidden = !d.playing;
    const on = d.device?.name ?? '';
    this.#where.textContent = d.playing
      ? on
        ? `Playing on ${on}`
        : 'Playing'
      : d.item
        ? on
          ? `Paused on ${on}`
          : 'Paused'
        : d.last?.at && this.#context?.format
          ? `Last played ${this.#context.format.relative(d.last.at)}`
          : '';
    cover(this.#art, shown?.image ?? null, 40);
    this.#colour(shown?.image ?? null);
    for (const m of [this.#mark, this.#menuMark]) {
      m.href = shown?.link ?? 'https://open.spotify.com';
      m.title = 'Open in Spotify';
      m.setAttribute('aria-label', 'Open in Spotify');
    }

    this.#time.hidden = !d.item;
    this.#progress();
    const admin = this.#admin;
    for (const b of [this.#shuffle, this.#previous, this.#main, this.#next]) b.hidden = !admin;
    this.#more.hidden = this.#tall || !this.#context?.load;
    this.#buttons.hidden = !admin && this.#more.hidden;
    const label = d.playing ? 'Pause' : 'Play';
    if (this.#main.title !== label || !this.#main.dataset.drawn) {
      this.#main.dataset.drawn = '1';
      this.#main.title = label;
      this.#main.setAttribute('aria-label', label);
      this.#main.replaceChildren(glyph(d.playing ? ICON.pause : ICON.play, 20));
    }
    this.#shuffle.setAttribute('aria-pressed', String(d.shuffle));
    this.#shuffle.setAttribute('aria-disabled', String(!d.can.shuffle));
    this.#previous.setAttribute('aria-disabled', String(!d.can.previous));
    this.#next.setAttribute('aria-disabled', String(!d.can.next));
    if (menu) this.#showMenu();
  }

  /** The position, moved on by this browser's clock between two answers. */
  #progress() {
    const d = this.#data;
    if (!d?.item) return;
    const total = d.item.durationMs;
    const ms = Math.min(total, d.progressMs + (d.playing ? Date.now() - this.#at : 0));
    this.#gone.textContent = clock(ms);
    this.#total.textContent = clock(total);
    this.#fill.style.width = `${total ? (ms / total) * 100 : 0}%`;
    this.#bar.setAttribute('aria-valuemax', String(Math.round(total / 1000)));
    this.#bar.setAttribute('aria-valuenow', String(Math.round(ms / 1000)));
    this.#bar.setAttribute('aria-valuetext', `${clock(ms)} of ${clock(total)}`);
  }

  /** The widget takes on a color of the cover (Spotify's own advice for backgrounds). */
  #colour(url: string | null) {
    if (url === this.#tintUrl) return;
    this.#tintUrl = url;
    if (!url) return this.#tint.classList.remove('on');
    void tintOf(url).then((color) => {
      if (url !== this.#tintUrl) return;
      if (color) this.#tint.style.setProperty('--tint', color);
      this.#tint.classList.toggle('on', !!color);
    });
  }

  #greet(expired: boolean) {
    const key = `${expired}/${this.#admin}`;
    if (this.#welcome.dataset.key === key) return;
    this.#welcome.dataset.key = key;
    const disc = el('span', 'disc');
    disc.append(glyph(ICON.note, 22, true));
    this.#welcome.replaceChildren(
      disc,
      el('strong', '', expired ? 'Time to sign in again' : 'Connect your Spotify'),
      el(
        'p',
        '',
        !this.#admin
          ? 'An admin can do this on the Spotify account page.'
          : expired
            ? 'Spotify ends every sign-in after six months.'
            : 'See what you listen to right here, and play, pause and skip.',
      ),
    );
    if (!this.#admin) return;
    const b = document.createElement('colony-button');
    b.setAttribute('variant', 'primary');
    b.setAttribute('size', 'sm');
    b.textContent = expired ? 'Sign in' : 'Connect';
    b.addEventListener('click', () => this.#context?.navigate('/admin/m/spotify/connect'));
    this.#welcome.append(b);
  }

  // ---- the menu ------------------------------------------------------------------------------

  #showMenu() {
    const tabs = TABS.filter((t) => !t.admin || this.#admin);
    if (!tabs.some((t) => t.id === this.#tab)) this.#tab = 'queue';
    const key = String(tabs.length);
    this.#back.hidden = this.#menuMark.hidden = this.#tall;
    if (this.#tabs.dataset.key !== key) {
      this.#tabs.dataset.key = key;
      this.#tabs.replaceChildren(
        ...tabs.map((t) => {
          const b = el('button', 'tab', t.label);
          b.type = 'button';
          b.dataset.id = t.id;
          b.setAttribute('role', 'tab');
          b.addEventListener('click', () => {
            this.#tab = t.id;
            this.#loaded = '';
            this.#showMenu();
          });
          return b;
        }),
      );
    }
    for (const b of this.#tabs.querySelectorAll<HTMLElement>('.tab'))
      b.setAttribute('aria-selected', String(b.dataset.id === this.#tab));
    this.#loadTab();
  }

  /** Load the open tab, unless it's there already: the queue is loaded again for each track. */
  #loadTab() {
    if (this.#menu.hidden || !this.#context?.load) return;
    const d = this.#data;
    const key = this.#tab === 'queue' ? `queue/${d?.item?.uri ?? d?.item?.title ?? ''}` : this.#tab;
    if (key === this.#loaded) return;
    const other = this.#loaded.split('/')[0] !== this.#tab;
    this.#loaded = key;
    const mine = ++this.#loads;
    const tab = TABS.find((t) => t.id === this.#tab)!;
    if (other && this.#rows.dataset.tab !== tab.id) this.#quiet('Loading…');
    this.#context.load<MenuData>({ view: tab.id }).then(
      (m) => {
        if (mine !== this.#loads) return;
        this.#rows.dataset.tab = tab.id;
        const scroll = this.#rows.scrollTop;
        const rows = m.devices
          ? this.#devices(m.devices)
          : (m.rows ?? []).map((r, i) => this.#row(r, i, m.rows!));
        if (!rows.length) return this.#quiet(tab.empty);
        this.#rows.replaceChildren(...rows);
        if (!other) this.#rows.scrollTop = scroll;
      },
      (err: Error) => {
        if (mine !== this.#loads) return;
        delete this.#rows.dataset.tab;
        this.#quiet(err.message);
      },
    );
  }

  #quiet(text: string) {
    this.#rows.replaceChildren(el('p', 'quiet', text));
  }

  #line(title: string, sub: string, onClick: (() => void) | null) {
    const r = el(onClick ? 'button' : 'div', 'row');
    if (onClick) {
      (r as HTMLButtonElement).type = 'button';
      r.addEventListener('click', onClick);
    }
    const pic = el('span', 'pic');
    const words = el('span', 'words');
    words.append(el('span', 't', title));
    if (sub) words.append(el('span', 's', sub));
    r.append(pic, words);
    r.title = [title, sub].filter(Boolean).join(' — ');
    return { r, pic };
  }

  #row(row: Row, i: number, all: Row[]) {
    const track = /^spotify:(track|episode):/;
    // From a list of tracks, the ones after it follow; a playlist brings its own.
    const uris = track.test(row.uri)
      ? all.slice(i).flatMap((x) => (track.test(x.uri) ? [x.uri] : []))
      : [row.uri];
    const click = this.#admin && row.uri ? () => void this.#run('play', { uris }) : null;
    const { r, pic } = this.#line(row.title, row.sub, click);
    cover(pic, row.image, 18);
    if (row.at && this.#context?.format)
      r.append(el('span', 'side', this.#context.format.relative(row.at)));
    return r;
  }

  #devices(list: DeviceRow[]): HTMLElement[] {
    const out: HTMLElement[] = list.map((d) => {
      const { r, pic } = this.#line(
        d.name,
        d.active ? 'In use' : d.type,
        d.active ? null : () => void this.#run('device', { id: d.id }),
      );
      r.classList.toggle('on', d.active);
      pic.append(glyph(deviceIcon(d.type), 18, true));
      return r;
    });
    const active = list.find((d) => d.active);
    if (active && active.volume !== null) {
      const l = el('label', 'volume', 'Volume');
      const range = el('input');
      range.type = 'range';
      range.min = '0';
      range.max = '100';
      range.value = String(active.volume);
      range.addEventListener(
        'change',
        () => void this.#run('volume', { percent: Number(range.value) }),
      );
      l.append(range);
      out.unshift(l);
    }
    return out;
  }
}

// ---- the account page --------------------------------------------------------------------------

const PAGE_CSS = `
  :host { display: block; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  .page { display: flex; flex-direction: column; gap: var(--colony-space-4); padding: var(--colony-space-4); max-width: 760px; }
  h2 { margin: 0; font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); }
  h3 { margin: 0; font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  p { margin: 0; color: var(--colony-color-text-muted); }
  p b { color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }
  a { color: var(--colony-color-accent-text); }
  .card { border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); background: var(--colony-color-surface);
    padding: var(--colony-space-4); display: flex; flex-direction: column; align-items: flex-start; gap: var(--colony-space-3); }
  .step { display: flex; align-items: center; gap: var(--colony-space-3); }
  .step > span { flex: none; width: 26px; height: 26px; display: grid; place-items: center; border-radius: 50%; font-weight: var(--colony-weight-medium);
    color: var(--colony-color-accent-text); background: color-mix(in srgb, var(--colony-color-accent) 16%, transparent); }
  .line { display: flex; align-items: center; flex-wrap: wrap; gap: var(--colony-space-2); width: 100%; }
  code { font-family: var(--colony-font-mono); background: var(--colony-color-surface-raised); padding: var(--colony-space-2) var(--colony-space-3);
    border-radius: var(--colony-radius); overflow-wrap: anywhere; user-select: all; }
  input { flex: 1 1 260px; min-width: 0; font: inherit; color: var(--colony-color-text); background: var(--colony-color-bg);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); padding: var(--colony-space-2) var(--colony-space-3); }
  input:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 1px; }
  .message { color: var(--colony-color-text); }
  .message.bad { color: var(--colony-color-down); }
`;

/** Where Spotify sends the browser when it can't come back to Colony by itself. */
const LOOPBACK = 'http://127.0.0.1:8765/colony';
const PATH = '/m/spotify/connect';

/** Spotify only returns to https addresses, and to this computer itself. */
function comesBack() {
  const { protocol, hostname, port } = window.location;
  return protocol === 'https:' ? hostname !== 'localhost' : hostname === '127.0.0.1' && port !== '';
}

function button(text: string, variant: string, onClick: () => void) {
  const b = document.createElement('colony-button');
  b.setAttribute('variant', variant);
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

function step(n: number, title: string, ...body: Node[]) {
  const card = el('section', 'card');
  const head = el('div', 'step');
  head.append(el('span', '', String(n)), el('h3', '', title));
  card.append(head, ...body);
  return card;
}

function text(...parts: (string | [string])[]) {
  const p = el('p');
  p.append(...parts.map((x) => (typeof x === 'string' ? x : el('b', '', x[0]))));
  return p;
}

class Connect extends HTMLElement {
  #data: AccountData | null = null;
  #context: PageElementContext | null = null;
  #returned = false;
  #busy = false;
  readonly #direct = comesBack();
  readonly #redirect = this.#direct ? window.location.origin + PATH : LOOPBACK;

  readonly #state = el('section', 'card');
  readonly #message = el('p', 'message');
  readonly #client = el('input');
  readonly #sign = button('Sign in with Spotify', 'primary', () => void this.#start());
  readonly #link = el('a', '', "If no new tab opened, open Spotify's page here.");
  readonly #paste = el('input');
  readonly #finish = button('Finish', 'primary', () => this.#pasted());
  #steps: HTMLElement[] = [];

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    const style = el('style');
    style.textContent = PAGE_CSS;
    const page = el('div', 'page');
    this.#message.setAttribute('role', 'status');
    this.#message.hidden = true;

    const dash = el('a', '', "Spotify's developer dashboard");
    dash.href = 'https://developer.spotify.com/dashboard';
    dash.target = '_blank';
    dash.rel = 'noreferrer';
    const open = el('p');
    open.append('Open ', dash, ' with your own Spotify account (it needs Premium) and choose ');
    open.append(el('b', '', 'Create app'), '. Any name will do, such as "Colony". Tick ');
    open.append(el('b', '', 'Web API'), ', and enter exactly this as the ');
    open.append(el('b', '', 'Redirect URI'), ':');
    const address = el('div', 'line');
    const copy = button('Copy', 'secondary', () => {
      // The clipboard only exists on https; the address is selected by a click otherwise.
      void navigator.clipboard?.writeText(this.#redirect).then(() => {
        copy.textContent = 'Copied';
        setTimeout(() => (copy.textContent = 'Copy'), 2000);
      });
    });
    copy.hidden = !navigator.clipboard;
    address.append(el('code', '', this.#redirect), copy);

    this.#client.setAttribute('aria-label', 'Client ID');
    this.#client.placeholder = 'Client ID';
    this.#client.maxLength = 100;
    this.#client.autocomplete = 'off';
    this.#client.spellcheck = false;
    const id = el('div', 'line');
    id.append(this.#client, this.#sign);
    this.#link.target = '_blank';
    this.#link.rel = 'noreferrer';
    this.#link.hidden = true;

    this.#paste.setAttribute('aria-label', 'Address after signing in');
    this.#paste.placeholder = `${LOOPBACK}?code=…`;
    this.#paste.maxLength = 3000;
    this.#paste.autocomplete = 'off';
    this.#paste.spellcheck = false;
    const paste = el('div', 'line');
    paste.append(this.#paste, this.#finish);

    this.#steps = [
      step(1, 'Make an app at Spotify', open, address),
      step(
        2,
        'Sign in',
        text(
          "Copy the app's ",
          ['Client ID'],
          ' (not the secret, Colony never needs that) and approve Colony on the page that opens.',
        ),
        id,
        this.#link,
      ),
      ...(this.#direct
        ? []
        : [
            step(
              3,
              'Bring back the address',
              text(
                'Your browser then shows a page that ',
                ["can't be reached"],
                '. That is expected: Spotify only returns to https addresses, and you opened Colony without. Copy the whole address of that page and paste it here.',
              ),
              paste,
            ),
          ]),
    ];
    page.append(
      el('h2', '', 'Spotify account'),
      text(
        'Colony shows what this account plays, and controls it. Everyone who can see a board with the widget sees what is playing, also on public boards.',
      ),
      this.#message,
      this.#state,
      ...this.#steps,
    );
    root.append(style, page);
    this.#state.hidden = true;
  }

  set data(v: AccountData | null) {
    this.#data = v;
    if (v?.clientId && !this.#client.value) this.#client.value = v.clientId;
    this.#draw();
  }
  set context(v: PageElementContext | null) {
    this.#context = v;
    this.#draw();
    this.#back();
  }

  #say(message: string, bad = false) {
    this.#message.textContent = message;
    this.#message.classList.toggle('bad', bad);
    this.#message.hidden = !message;
  }

  async #run(action: string, params: Record<string, unknown>) {
    if (this.#busy || !this.#context?.runAction) return null;
    this.#busy = true;
    this.#sign.toggleAttribute('loading', true);
    this.#finish.toggleAttribute('loading', true);
    try {
      return await this.#context.runAction(`spotify.${action}`, null, params);
    } catch (err) {
      this.#say((err as Error).message, true);
      return null;
    } finally {
      this.#busy = false;
      this.#sign.removeAttribute('loading');
      this.#finish.removeAttribute('loading');
    }
  }

  async #start() {
    this.#say('');
    // Opened now, while the click still allows it; it goes to Spotify once Colony answered.
    const tab = this.#direct ? null : window.open('', '_blank');
    if (tab) tab.opener = null;
    const r = await this.#run('connect', {
      clientId: this.#client.value.trim() || '-',
      redirectUri: this.#redirect,
    });
    const url = (r?.data as { url?: string } | undefined)?.url;
    if (!url) return tab?.close();
    if (this.#direct) return window.location.assign(url);
    if (tab) tab.location.href = url;
    this.#link.href = url;
    this.#link.hidden = false;
    this.#paste.focus();
  }

  /** Back from Spotify on this very page: finish, and take the code out of the address. */
  #back() {
    if (this.#returned || !this.#direct || !this.#context?.runAction) return;
    this.#returned = true;
    const q = new URLSearchParams(window.location.search);
    if (!q.has('state') || !(q.has('code') || q.has('error'))) return;
    window.history.replaceState(window.history.state, '', window.location.pathname);
    void this.#complete(q);
  }

  #pasted() {
    const raw = this.#paste.value.trim();
    const q = new URLSearchParams(raw.slice(raw.indexOf('?') + 1).split('#')[0]);
    if (!raw.includes('?') || !(q.has('code') || q.has('error')))
      return this.#say(
        `That isn't the whole address. It starts with ${LOOPBACK}?code= and is quite long.`,
        true,
      );
    void this.#complete(q);
  }

  async #complete(q: URLSearchParams) {
    if (q.has('error'))
      return this.#say(
        q.get('error') === 'access_denied'
          ? "You didn't approve Colony on Spotify's page. Sign in again to try once more."
          : `Spotify said: ${q.get('error')}`,
        true,
      );
    this.#say('Finishing…');
    const r = await this.#run('finish', { code: q.get('code'), state: q.get('state') ?? '-' });
    if (!r) return;
    this.#paste.value = '';
    this.#link.hidden = true;
    this.#say(`${r.message ?? 'Connected.'} Add "Now playing on Spotify" to a board.`);
    this.#context?.refresh?.();
  }

  async #disconnect() {
    const r = await this.#run('disconnect', {});
    if (r?.status !== 'ok') return;
    this.#say('Disconnected.');
    this.#context?.refresh?.();
  }

  #draw() {
    const d = this.#data;
    const format = (this.#context as ElementContext | null)?.format;
    const admin = !!this.#context?.runAction;
    for (const s of this.#steps) s.hidden = !admin;
    this.#state.hidden = !d?.name;
    const key = JSON.stringify([d, !!format, admin]);
    if (!d?.name || this.#state.dataset.key === key) return;
    this.#state.dataset.key = key;
    const until = d.until && format ? format.date(d.until) : '';
    this.#state.replaceChildren(
      el('h3', '', d.expired ? 'Sign in again' : `Connected as ${d.name}`),
      text(
        d.expired
          ? 'Spotify no longer accepts this sign-in. Your app is still there: do step 2 again.'
          : `Spotify ends every sign-in after six months, this one around ${until}. Colony reminds you a week before; then do step 2 again.`,
      ),
      ...(admin ? [button('Disconnect', 'secondary', () => void this.#disconnect())] : []),
    );
  }
}

export function register() {
  customElements.define('colony-spotify-now', Now);
  customElements.define('colony-spotify-connect', Connect);
}
