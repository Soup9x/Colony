import type { WidgetElementContext } from '@colony/sdk';
import type { DetailData, History, PlayersData, ServerData } from './backend.ts';
import type { Health, Player } from './palworld.ts';

/**
 * A Palworld server on a board: how it runs, and who is on it. Text goes in through textContent;
 * colors come from design-system tokens.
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
function make(tag: string, attrs: Record<string, string> = {}, text?: string) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}

const ART = 'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1623730/header.jpg';

const CSS = `
  :host { display: block; height: 100%; container-type: size; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  * { box-sizing: border-box; }
  p { margin: 0; }
  .pad { position: relative; height: 100%; padding: var(--colony-space-3); overflow-y: auto; display: flex; flex-direction: column; gap: var(--colony-space-3); }
  .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .muted { color: var(--colony-color-text-muted); }
  .empty { margin: auto; text-align: center; color: var(--colony-color-text-muted); max-width: 28em; }
  .up { --c: var(--colony-color-up); }
  .degraded { --c: var(--colony-color-degraded); }
  .down { --c: var(--colony-color-down); }
  .unknown { --c: var(--colony-color-unknown); }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--c); }
`;

const SERVER_CSS = `
  .pad { overflow: hidden; padding: var(--colony-space-1) var(--colony-space-2) var(--colony-space-2); }
  .panel { position: relative; flex: 1; min-height: 0; overflow: hidden auto; display: flex; flex-direction: column; gap: var(--colony-space-3);
    padding: var(--colony-space-3); border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); background: var(--colony-color-surface-raised); }
  .art { position: absolute; inset: 0 0 auto auto; width: 62%; height: 100%; object-fit: cover; pointer-events: none; }
  .shade { position: absolute; inset: 0; pointer-events: none;
    background: linear-gradient(90deg, var(--colony-color-surface-raised) 38%, color-mix(in srgb, var(--colony-color-surface-raised) 72%, transparent) 70%, color-mix(in srgb, var(--colony-color-surface-raised) 30%, transparent)); }
  .off .art { filter: grayscale(1); opacity: 0.4; }
  .in { position: relative; min-width: 0; }
  .name { font-family: var(--colony-font-display); font-size: var(--colony-text-lg); font-weight: var(--colony-weight-bold); line-height: 1.2; }
  .state { display: flex; align-items: center; gap: var(--colony-space-2); }
  .main { display: flex; align-items: baseline; gap: var(--colony-space-1) var(--colony-space-5); flex-wrap: wrap; }
  .main b { font-family: var(--colony-font-display); font-size: var(--colony-text-2xl); font-weight: var(--colony-weight-bold); line-height: 1; font-variant-numeric: tabular-nums; }
  .facts { display: flex; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-5); }
  .facts div { white-space: nowrap; }
  .facts b { font-variant-numeric: tabular-nums; }
  .buttons { display: flex; flex-wrap: wrap; align-items: center; gap: var(--colony-space-2); margin-top: auto; }
  .buttons colony-icon { display: none; }
  .said { flex: 1 1 8rem; font-size: var(--colony-text-xs); }
  .bad { color: var(--colony-color-down); }
  @container (max-width: 250px) { .art { width: 100%; } .version, .word { display: none; } .main { column-gap: var(--colony-space-4); } .main b { font-size: var(--colony-text-xl); } .panel > p { font-size: var(--colony-text-xs); }
    .shade { background: color-mix(in srgb, var(--colony-color-surface-raised) 78%, transparent); }
    .buttons colony-icon { display: block; } .buttons colony-button span { display: none; } }
  @container (max-height: 190px) { .panel { gap: var(--colony-space-1); padding: var(--colony-space-2) var(--colony-space-3); } .main b { font-size: var(--colony-text-xl); } .version { display: none; } }
  @container (max-height: 150px) { .facts { display: none; } }
`;

const PLAYERS_CSS = `
  .head b { font-family: var(--colony-font-display); font-size: var(--colony-text-xl); font-weight: var(--colony-weight-bold); line-height: 1.1; }
  ul { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 250px), 1fr)); gap: var(--colony-space-2); }
  li { display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0; padding: var(--colony-space-2) var(--colony-space-3); border-radius: var(--colony-radius);
    border: 1px solid color-mix(in srgb, var(--hue) 35%, var(--colony-color-border));
    background: linear-gradient(110deg, color-mix(in srgb, var(--hue) 18%, var(--colony-color-surface-raised)), var(--colony-color-surface-raised)); }
  .level { flex: none; min-width: 38px; height: 38px; padding: 0 4px; border-radius: var(--colony-radius-sm); display: grid; place-content: center; text-align: center; line-height: 1;
    background: color-mix(in srgb, var(--hue) 40%, var(--colony-color-surface-raised)); }
  .level small { font-size: 10px; }
  .level b { font-family: var(--colony-font-display); font-size: var(--colony-text-md); font-variant-numeric: tabular-nums; }
  .who { flex: 1; min-width: 0; line-height: 1.35; }
  .who b { display: block; }
  .who div { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
  .ping { flex: none; display: flex; align-items: center; gap: 5px; font-size: var(--colony-text-xs); font-variant-numeric: tabular-nums; }
  @container (max-width: 200px) { .ping { display: none; } }
`;

const DIALOG_CSS = `
  .box { display: flex; flex-direction: column; gap: var(--colony-space-4); font-size: var(--colony-text-sm); }
  .box p, .box h3 { margin: 0; }
  .box h3 { font-size: var(--colony-text-sm); font-weight: var(--colony-weight-bold); }
  .box section { display: flex; flex-direction: column; gap: var(--colony-space-1); }
  .box .muted { color: var(--colony-color-text-muted); }
  .box .bad { color: var(--colony-color-down); }
  .box dl { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr)); gap: var(--colony-space-1) var(--colony-space-5); margin: 0; }
  .box dl > div { display: flex; justify-content: space-between; gap: var(--colony-space-3); }
  .box dt { color: var(--colony-color-text-muted); }
  .box dd { margin: 0; text-align: end; }
  .box textarea { width: 100%; min-height: 76px; resize: vertical; padding: var(--colony-space-2) var(--colony-space-3); font: inherit; color: var(--colony-color-text);
    background: var(--colony-color-surface-raised); border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); }
  .box textarea:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 1px; }
  .box .row { display: flex; align-items: center; justify-content: flex-end; gap: var(--colony-space-2); }
  .box .row p { flex: 1; }
`;

type Tone = 'up' | 'degraded' | 'down';
/** The server aims for about 60 frames a second. */
function pace(fps: number): { tone: Tone; text: string } {
  if (fps >= 40) return { tone: 'up', text: 'running smoothly' };
  return fps >= 20 ? { tone: 'degraded', text: 'a bit slow' } : { tone: 'down', text: 'lagging' };
}
const pingTone = (ms: number): Tone => (ms < 100 ? 'up' : ms < 200 ? 'degraded' : 'down');

