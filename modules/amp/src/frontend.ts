import type { WidgetElementContext } from '@colony/sdk';
import type { ServerData, ServerDetail, ServersData, ServerView } from './backend.ts';
import type { Power } from './amp.ts';

/**
 * Game servers on a board, as cards with the game's artwork. A click opens the details, with the
 * buttons to start, stop and restart. Text goes in through textContent; colors come from
 * design-system tokens.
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

const CSS = `
  :host { display: block; height: 100%; container-type: size; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  * { box-sizing: border-box; }
  p { margin: 0; }
  .pad { height: 100%; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3); overflow-y: auto;
    display: flex; flex-direction: column; gap: var(--colony-space-3); }
  .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .muted { color: var(--colony-color-text-muted); }
  .warning { color: var(--colony-color-degraded); font-size: var(--colony-text-xs); overflow-wrap: anywhere; }
  .empty { margin: auto; text-align: center; color: var(--colony-color-text-muted); max-width: 30em; }

  .head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 var(--colony-space-2); flex: none; }
  .head b { font-family: var(--colony-font-display); font-size: var(--colony-text-xl); font-weight: var(--colony-weight-bold); line-height: 1.1; font-variant-numeric: tabular-nums; }

  .running, .sleeping { --c: var(--colony-color-up); }
  .stopped, .unknown { --c: var(--colony-color-unknown); }
  .busy, .waiting { --c: var(--colony-color-degraded); }
  .failed { --c: var(--colony-color-down); }

  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 230px), 1fr)); gap: var(--colony-space-2); flex: none; }
  .card { all: unset; box-sizing: border-box; cursor: pointer; position: relative; overflow: hidden; min-width: 0; min-height: 104px;
    padding: var(--colony-space-3); border-radius: var(--colony-radius); display: flex; flex-direction: column; justify-content: space-between; gap: var(--colony-space-2);
    border: 1px solid color-mix(in srgb, var(--hue) 40%, var(--colony-color-border));
    background: linear-gradient(110deg, color-mix(in srgb, var(--hue) 22%, var(--colony-color-surface-raised)), var(--colony-color-surface-raised));
    transition: border-color var(--colony-motion-fast) var(--colony-ease); }
  .card.big { height: 100%; min-height: 0; }
  .card:not([disabled]):hover { border-color: var(--colony-color-accent); }
  .card:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; }
  .card[disabled] { cursor: default; }
  .art { position: absolute; inset: 0 0 0 auto; width: 74%; height: 100%; object-fit: cover; }
  .shade { position: absolute; inset: 0; background: linear-gradient(90deg, var(--colony-color-surface-raised) 30%, color-mix(in srgb, var(--colony-color-surface-raised) 74%, transparent) 62%, color-mix(in srgb, var(--colony-color-surface-raised) 12%, transparent)); }
  .stopped .art { filter: grayscale(1); opacity: 0.45; }
  .in { position: relative; min-width: 0; }
  .top { display: flex; align-items: flex-start; gap: var(--colony-space-2); }
  .top > div { flex: 1; min-width: 0; line-height: 1.3; }
  .name { font-family: var(--colony-font-display); font-size: var(--colony-text-md); font-weight: var(--colony-weight-bold); }
  .big .name { font-size: var(--colony-text-lg); }
  .game { font-size: var(--colony-text-xs); color: color-mix(in srgb, var(--colony-color-text) 80%, transparent); }
  .count { flex: none; padding: 1px var(--colony-space-2); border-radius: var(--colony-radius-sm); background: var(--colony-color-surface-raised);
    font-variant-numeric: tabular-nums; color: var(--colony-color-text-muted); }
  .count b { font-family: var(--colony-font-display); font-size: var(--colony-text-md); color: var(--colony-color-text); }
  .foot { display: flex; align-items: center; gap: var(--colony-space-2); font-size: var(--colony-text-xs); }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--c); }
  .state::first-letter { text-transform: uppercase; }
  .state { display: inline-block; }
  .faces { display: flex; flex: none; }
  .face { width: 24px; height: 24px; border-radius: var(--colony-radius-sm); display: grid; place-items: center; font-weight: var(--colony-weight-bold);
    background: color-mix(in srgb, var(--hue) 45%, var(--colony-color-surface-raised)); box-shadow: 0 0 0 2px var(--colony-color-surface-raised); }
  .face + .face { margin-inline-start: -6px; }
  @container (max-height: 170px) { .card { min-height: 78px; padding: var(--colony-space-2) var(--colony-space-3); } }
`;

/** A color of its own for each name, for what has no picture. */
function hue(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) % 360;
  return `hsl(${h} 55% 50%)`;
}

