import type { PageElementContext, WidgetElementContext } from '@colony/sdk';
import type { Closed, Holdings, Part, Row, Watchlist } from './backend.ts';

/**
 * Stocks and crypto in the browser, drawn with design-system tokens; text goes in through
 * textContent. The shell draws the error and stale states around the widgets.
 */

type Child = Node | string | null | undefined | false;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', ...children: Child[]) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...children.filter((c): c is Node | string => !!c));
  return e;
}
function link(href: string | null, cls: string, ...children: Child[]) {
  if (!href) return el('div', cls, ...children);
  const a = el('a', cls, ...children);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noreferrer';
  return a;
}

const CSS = `
  :host { display: block; height: 100%; container-type: size; color: var(--colony-color-text); font-size: var(--colony-text-sm);
    --soft: color-mix(in srgb, var(--colony-color-text) 74%, transparent); }
  * { box-sizing: border-box; }
  p { margin: 0; }
  a { color: inherit; text-decoration: none; }
  a:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; }
  .pad { height: 100%; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3); overflow-y: auto;
    display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .up { --tone: var(--colony-color-up); } .down { --tone: var(--colony-color-down); } .flat { --tone: var(--colony-color-unknown); }

  .logo { flex: none; width: 32px; height: 32px; border-radius: 50%; overflow: hidden; display: grid; place-items: center;
    font-family: var(--colony-font-display); font-size: var(--colony-text-xs); font-weight: var(--colony-weight-bold);
    background: color-mix(in srgb, var(--hue) 42%, var(--colony-color-surface-raised)); }
  .logo.pic { background: #fff; }
  .logo img { width: 100%; height: 100%; object-fit: contain; display: block; }

  .move { flex: none; display: inline-flex; align-items: center; gap: 4px; padding: 1px var(--colony-space-2); border-radius: var(--colony-radius-pill);
    font-weight: var(--colony-weight-bold); font-variant-numeric: tabular-nums; white-space: nowrap;
    background: color-mix(in srgb, var(--tone) 24%, transparent); }
  .move i { width: 0; height: 0; border: 4px solid transparent; }
  .up > i, .move.up i { border-bottom-color: var(--tone); border-top: 0; }
  .down > i, .move.down i { border-top-color: var(--tone); border-bottom: 0; }
  .move.flat i { display: none; }

  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 184px), 1fr)); gap: var(--colony-space-2); flex: none; }
  .card { min-width: 0; padding: var(--colony-space-3); border-radius: var(--colony-radius); display: flex; flex-direction: column; gap: var(--colony-space-2);
    border: 1px solid color-mix(in srgb, var(--tone) 32%, var(--colony-color-border));
    background: linear-gradient(150deg, color-mix(in srgb, var(--tone) 16%, transparent), transparent 70%), var(--colony-color-surface-raised);
    transition: border-color var(--colony-motion-fast) var(--colony-ease); }
  a.card:hover { border-color: var(--colony-color-accent); }
  .who { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .names { display: flex; flex-direction: column; min-width: 0; flex: 1; line-height: 1.3; }
  .symbol { font-family: var(--colony-font-display); font-weight: var(--colony-weight-bold); font-size: var(--colony-text-md); }
  .name { color: var(--soft); font-size: var(--colony-text-xs); }
  .now { display: flex; align-items: baseline; justify-content: space-between; flex-wrap: wrap; gap: 2px var(--colony-space-2); }
  .price { font-family: var(--colony-font-display); font-size: var(--colony-text-lg); font-weight: var(--colony-weight-bold); font-variant-numeric: tabular-nums; line-height: 1.2; }
  .now .move { font-size: var(--colony-text-xs); }
  .range { display: grid; grid-template-columns: auto 1fr auto; align-items: center; gap: var(--colony-space-2); color: var(--soft); font-size: var(--colony-text-xs); font-variant-numeric: tabular-nums; }
  .track { position: relative; height: 4px; border-radius: 2px; background: color-mix(in srgb, var(--colony-color-text) 18%, transparent); }
  .track i { position: absolute; top: 50%; width: 10px; height: 10px; margin: -5px 0 0 -5px; border-radius: 50%; background: var(--colony-color-text);
    box-shadow: 0 0 0 2px var(--colony-color-surface-raised); }

  .card.none { --tone: var(--colony-color-unknown); border-style: dashed; background: none; }
  .none .why { color: var(--soft); font-size: var(--colony-text-xs); }
  .foot { margin-top: auto; padding-top: var(--colony-space-1); color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); display: flex; flex-direction: column; gap: 2px; flex: none; }
  .foot a { text-decoration: underline; text-underline-offset: 2px; }
  .problem { color: var(--colony-color-text); }
  .problem::before { content: ''; display: inline-block; width: 8px; height: 8px; margin-inline-end: 6px; border-radius: 50%; background: var(--colony-color-degraded); }

  .sum { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-3); padding: var(--colony-space-3); flex: none;
    border-radius: var(--colony-radius); border: 1px solid color-mix(in srgb, var(--tone) 32%, var(--colony-color-border));
    background: linear-gradient(110deg, color-mix(in srgb, var(--tone) 20%, transparent), transparent 75%), var(--colony-color-surface-raised); }
  .total { font-family: var(--colony-font-display); font-size: var(--colony-text-2xl); font-weight: var(--colony-weight-bold); line-height: 1.1; font-variant-numeric: tabular-nums; }
  .sum .label { color: var(--soft); font-size: var(--colony-text-xs); }
  .sum .side { display: flex; align-items: center; gap: var(--colony-space-2); font-variant-numeric: tabular-nums; }
  .parts { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap: 0 var(--colony-space-5); flex: none; }
  .part { display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0; padding: var(--colony-space-2) var(--colony-space-1); border-bottom: 1px solid var(--colony-color-border); }
  .part .worth { flex: none; display: flex; flex-direction: column; align-items: flex-end; gap: 2px; font-variant-numeric: tabular-nums; }
  .part b { font-weight: var(--colony-weight-medium); }
  .part .move { font-size: var(--colony-text-xs); }
  a.part:hover .symbol { color: var(--colony-color-accent-text); }

  .quiet { margin: auto; text-align: center; display: flex; flex-direction: column; align-items: center; gap: var(--colony-space-2); max-width: 30em; }
  .quiet b { font-family: var(--colony-font-display); font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .quiet span { color: var(--colony-color-text-muted); }

  @container (max-width: 359px) {
    .cards { gap: 0; }
    .card { flex-direction: row; align-items: center; justify-content: space-between; padding: var(--colony-space-2) 0; border: 0; border-bottom: 1px solid var(--colony-color-border); border-radius: 0; background: none; }
    .card .who { flex: 1; }
    .card .now { flex-direction: column; align-items: flex-end; flex: none; gap: 2px; }
    .card .price { font-size: var(--colony-text-md); }
    .range { display: none; }
    .total { font-size: var(--colony-text-xl); }
  }
  @container (max-width: 200px) { .logo { display: none; } }
  @container (max-height: 180px) { .sum { padding: var(--colony-space-2) var(--colony-space-3); } .total { font-size: var(--colony-text-xl); } }
`;