/** A color of its own for each name. */
function hue(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) % 360;
  return `hsl(${h} 55% 50%)`;
}

type Ctx = WidgetElementContext | null;

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D> extends HTMLElement {
  #data: D | null = null;
  #context: Ctx = null;
  #queued = false;
  readonly #root = this.attachShadow({ mode: 'open' });
  readonly #content = el('div');
  /** Outlives a refresh: the open dialog. */
  protected readonly layer = el('div');
  protected abstract readonly css: string;

  constructor() {
    super();
    this.#content.style.display = 'contents';
    this.#root.append(this.#content, this.layer);
  }
  get data(): D | null {
    return this.#data;
  }
  set data(v: D | null) {
    this.#data = v;
    this.queue();
  }
  get context(): Ctx {
    return this.#context;
  }
  set context(v: Ctx) {
    this.#context = v;
    this.queue();
  }
  connectedCallback() {
    this.queue();
  }
  protected focusOn(key: string) {
    this.#content.querySelector<HTMLElement>(`[data-key="${key}"]`)?.focus();
  }
  protected queue() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      const focused = (this.#root.activeElement as HTMLElement | null)?.dataset.key;
      const scroll = this.#content.querySelector('.pad')?.scrollTop ?? 0;
      const pad = el('div', 'pad');
      if (this.#data) this.view(this.#data, pad);
      this.#content.replaceChildren(el('style', '', CSS + this.css), pad);
      if (scroll) pad.scrollTop = scroll;
      if (focused) this.focusOn(focused);
    });
  }
  protected abstract view(d: D, pad: HTMLElement): void;

  /** A dialog that gives the focus back to the button it came from. */
  protected dialog(heading: string, width: string, from: string, body: HTMLElement) {
    const modal = make('colony-modal', { heading, width }) as HTMLElement & { close(): void };
    modal.append(el('style', '', DIALOG_CSS), body);
    modal.addEventListener('colony-close', () => {
      modal.remove();
      this.focusOn(from);
    });
    this.layer.append(modal);
    modal.setAttribute('open', '');
    return modal;
  }
}