const plural = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const isOn = (s: ServerView) => s.state !== 'stopped' && s.state !== 'failed';
const keyOf = (s: ServerView) => `${s.via}/${s.id}`;

function face(name: string) {
  const f = el('span', 'face', [...name][0]?.toUpperCase() ?? '?');
  f.style.setProperty('--hue', hue(name));
  return f;
}
const FACES = 4;

/** The bottom line: who is playing, or how the server is doing. */
function foot(s: ServerView) {
  const f = el('div', 'foot in');
  if (s.names) {
    f.append(
      el('span', 'faces', ...s.names.slice(0, FACES).map(face)),
      el('span', 'cut', s.names.join(', ')),
    );
  } else {
    const text =
      s.state === 'running' && s.players !== null
        ? s.players
          ? `${s.players} playing`
          : 'nobody is playing'
        : s.label;
    f.append(el('span', 'dot'), el('span', 'cut state', text));
  }
  return f;
}

type Ctx = WidgetElementContext | null;

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D extends { warnings: string[] }> extends HTMLElement implements DetailOwner {
  #data: D | null = null;
  #context: Ctx = null;
  #queued = false;
  #detail: Detail | null = null;
  readonly #root = this.attachShadow({ mode: 'open' });
  readonly #content = el('div');
  /** Outlives a refresh: the open dialog. */
  readonly #layer = el('div');

  constructor() {
    super();
    this.#content.style.display = 'contents';
    this.#root.append(this.#content, this.#layer);
  }
  get data(): D | null {
    return this.#data;
  }
  set data(v: D | null) {
    this.#data = v;
    this.#queue();
    void this.#detail?.refresh();
  }
  get context(): Ctx {
    return this.#context;
  }
  set context(v: Ctx) {
    this.#context = v;
    this.#queue();
  }
  connectedCallback() {
    this.#queue();
  }
  closed(key: string) {
    this.#detail = null;
    this.#focus(key);
  }
  #focus(key: string) {
    [...this.#content.querySelectorAll<HTMLElement>('[data-key]')]
      .find((e) => e.dataset.key === key)
      ?.focus();
  }
  #queue() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      const focused = (this.#root.activeElement as HTMLElement | null)?.dataset.key;
      const scroll = this.#content.querySelector('.pad')?.scrollTop ?? 0;
      const pad = el('div', 'pad');
      if (this.#data) {
        for (const w of this.#data.warnings) {
          const p = el('p', 'warning', w);
          p.setAttribute('role', 'status');
          pad.append(p);
        }
        pad.append(...this.view(this.#data));
      }
      this.#content.replaceChildren(el('style', '', CSS), pad);
      if (scroll) pad.scrollTop = scroll;
      if (focused) this.#focus(focused);
    });
  }
  protected abstract view(d: D): Node[];

  /** A button that opens the details; signed-out visitors of a public board have none. */
  protected card(s: ServerView, big = false) {
    const b = el('button', `card ${s.state}${big ? ' big' : ''}`);
    b.type = 'button';
    b.dataset.key = keyOf(s);
    b.style.setProperty('--hue', hue(s.game));
    if (s.art) {
      const img = el('img', 'art');
      const shade = el('div', 'shade');
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => {
        img.remove();
        shade.remove();
      });
      img.src = s.art;
      b.append(img, shade);
    }
    const name = el('div', 'name cut', s.name);
    name.title = s.name;
    const count = el('span', 'count', el('b', '', String(s.players ?? 0)));
    if (s.maxPlayers) count.append(` / ${s.maxPlayers}`);
    count.title = s.maxPlayers
      ? `${s.players ?? 0} of ${plural(s.maxPlayers, 'place')} taken`
      : `${s.players ?? 0} playing`;
    b.append(
      el(
        'div',
        'top in',
        el('div', '', name, s.game !== s.name && el('div', 'game cut', s.game)),
        s.players !== null && count,
      ),
      foot(s),
    );
    if (s.names) b.title = s.names.join(', ');
    if (this.context?.load) {
      b.setAttribute('aria-haspopup', 'dialog');
      b.addEventListener('click', () => {
        this.#detail ??= new Detail(this.#layer, this, s);
      });
    } else b.disabled = true;
    return b;
  }
}