/** A color of its own for each symbol, for what has no logo. */
function hue(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) % 360;
  return `hsl(${h} 55% 50%)`;
}
function logo(symbol: string, src: string | null) {
  const box = el('span', 'logo', symbol.slice(0, 2));
  box.setAttribute('aria-hidden', 'true');
  box.style.setProperty('--hue', hue(symbol));
  if (src) {
    const img = el('img');
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => {
      box.classList.remove('pic');
      box.textContent = symbol.slice(0, 2);
    });
    img.src = src;
    box.classList.add('pic');
    box.replaceChildren(img);
  }
  return box;
}

const quiet = (title: string, text: string) =>
  el('div', 'quiet', el('b', '', title), el('span', '', text));

/** The same rounding as the text, so that "0.00%" has no arrow. */
const tone = (percent: number | null) => {
  const p = Math.round((percent ?? 0) * 100);
  return p > 0 ? 'up' : p < 0 ? 'down' : 'flat';
};

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D> extends HTMLElement {
  #data: D | null = null;
  #context: WidgetElementContext | null = null;
  #queued = false;
  readonly #root = this.attachShadow({ mode: 'open' });

  get data(): D | null {
    return this.#data;
  }
  set data(v: D | null) {
    this.#data = v;
    this.changed();
    this.queue();
  }
  get context(): WidgetElementContext | null {
    return this.#context;
  }
  set context(v: WidgetElementContext | null) {
    this.#context = v;
    this.queue();
  }
  connectedCallback() {
    this.queue();
  }
  protected changed() {}
  protected queue() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      // Keep the place in a long list over a refresh.
      const scroll = this.#root.querySelector('.pad')?.scrollTop ?? 0;
      const view = this.#data && this.#context ? this.view(this.#data) : null;
      this.#root.replaceChildren(
        el('style', '', CSS),
        ...(view ? [el('div', 'pad', ...view)] : []),
      );
      const after = this.#root.querySelector('.pad');
      if (after && scroll) after.scrollTop = scroll;
    });
  }
  protected abstract view(d: D): Child[] | null;

  protected money(v: number, o: Intl.NumberFormatOptions = {}) {
    const small = v !== 0 && Math.abs(v) < 1;
    return this.#context!.format.number(v, {
      style: 'currency',
      currency: 'USD',
      ...(small ? { maximumSignificantDigits: 4 } : {}),
      ...o,
    });
  }
  protected move(percent: number, extra = '') {
    const t = tone(percent);
    const text = `${this.#context!.format.number(Math.abs(percent), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;
    const chip = el('span', `move ${t}`, el('i'), text, extra);
    chip.setAttribute('aria-label', `${{ up: 'up ', down: 'down ', flat: '' }[t]}${text}`);
    chip.setAttribute('role', 'img');
    return chip;
  }
}

const credit = () => {
  const a = el('a', '', 'CoinGecko');
  a.href = 'https://www.coingecko.com/';
  a.target = '_blank';
  a.rel = 'noreferrer';
  return a;
};

class Watch extends Base<Watchlist> {
  protected view(d: Watchlist): Child[] {
    if (d.empty)
      return [
        quiet('Nothing on the watchlist yet', "Add stocks or crypto in this widget's settings."),
      ];
    const stocks = d.rows.some((r) => r.kind === 'stock');
    const coins = d.rows.some((r) => r.kind === 'crypto');
    // First, where they are seen: below a long list nobody finds out why something is missing.
    return [
      ...d.problems.map((p) => el('p', 'problem', p)),
      el(
        'div',
        'cards',
        ...d.stuck.map((s) => this.#none(s, 'Not loaded')),
        ...d.waiting.map((s) => this.#none(s, 'Loading…')),
        ...d.unknown.map((s) => this.#none(s, 'No price found')),
        ...d.rows.map((r) => this.#card(r)),
      ),
      el(
        'div',
        'foot',
        stocks && el('p', '', this.#market(d), ' Each bar runs from the day’s low to its high.'),
        coins &&
          el(
            'p',
            '',
            stocks ? 'Crypto: ' : 'Each bar runs from the low to the high of ',
            stocks ? 'the last 24 hours, prices by ' : 'the last 24 hours. Prices by ',
            credit(),
            '.',
          ),
      ),
    ];
  }

  #market({ market: m }: Watchlist) {
    if (!m) return 'Stocks: the last trading day.';
    if (m.open) return 'The stock market is open.';
    if (m.holiday) return `The stock market is closed for ${m.holiday}.`;
    if (m.session === 'pre-market') return 'The stock market hasn’t opened yet; last day’s move.';
    if (m.session === 'post-market') return 'The stock market has closed for the day.';
    return 'The stock market is closed; last day’s move.';
  }

  /** What was asked for but has no price. */
  #none(symbol: string, why: string) {
    return el(
      'div',
      'card none',
      el(
        'div',
        'who',
        logo(symbol, null),
        el('div', 'names', el('span', 'symbol cut', symbol), el('span', 'why', why)),
      ),
    );
  }

  #card(r: Row) {
    const card = link(
      r.url,
      `card ${tone(r.percent)}`,
      el(
        'div',
        'who',
        logo(r.symbol, r.logo),
        el('div', 'names', el('span', 'symbol cut', r.symbol), el('span', 'name cut', r.name)),
      ),
      el(
        'div',
        'now',
        el(
          'span',
          'price',
          this.money(r.price, r.price >= 10_000 ? { maximumFractionDigits: 0 } : {}),
        ),
        this.move(r.percent),
      ),
      this.#range(r),
    );
    const { change } = r;
    card.title = `${r.name || r.symbol}: ${change < 0 ? '−' : '+'}${this.money(Math.abs(change))} ${r.kind === 'crypto' ? 'in the last 24 hours' : 'on the day'}`;
    return card;
  }

  #range({ low, high, price, kind }: Row) {
    if (low === null || high === null || high <= low) return null;
    const at = Math.min(1, Math.max(0, (price - low) / (high - low))) * 100;
    const dot = el('i');
    dot.style.left = `${at}%`;
    const short = (v: number) =>
      this.money(v, v >= 10_000 ? { notation: 'compact', maximumFractionDigits: 1 } : {});
    const row = el(
      'div',
      'range',
      el('span', '', short(low)),
      el('span', 'track', dot),
      el('span', '', short(high)),
    );
    row.title = `${kind === 'crypto' ? 'Last 24 hours' : 'Today'}: low ${this.money(low)}, high ${this.money(high)}`;
    return row;
  }
}

/**
 * What the board hands out has nobody's holdings in it, so for someone who is signed in the
 * element asks again as them (`context.load`) and draws that.
 */
class Held extends Base<Holdings | Closed> {
  #mine: Holdings | Closed | null = null;
  #problem = '';
  #asked = 0;
  #due = false;

  protected override changed() {
    this.#due = true;
  }

  async #ask(load: NonNullable<WidgetElementContext['load']>) {
    const n = ++this.#asked;
    try {
      const mine = await load<Holdings | Closed>({ view: 'mine' });
      if (n !== this.#asked) return;
      this.#mine = mine;
      this.#problem = '';
    } catch (err) {
      if (n !== this.#asked) return;
      this.#problem = err instanceof Error ? err.message : String(err);
    }
    this.queue();
  }

  protected view(shared: Holdings | Closed): Child[] | null {
    const load = this.context?.load;
    if (this.#due && load) {
      this.#due = false;
      // Module development with sample data gets it right away.
      if (shared.view === 'closed') void this.#ask(load);
    }
    // Signed out since: what was there before goes.
    if (!load) this.#mine = null;
    const d = shared.view === 'holdings' ? shared : load ? this.#mine : shared;
    if (!d) return this.#problem ? [quiet('Robinhood can’t be read', this.#problem)] : null;
    if (d.view === 'closed') {
      if (d.reason === 'not-connected')
        return [
          quiet(
            'Robinhood isn’t connected yet',
            'An admin connects it under Admin › Robinhood, with a key that can only look.',
          ),
        ];
      return [
        d.reason === 'not-admin'
          ? quiet('Only admins see this', 'An admin can change that in the widget’s settings.')
          : quiet('Sign in to see this', 'Holdings are never shown to visitors.'),
      ];
    }
    if (!d.parts.length)
      return [quiet('No crypto in the account', 'Robinhood shows no coins. Stocks can’t be read.')];
    const problem = this.#problem || d.problem;
    return [
      d.percent !== null && this.#sum(d, d.percent),
      el('div', 'parts', ...d.parts.map((p) => this.#part(p))),
      el(
        'div',
        'foot',
        problem && el('p', 'problem', problem),
        d.priceless > 0 &&
          el(
            'p',
            '',
            `${d.priceless === 1 ? 'One coin has' : `${d.priceless} coins have`} no price and ${d.priceless === 1 ? "isn't" : "aren't"} counted.`,
          ),
        el('p', '', 'Moves over the last 24 hours. Prices by ', credit(), '.'),
      ),
    ];
  }

  #sum(d: Holdings, percent: number) {
    const { total, change } = d;
    return el(
      'div',
      `sum ${tone(percent)}`,
      el(
        'div',
        '',
        el('div', 'label', 'Crypto on Robinhood'),
        total !== null && el('div', 'total', this.money(total)),
      ),
      el(
        'div',
        'side',
        change !== null &&
          el('span', '', `${change < 0 ? '−' : '+'}${this.money(Math.abs(change))}`),
        this.move(percent),
      ),
    );
  }

  #part(p: Part) {
    const n = this.context!.format.number;
    const share = p.share === null ? '' : `${n(p.share, { maximumFractionDigits: 1 })}%`;
    const units = p.units === null ? '' : `${n(p.units, { maximumFractionDigits: 8 })} ${p.symbol}`;
    const row = link(
      p.url,
      'part',
      logo(p.symbol, p.logo),
      el(
        'div',
        'names',
        el('span', 'symbol cut', p.name || p.symbol),
        el('span', 'name cut', units || p.symbol),
      ),
      el(
        'div',
        'worth',
        el('b', '', p.value !== null ? this.money(p.value) : share || 'No price'),
        p.percent !== null && this.move(p.percent),
      ),
    );
    if (share) row.title = `${share} of the crypto in the account`;
    return row;
  }
}

// ---- connecting Robinhood ----------------------------------------------------------------------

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
  .box { border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); background: var(--colony-color-surface);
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

function button(text: string, variant: string, onClick: () => void) {
  const b = document.createElement('colony-button');
  b.setAttribute('variant', variant);
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}
const step = (n: number, title: string, ...body: Node[]) =>
  el('section', 'box', el('div', 'step', el('span', '', String(n)), el('h3', '', title)), ...body);
const text = (...parts: (string | [string] | Node)[]) =>
  el('p', '', ...parts.map((p) => (Array.isArray(p) ? el('b', '', p[0]) : p)));

interface Setup {
  connected: boolean;
  publicKey: string | null;
}

class Robinhood extends HTMLElement {
  #data: Setup | null = null;
  #context: PageElementContext | null = null;
  #busy = false;
  readonly #message = el('p', 'message');
  readonly #state = el('section', 'box');
  readonly #code = el('code');
  readonly #key = el('input');
  readonly #make = button('Make a key pair', 'primary', () => void this.#makeKey());
  readonly #connect = button('Connect', 'primary', () => void this.#finish());
  readonly #public = el('div', 'line');
  readonly #steps: HTMLElement[];

  constructor() {
    super();
    this.#message.setAttribute('role', 'status');
    this.#message.hidden = true;
    const copy = button('Copy', 'secondary', () => {
      // The clipboard only exists on https; a click on the key selects it otherwise.
      void navigator.clipboard?.writeText(this.#code.textContent ?? '').then(() => {
        copy.textContent = 'Copied';
        setTimeout(() => (copy.textContent = 'Copy'), 2000);
      });
    });
    copy.hidden = !navigator.clipboard;
    this.#public.append(this.#code, copy);
    this.#key.type = 'password';
    this.#key.setAttribute('aria-label', 'API key');
    this.#key.placeholder = 'API key';
    this.#key.maxLength = 200;
    this.#key.autocomplete = 'off';
    this.#key.spellcheck = false;
    const help = el('a', '', 'Robinhood’s own guide');
    help.href = 'https://robinhood.com/us/en/support/articles/crypto-api';
    help.target = '_blank';
    help.rel = 'noreferrer';
    this.#steps = [
      step(
        1,
        'Make a key pair in Colony',
        text('Robinhood gets the public half, below. The private half stays in Colony, encrypted.'),
        this.#make,
        this.#public,
      ),
      step(
        2,
        'Add a key at Robinhood',
        text(
          'On a computer, sign in to Robinhood’s website (web classic) and open your ',
          ['crypto account settings'],
          '. Choose ',
          ['Add key'],
          ' and paste the public key from step 1. Of the API actions, tick only the one that ',
          ['reads your crypto holdings'],
          '. Leave everything about placing or canceling orders off. ',
          help,
          ' shows the way.',
        ),
      ),
      step(
        3,
        'Bring back the API key',
        text('Robinhood then shows an API key. Paste it here; Colony tries it right away.'),
        el('div', 'line', this.#key, this.#connect),
      ),
    ];
    this.attachShadow({ mode: 'open' }).append(
      el('style', '', PAGE_CSS),
      el(
        'div',
        'page',
        el('h2', '', 'Robinhood'),
        text(
          'Shows the crypto in your Robinhood account on a board. Colony only reads your holdings and has no way to place an order. Stocks aren’t included: Robinhood offers no view-only connection for them.',
        ),
        this.#message,
        this.#state,
        ...this.#steps,
      ),
    );
    this.#state.hidden = true;
    this.#draw();
  }

  set data(v: Setup | null) {
    this.#data = v;
    this.#draw();
  }
  set context(v: PageElementContext | null) {
    this.#context = v;
    this.#draw();
  }

  #say(message: string, bad = false) {
    this.#message.textContent = message;
    this.#message.classList.toggle('bad', bad);
    this.#message.hidden = !message;
  }

  async #run(action: string, params: Record<string, unknown> = {}) {
    if (this.#busy || !this.#context?.runAction) return null;
    this.#busy = true;
    this.#make.toggleAttribute('loading', true);
    this.#connect.toggleAttribute('loading', true);
    this.#say('');
    try {
      const r = await this.#context.runAction(`markets.${action}`, null, params);
      if (r.status === 'ok') return r;
      this.#say(r.message ?? 'That didn’t work.', true);
    } catch (err) {
      this.#say((err as Error).message, true);
    } finally {
      this.#busy = false;
      this.#make.removeAttribute('loading');
      this.#connect.removeAttribute('loading');
    }
    return null;
  }

  async #makeKey() {
    const r = await this.#run('make-key');
    const key = (r?.data as { publicKey?: string } | undefined)?.publicKey;
    if (!key) return;
    this.#data = { connected: this.#data?.connected ?? false, publicKey: key };
    this.#draw();
  }

  async #finish() {
    const apiKey = this.#key.value.trim();
    if (apiKey.length < 8) return this.#say('Paste the API key from Robinhood first.', true);
    const r = await this.#run('connect', { apiKey });
    if (!r) return;
    this.#key.value = '';
    this.#say(`${r.message ?? 'Connected.'} Add "Robinhood crypto" to a board.`);
    this.#context?.refresh?.();
  }

  async #disconnect() {
    const r = await this.#run('disconnect');
    if (!r) return;
    this.#say(r.message ?? 'Disconnected.');
    this.#context?.refresh?.();
  }

  #draw() {
    const d = this.#data;
    const admin = !!this.#context?.runAction;
    for (const s of this.#steps) s.hidden = !admin || !d;
    this.#public.hidden = !d?.publicKey;
    this.#make.hidden = !!d?.publicKey;
    if (d?.publicKey && this.#code.textContent !== d.publicKey)
      this.#code.textContent = d.publicKey;
    this.#state.hidden = !d?.connected;
    if (!d?.connected || this.#state.dataset.admin === String(admin)) return;
    this.#state.dataset.admin = String(admin);
    this.#state.replaceChildren(
      el('h3', '', 'Connected'),
      text('To use another key, go through the steps below again; this one works until then.'),
      ...(admin ? [button('Disconnect', 'secondary', () => void this.#disconnect())] : []),
    );
  }
}

export function register() {
  customElements.define('colony-markets-watchlist', Watch);
  customElements.define('colony-markets-holdings', Held);
  customElements.define('colony-markets-robinhood', Robinhood);
}