class Server extends Base<ServerData> {
  protected readonly css = SERVER_CSS;
  #saving = false;
  #said: { text: string; ok: boolean } | null = null;

  protected view(d: ServerData, pad: HTMLElement) {
    const h = d.health;
    const panel = el('div', 'panel');
    pad.append(panel);
    const img = el('img', 'art');
    const shade = el('div', 'shade');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      img.remove();
      shade.remove();
    });
    img.src = ART;
    panel.append(img, shade);
    if (!h) {
      panel.classList.add('off');
      panel.append(
        el(
          'div',
          'in',
          el('div', 'name cut', 'Palworld'),
          el('div', 'state unknown', el('span', 'dot'), 'not answering'),
        ),
        el('p', 'in muted', d.why),
      );
      return;
    }
    const f = this.context?.format;
    const { tone, text } = pace(h.fps);
    const name = el('div', 'name cut', h.name);
    name.title = h.name;
    const main = (value: string, unit: string, word?: string) =>
      el(
        'div',
        '',
        el('b', '', value),
        el('span', 'muted', ` ${unit}`, word && el('span', 'word', ` ${word}`)),
      );
    const fact = (label: string, value: string | null) =>
      value !== null && el('div', '', el('span', 'muted', `${label} `), el('b', '', value));
    panel.append(
      el(
        'div',
        'in',
        name,
        el(
          'div',
          `state ${tone}`,
          el('span', 'dot'),
          el('span', '', text),
          h.version && el('span', 'muted version', h.version),
        ),
      ),
      el(
        'div',
        'in main',
        main(String(Math.round(h.fps)), 'FPS'),
        h.maxPlayers
          ? main(String(h.players), `of ${h.maxPlayers}`, 'playing')
          : main(String(h.players), 'playing'),
      ),
      el(
        'div',
        'in facts',
        fact('Day', h.day === null ? null : String(h.day)),
        fact('Bases', h.bases === null ? null : String(h.bases)),
        fact('Up for', h.uptimeSec !== null && f ? f.duration(h.uptimeSec * 1000) : null),
      ),
      this.#buttons(d, h),
    );
  }

  #buttons(d: ServerData, h: Health) {
    const ctx = this.context;
    const row = el('div', 'in buttons');
    const button = (key: string, label: string, icon: string, click: () => void, busy = false) => {
      const b = make('colony-button', { size: 'sm', label, ...(busy ? { loading: '' } : {}) });
      // Only the icon on a narrow card, so that all three fit.
      b.append(make('colony-icon', { name: icon, size: '16' }), el('span', '', label));
      b.title = label;
      b.dataset.key = key;
      b.addEventListener('click', click);
      row.append(b);
    };
    if (ctx?.load) button('details', 'Details', 'chart', () => this.#details(h));
    if (ctx?.runAction && !ctx.readOnly) {
      button('announce', 'Announce', 'chat', () => this.#announce(d));
      button('save', 'Save', 'check', () => void this.#save(d), this.#saving);
    }
    if (this.#said) {
      const p = el('p', `said${this.#said.ok ? '' : ' bad'}`, this.#said.text);
      p.setAttribute('role', 'status');
      row.append(p);
    }
    return row;
  }

  async #run(id: string, via: number, params: Record<string, string>) {
    try {
      const r = await this.context!.runAction!(`palworld.${id}`, `integration:${via}`, params);
      return { text: r.message ?? 'Done.', ok: true };
    } catch (e) {
      return { text: (e as Error).message, ok: false };
    }
  }

  #say(said: { text: string; ok: boolean }) {
    this.#said = said;
    this.queue();
    setTimeout(() => {
      if (this.#said !== said) return;
      this.#said = null;
      this.queue();
    }, 10_000);
  }

  async #save(d: ServerData) {
    if (this.#saving) return;
    this.#saving = true;
    this.#said = null;
    this.queue();
    const said = await this.#run('save', d.via, {});
    this.#saving = false;
    this.#say(said);
  }

  #announce(d: ServerData) {
    const input = el('textarea');
    input.maxLength = 200;
    input.placeholder = 'The server restarts in 10 minutes.';
    input.setAttribute('aria-label', 'Message');
    const note = el('p', 'muted', 'Everyone who is playing sees it.');
    note.setAttribute('role', 'status');
    const send = make('colony-button', { size: 'sm', variant: 'primary' }, 'Announce');
    const modal = this.dialog(
      'Announce in the game',
      '440px',
      'announce',
      el('div', 'box', input, el('div', 'row', note, send)),
    );
    let busy = false;
    const go = async () => {
      const message = input.value.trim();
      if (busy || !message) return input.focus();
      busy = true;
      send.setAttribute('loading', '');
      const said = await this.#run('announce', d.via, { message });
      busy = false;
      send.removeAttribute('loading');
      if (said.ok) {
        modal.close();
        return this.#say(said);
      }
      // What was typed stays, to try again.
      note.textContent = said.text;
      note.className = 'bad';
    };
    send.addEventListener('click', () => void go());
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      void go();
    });
    input.focus();
  }

  #details(h: Health) {
    const box = el('div', 'box', el('p', 'muted', 'Loading…'));
    this.dialog(h.name, '640px', 'details', box);
    this.context!.load!<DetailData>({ details: '1' }).then(
      (d) => {
        box.replaceChildren(...history(d.history, h));
        if (d.settings.length) {
          const rows = d.settings.map((s) =>
            el('div', '', el('dt', '', s.label), el('dd', '', s.value)),
          );
          box.append(el('section', '', el('h3', '', 'World settings'), el('dl', '', ...rows)));
        }
      },
      (e: Error) => box.replaceChildren(el('p', 'bad', `Couldn’t load the details: ${e.message}`)),
    );
  }
}