class Servers extends Base<ServersData> {
  protected view(d: ServersData) {
    if (!d.servers.length) {
      return [
        el(
          'p',
          'empty',
          d.hidden
            ? 'No game server is on.'
            : 'AMP shows Colony no servers. Give its role in AMP the right to manage them.',
        ),
      ];
    }
    const playing = d.servers.reduce((n, s) => n + (s.players ?? 0), 0);
    const total = d.servers.length + d.hidden;
    return [
      el(
        'div',
        'head',
        el('b', '', String(playing)),
        el(
          'span',
          'muted',
          `playing · ${d.servers.filter(isOn).length} of ${plural(total, 'server')} on`,
        ),
      ),
      el('div', 'cards', ...d.servers.map((s) => this.card(s))),
    ];
  }
}

class One extends Base<ServerData> {
  protected view(d: ServerData) {
    if (d.server) return [this.card(d.server, true)];
    return [
      el(
        'p',
        'empty',
        d.wanted
          ? `There is no server ${d.wanted} in AMP any more.`
          : 'Choose a server in this widget’s settings.',
      ),
    ];
  }
}

// ── Details ────────────────────────────────────────────────────────────────────────────────

const DETAIL_CSS = `
  .detail { display: flex; flex-direction: column; gap: var(--colony-space-4); font-size: var(--colony-text-sm); }
  .detail .top { display: flex; align-items: center; flex-wrap: wrap; gap: var(--colony-space-2) var(--colony-space-3); }
  .detail .grow { flex: 1; }
  .detail .muted { color: var(--colony-color-text-muted); }
  .detail .ask { display: flex; align-items: center; flex-wrap: wrap; gap: var(--colony-space-3); padding: var(--colony-space-3);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); background: var(--colony-color-surface-raised); }
  .detail .ask p { flex: 1 1 16rem; }
  .detail p { margin: 0; }
  .detail .bad { color: var(--colony-color-down); }
  .detail dl { display: grid; gap: var(--colony-space-2); margin: 0; }
  .detail dl > div { display: grid; grid-template-columns: 8rem minmax(0, 1fr); gap: var(--colony-space-3); }
  .detail dt { color: var(--colony-color-text-muted); }
  .detail dd { margin: 0; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
  .detail a { color: var(--colony-color-accent-text, var(--colony-color-accent)); }
  .detail [hidden] { display: none; }
`;

const LABEL: Record<Power, string> = { start: 'Start', stop: 'Stop', restart: 'Restart' };
const TONE = {
  running: 'up',
  sleeping: 'up',
  busy: 'degraded',
  waiting: 'degraded',
  failed: 'down',
  stopped: 'unknown',
  unknown: 'unknown',
} as const;

function question(what: Power, s: ServerView) {
  if (what === 'start') return `Start ${s.name}?`;
  const who = s.players
    ? ` ${s.players === 1 ? '1 person is' : `${s.players} people are`} playing and will be disconnected.`
    : '';
  return `${LABEL[what]} ${s.name}?${who}`;
}

/** "Stop" stays while a server is busy, so that one stuck in starting can be stopped. */
function offered(s: ServerView): Power[] {
  if (s.label === 'suspended') return [];
  if (s.state === 'stopped' || s.state === 'failed') return ['start'];
  if (s.state === 'sleeping') return ['start', 'stop'];
  return s.state === 'busy' ? ['stop'] : ['restart', 'stop'];
}

interface DetailOwner {
  context: Ctx;
  closed(key: string): void;
}

/** One server in a dialog, asked for again whenever the widget behind it gets data. */
class Detail {
  readonly #owner: DetailOwner;
  readonly #modal: HTMLElement;
  readonly #top = el('div', 'top');
  readonly #ask = el('div', 'ask');
  readonly #message = el('p');
  readonly #facts = el('dl');
  #server: ServerView;
  #data: ServerDetail | null = null;
  #asked = 0;
  #busy = false;

  constructor(layer: HTMLElement, owner: DetailOwner, s: ServerView) {
    this.#owner = owner;
    this.#server = s;
    this.#modal = make('colony-modal', { heading: s.name, width: '560px' });
    this.#message.setAttribute('role', 'status');
    this.#message.hidden = this.#ask.hidden = true;
    this.#modal.append(
      el('style', '', DETAIL_CSS),
      el('div', 'detail', this.#top, this.#ask, this.#message, this.#facts),
    );
    this.#modal.addEventListener('colony-close', () => {
      this.#asked++;
      this.#modal.remove();
      owner.closed(keyOf(s));
    });
    this.#draw();
    layer.append(this.#modal);
    this.#modal.setAttribute('open', '');
    void this.refresh();
  }

  async refresh() {
    const mine = ++this.#asked;
    const { via, id, name } = this.#server;
    try {
      const d = await this.#owner.context?.load?.<ServerDetail | null>({
        server: id,
        via: String(via),
      });
      if (mine !== this.#asked) return; // closed, or asked again meanwhile
      if (!d) return this.#say(`${name} is no longer there.`, false);
      this.#data = d;
      this.#server = d.server;
      this.#draw();
    } catch (e) {
      if (mine === this.#asked) {
        this.#say(`Couldn’t load the details: ${(e as Error).message}`, false);
      }
    }
  }

  #say(text: string, ok: boolean) {
    this.#message.textContent = text;
    this.#message.className = ok ? '' : 'bad';
    this.#message.hidden = !text;
  }

  #buttons(): HTMLElement[] {
    const ctx = this.#owner.context;
    if (!ctx?.runAction || ctx.readOnly) return [];
    return offered(this.#server).map((what) => {
      const b = make(
        'colony-button',
        {
          size: 'sm',
          variant: what === 'stop' ? 'danger' : 'ghost',
          ...(this.#busy ? { disabled: '' } : {}),
        },
        LABEL[what],
      );
      b.addEventListener('click', () => {
        if (!this.#busy) this.#confirm(what);
      });
      return b;
    });
  }

  /** Asked here rather than by the shell, which can only name the panel it is on. */
  #confirm(what: Power) {
    const s = this.#server;
    const yes = make(
      'colony-button',
      { size: 'sm', variant: what === 'stop' ? 'danger' : 'primary' },
      LABEL[what],
    );
    const no = make('colony-button', { size: 'sm', variant: 'ghost' }, 'Cancel');
    no.addEventListener('click', () => (this.#ask.hidden = true));
    yes.addEventListener('click', () => {
      this.#ask.hidden = true;
      void this.#run(what, s);
    });
    this.#ask.replaceChildren(el('p', '', question(what, s)), yes, no);
    this.#ask.hidden = false;
    this.#say('', true);
    no.focus();
  }

  async #run(what: Power, s: ServerView) {
    if (this.#busy) return;
    this.#busy = true;
    this.#say(`${LABEL[what]}: waiting for AMP…`, true);
    this.#draw();
    try {
      const r = await this.#owner.context!.runAction!(`amp.${what}`, `integration:${s.via}`, {
        server: s.id,
        name: s.name,
      });
      this.#say(r.message ?? 'Done.', true);
    } catch (e) {
      this.#say((e as Error).message, false);
    } finally {
      this.#busy = false;
      this.#draw();
      void this.refresh();
    }
  }

  #draw() {
    const s = this.#server;
    const d = this.#data;
    const f = this.#owner.context?.format;
    this.#top.replaceChildren(
      make('colony-status', { state: TONE[s.state], label: s.label, variant: 'pill' }),
      el('span', 'muted', s.game),
      el('span', 'grow'),
      ...this.#buttons(),
    );
    const used = d && d.memBytes !== null && f ? f.bytes(d.memBytes) : null;
    const total = d?.maxMemBytes && f ? f.bytes(d.maxMemBytes) : null;
    const rows: [string, string | null][] = [
      [
        'Players',
        s.players === null ? null : `${s.players}${s.maxPlayers ? ` of ${s.maxPlayers}` : ''}`,
      ],
      ['Playing now', s.names?.join(', ') ?? d?.note ?? null],
      ['Address to join', d?.addresses.join(', ') || null],
      ['Up for', d?.uptimeSec && f ? f.duration(d.uptimeSec * 1000) : null],
      ['CPU', d && d.cpuPct !== null ? `${Math.round(d.cpuPct)}%` : null],
      ['Memory', used && total ? `${used} of ${total}` : used],
      ['Runs on', s.host],
    ];
    const row = (k: string, v: Child) => el('div', '', el('dt', '', k), el('dd', '', v));
    const facts = rows.filter(([, v]) => v).map(([k, v]) => row(k, v));
    if (d) {
      const a = el('a', '', 'Open AMP');
      a.href = d.link;
      a.target = '_blank';
      a.rel = 'noreferrer';
      facts.push(row('Console, settings', a));
    }
    this.#facts.replaceChildren(...facts);
  }
}

export function register() {
  customElements.define('colony-amp-servers', Servers);
  customElements.define('colony-amp-server', One);
}