function history(d: History, h: Health): Node[] {
  if (d.x.length < 2) {
    return [
      el(
        'p',
        'muted',
        'The last 24 hours appear here once Colony has a few readings, in 10 minutes.',
      ),
    ];
  }
  const chart = (title: string, what: string, values: (number | null)[], max?: number) => {
    const c = make('colony-chart', {
      height: '130',
      role: 'img',
      'aria-label': `${title}. ${what}`,
    }) as HTMLElement & { data: unknown };
    c.data = {
      x: d.x,
      series: [{ label: title, values, fill: true }],
      ...(max ? { max } : { zero: true }),
    };
    return el('section', '', el('h3', '', title), el('p', 'muted', what), c);
  };
  const top = Math.max(60, ...d.fps.map((v) => v ?? 0));
  return [
    chart(
      'Frame rate, last 24 hours',
      'How often the server works out the world each second. About 60 is best; below 20 it lags.',
      d.fps,
      Math.ceil(top / 20) * 20,
    ),
    chart(
      'Players, last 24 hours',
      h.maxPlayers
        ? `How many were on. The top of the graph is a full server, ${h.maxPlayers}.`
        : 'How many were on.',
      d.players,
      h.maxPlayers ?? undefined,
    ),
  ];
}

class Players extends Base<PlayersData> {
  protected readonly css = PLAYERS_CSS;

  protected view(d: PlayersData, pad: HTMLElement) {
    if (!d.players) return pad.append(el('p', 'empty', d.why));
    if (!d.players.length) return pad.append(el('p', 'empty', 'Nobody is playing right now.'));
    pad.append(
      el('div', 'head', el('b', '', String(d.players.length)), el('span', 'muted', ' playing')),
      el('ul', '', ...d.players.map((p) => this.#row(p))),
    );
  }

  #row(p: Player) {
    const parts = [
      p.place && `at ${p.place.x}, ${p.place.y}`,
      p.buildings !== null && `${p.buildings} ${p.buildings === 1 ? 'building' : 'buildings'}`,
    ].filter(Boolean);
    const row = el(
      'li',
      '',
      p.level !== null && el('div', 'level', el('small', '', 'Lv.'), el('b', '', String(p.level))),
      el(
        'div',
        'who',
        el('b', 'cut', p.name),
        parts.length > 0 && el('div', 'cut', parts.join(' · ')),
      ),
      p.pingMs !== null &&
        el('span', `ping ${pingTone(p.pingMs)}`, el('span', 'dot'), `${p.pingMs} ms`),
    );
    row.style.setProperty('--hue', hue(p.name));
    row.title = [p.name, ...parts, p.pingMs !== null && `ping ${p.pingMs} ms`]
      .filter(Boolean)
      .join('\n');
    return row;
  }
}

export function register() {
  customElements.define('colony-palworld-server', Server);
  customElements.define('colony-palworld-players', Players);
}
