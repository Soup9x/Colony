import type { ElementContext, PageElementContext } from '@colony/sdk';
import type { AccountData, FriendsData, Playing } from './backend.ts';

/**
 * The friends widget and the page where the owner signs in, drawn with design-system tokens; text
 * goes in through textContent. The shell draws the error and stale states around them.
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
const GAMEPAD =
  'M7.5 7h9a5 5 0 014.9 4.1l.8 4.6a2.6 2.6 0 01-4.6 2L15.5 15h-7l-2.1 2.7a2.6 2.6 0 01-4.6-2l.8-4.6A5 5 0 017.5 7zM8 9.8v3M6.5 11.3h3M15 10.2h.01M17 12.4h.01';
/** Drawn here, as an older Colony has no such icon. */
function gamepad(size: number) {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', String(size));
  s.setAttribute('height', String(size));
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG, 'path');
  p.setAttribute('d', GAMEPAD);
  s.append(p);
  return s;
}

const CSS = `
  :host { display: block; height: 100%; container-type: size; color: var(--colony-color-text); font-size: var(--colony-text-sm);
    --soft: color-mix(in srgb, var(--colony-color-text) 78%, transparent); }
  * { box-sizing: border-box; }
  svg { fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .pad { height: 100%; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3); overflow-y: auto;
    display: flex; flex-direction: column; gap: var(--colony-space-3); }
  p { margin: 0; }
  .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .note { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); flex: none; }
  .quiet { margin: auto; text-align: center; display: flex; flex-direction: column; align-items: center; gap: var(--colony-space-2); max-width: 30em; }
  .quiet svg { color: var(--colony-color-text-faint); flex: none; }
  .quiet b { font-family: var(--colony-font-display); font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .quiet span { color: var(--colony-color-text-muted); }

  .face { flex: none; width: 26px; height: 26px; border-radius: var(--colony-radius-sm); overflow: hidden; display: grid; place-items: center;
    font-size: var(--colony-text-xs); font-weight: var(--colony-weight-bold); color: var(--colony-color-text);
    background: color-mix(in srgb, var(--hue) 45%, var(--colony-color-surface-raised)); }
  .face img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .away .face { opacity: 0.55; }

  .games { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr)); gap: var(--colony-space-2); flex: none; }
  .game { position: relative; overflow: hidden; min-width: 0; min-height: 92px; padding: var(--colony-space-3); border-radius: var(--colony-radius);
    display: flex; flex-direction: column; justify-content: space-between; gap: var(--colony-space-2);
    border: 1px solid color-mix(in srgb, var(--hue) 40%, var(--colony-color-border));
    background: linear-gradient(110deg, color-mix(in srgb, var(--hue) 20%, var(--colony-color-surface-raised)), var(--colony-color-surface-raised)); }
  .game > .art { position: absolute; inset: 0 0 0 auto; width: 72%; height: 100%; object-fit: cover; }
  .game > .shade { position: absolute; inset: 0; background: linear-gradient(90deg, var(--colony-color-surface-raised) 32%, color-mix(in srgb, var(--colony-color-surface-raised) 72%, transparent) 62%, color-mix(in srgb, var(--colony-color-surface-raised) 8%, transparent)); }
  .game > .in { position: relative; min-width: 0; max-width: 72%; }
  .game.plain > .in { max-width: 100%; }
  .title { font-family: var(--colony-font-display); font-size: var(--colony-text-md); font-weight: var(--colony-weight-bold); line-height: 1.25;
    display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; }
  .who { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .faces { display: flex; flex: none; }
  .faces .face + .face { margin-inline-start: -7px; }
  .faces .face { box-shadow: 0 0 0 2px var(--colony-color-surface-raised); }
  .who .names { color: var(--soft); }

  .head { display: flex; align-items: center; gap: var(--colony-space-2); color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); flex: none; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--colony-color-up); flex: none; }
  .people { display: flex; flex-wrap: wrap; gap: var(--colony-space-2) var(--colony-space-3); flex: none; }
  .person { display: flex; align-items: center; gap: var(--colony-space-2); max-width: 100%; min-width: 0; }
  .person > div { min-width: 0; }
  .person .sub, .who .sub { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
  .who > div { min-width: 0; }
  .person.off .face { opacity: 0.55; filter: grayscale(0.6); }
  .person.away { color: var(--colony-color-text-muted); }
  .group { display: flex; flex-direction: column; gap: var(--colony-space-2); flex: none; }

  @container (max-width: 240px) {
    .game > .in { max-width: 100%; }
  }
  @container (max-height: 170px) {
    .game { min-height: 74px; padding: var(--colony-space-2) var(--colony-space-3); }
    .quiet svg { display: none; }
  }
`;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** A color of its own for each name, for what has no picture. */
function hue(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.codePointAt(0)!) % 360;
  return `hsl(${h} 55% 50%)`;
}

/** From Xbox's image servers; gone when it doesn't load, which leaves what is behind it. */
function picture(src: string, cls = '', onGone?: () => void) {
  const img = el('img', cls);
  img.alt = '';
  img.loading = 'lazy';
  img.referrerPolicy = 'no-referrer';
  img.addEventListener('error', () => {
    img.remove();
    onGone?.();
  });
  img.src = src;
  return img;
}

function face(p: { name: string; avatar: string | null }) {
  const f = el('span', 'face', [...p.name][0]?.toUpperCase() ?? '?');
  f.style.setProperty('--hue', hue(p.name));
  if (p.avatar) {
    const letter = f.firstChild!;
    f.replaceChildren(picture(p.avatar, '', () => f.replaceChildren(letter)));
  }
  return f;
}

const quiet = (title: string, text: string) =>
  el('div', 'quiet', gamepad(34), el('b', '', title), el('span', '', text));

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
        ...(this.data ? [el('div', 'pad', ...this.view(this.data))] : []),
      );
      const after = this.#root.querySelector('.pad');
      if (after && scroll) after.scrollTop = scroll;
    });
  }
  protected abstract view(d: D): Child[];

  protected relative(t: string) {
    return this.context?.format.relative(t) ?? '';
  }
}

const FACES = 4;

class Friends extends Base<FriendsData> {
  protected view(d: FriendsData): Child[] {
    if (d.state !== 'ok')
      return [
        quiet(
          d.state === 'setup' ? 'Connect your Xbox account' : 'Sign in to Xbox again',
          d.state === 'setup'
            ? 'An admin does this once, under Admin › Xbox account.'
            : 'Microsoft no longer accepts the sign-in. An admin renews it under Admin › Xbox account.',
        ),
      ];
    const { count, players } = d.online;
    const recent =
      d.recent.length > 0 &&
      this.#group(
        null,
        'Online recently',
        d.recent.map((p) => this.#person(p, this.relative(p.at), 'off')),
      );
    const note = d.note && el('p', 'note', d.note);
    if (!d.games.length && !players.length) {
      const none = quiet(
        d.total ? 'Nobody is playing right now' : 'No friends on this account yet',
        d.total
          ? count
            ? `${plural(count, 'friend')} online.`
            : 'No friends are online.'
          : 'Friends you add on Xbox show up here.',
      );
      return [none, recent, note];
    }
    return [
      d.games.length > 0 && el('div', 'games', ...d.games.map((g) => this.#game(g))),
      players.length > 0
        ? this.#group(
            el('span', 'dot'),
            d.games.length ? `${count} online, not playing` : `Nobody is playing; ${count} online`,
            players.map((p) =>
              this.#person(
                p,
                [p.away ? 'Away' : p.doing, p.device].filter(Boolean).join(' · '),
                p.away ? 'away' : '',
              ),
            ),
          )
        : count > 0 && el('p', 'note', `${plural(count, 'more friend')} online.`),
      recent,
      note,
    ];
  }

  #group(mark: Node | null, title: string, people: Node[]) {
    return el('div', 'group', el('div', 'head', mark, title), el('div', 'people', ...people));
  }

  #game(g: Playing) {
    const names = g.players.map((p) => p.name).join(', ');
    const card = el('div', `game${g.art ? '' : ' plain'}`);
    card.style.setProperty('--hue', hue(g.game));
    if (g.art) {
      const shade = el('div', 'shade');
      card.append(
        picture(g.art, 'art', () => {
          shade.remove();
          card.classList.add('plain');
        }),
        shade,
      );
    }
    const title = el('span', 'title in', g.game);
    title.title = g.game;
    // What they do in the game, where there's one thing to say.
    const only = g.players.length === 1 ? g.players[0]! : null;
    const sub = only && [only.doing, only.device].filter(Boolean).join(' · ');
    const who = el(
      'div',
      'who in',
      g.players.length > 0 && el('span', 'faces', ...g.players.slice(0, FACES).map((p) => face(p))),
      el(
        'div',
        '',
        el('div', 'names cut', names || plural(g.count, 'friend')),
        sub && el('div', 'sub cut', sub),
      ),
    );
    who.title = g.players
      .map((p) => [p.name, p.doing, p.device].filter(Boolean).join(' · '))
      .join('\n');
    card.append(title, who);
    return card;
  }

  #person(p: { name: string; avatar: string | null }, sub: string, cls: string) {
    const row = el(
      'div',
      `person ${cls}`,
      face(p),
      el('div', '', el('div', 'cut', p.name), sub && el('div', 'sub cut', sub)),
    );
    row.title = sub ? `${p.name} (${sub})` : p.name;
    return row;
  }
}

// ── The account page ───────────────────────────────────────────────────────────────────────

const PAGE_CSS = `
  :host { display: block; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  .page { display: flex; flex-direction: column; gap: var(--colony-space-4); padding: var(--colony-space-4); max-width: 760px; }
  h2 { margin: 0; font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); }
  h3 { margin: 0; font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  p, ol { margin: 0; color: var(--colony-color-text-muted); }
  ol { padding-inline-start: 1.4em; display: flex; flex-direction: column; gap: var(--colony-space-2); }
  b { color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }
  a { color: var(--colony-color-accent-text); }
  .card { border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); background: var(--colony-color-surface);
    padding: var(--colony-space-4); display: flex; flex-direction: column; align-items: flex-start; gap: var(--colony-space-3); }
  .step { display: flex; align-items: center; gap: var(--colony-space-3); }
  .step > span { flex: none; width: 26px; height: 26px; display: grid; place-items: center; border-radius: 50%; font-weight: var(--colony-weight-medium);
    color: var(--colony-color-accent-text); background: color-mix(in srgb, var(--colony-color-accent) 16%, transparent); }
  .line { display: flex; align-items: center; flex-wrap: wrap; gap: var(--colony-space-2); width: 100%; }
  code { font-family: var(--colony-font-mono); font-size: var(--colony-text-xl); letter-spacing: 0.12em; background: var(--colony-color-surface-raised);
    padding: var(--colony-space-2) var(--colony-space-3); border-radius: var(--colony-radius); user-select: all; }
  input { flex: 1 1 260px; min-width: 0; font: inherit; color: var(--colony-color-text); background: var(--colony-color-bg);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); padding: var(--colony-space-2) var(--colony-space-3); }
  input:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 1px; }
  .message { color: var(--colony-color-text); }
  .message.bad { color: var(--colony-color-down); }
`;

const APPS = 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade';
/** How often the page looks whether the code was entered. */
const LOOK_MS = 3_000;

function button(text: string, variant: string, onClick: () => void) {
  const b = document.createElement('colony-button');
  b.setAttribute('variant', variant);
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

function outside(href: string, text: string) {
  const a = el('a', '', text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noreferrer';
  return a;
}

const bold = (text: string) => el('b', '', text);

function step(n: number, title: string, ...body: Node[]) {
  return el(
    'section',
    'card',
    el('div', 'step', el('span', '', String(n)), el('h3', '', title)),
    ...body,
  );
}

/** Built once and updated in place, so a refresh never takes what is being typed. */
class Connect extends HTMLElement {
  #data: AccountData | null = null;
  #context: PageElementContext | null = null;
  #busy = false;
  #waited = false;
  #timer: ReturnType<typeof setInterval> | undefined;

  readonly #message = el('p', 'message');
  readonly #state = el('section', 'card');
  readonly #client = el('input');
  readonly #sign = button('Get a code', 'primary', () => void this.#start());
  readonly #waiting = el('div', 'line');
  readonly #steps: HTMLElement[];

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    this.#message.setAttribute('role', 'status');
    this.#client.setAttribute('aria-label', 'Application (client) ID');
    this.#client.placeholder = 'Application (client) ID';
    this.#client.maxLength = 100;
    this.#client.autocomplete = 'off';
    this.#client.spellcheck = false;
    this.#steps = [
      step(
        1,
        'Register an app at Microsoft',
        el(
          'p',
          '',
          'Microsoft only lets registered apps ask Xbox anything. This is free, and the app is yours alone.',
        ),
        el(
          'ol',
          '',
          el(
            'li',
            '',
            'Open ',
            outside(APPS, 'App registrations at Microsoft Entra'),
            ' and choose ',
            bold('New registration'),
            '. If Microsoft says your account has no directory, create one first (Manage tenants › Create), or register the app with a work account.',
          ),
          el(
            'li',
            '',
            'Any name will do, such as “Colony”. Under supported account types, choose ',
            bold('Personal Microsoft accounts only'),
            '. Leave the redirect URI empty and choose ',
            bold('Register'),
            '.',
          ),
          el(
            'li',
            '',
            'In the app, open ',
            bold('Authentication'),
            ', turn on ',
            bold('Allow public client flows'),
            ' and save.',
          ),
        ),
      ),
      step(
        2,
        'Sign in',
        el(
          'p',
          '',
          'Copy the ',
          bold('Application (client) ID'),
          ' from the app’s overview. Then sign in with the Microsoft account you play with; it can be another one than in step 1.',
        ),
        el('div', 'line', this.#client, this.#sign),
        this.#waiting,
      ),
    ];
    root.append(
      el('style', '', PAGE_CSS),
      el(
        'div',
        'page',
        el('h2', '', 'Xbox account'),
        el(
          'p',
          '',
          'Colony shows which friends of this account are online and what they play. It only reads. Everyone who can see a board with the widget sees them, also on public boards, unless the widget’s settings leave names out.',
        ),
        this.#message,
        this.#state,
        ...this.#steps,
      ),
    );
    this.#message.hidden = this.#state.hidden = this.#waiting.hidden = true;
  }

  set data(v: AccountData | null) {
    this.#data = v;
    if (v?.clientId && !this.#client.value) this.#client.value = v.clientId;
    if (v && this.#waited && !v.pending) {
      this.#waited = false;
      if (v.problem) this.#say(v.problem, true);
      else if (v.gamertag && !v.expired)
        this.#say(`Connected as ${v.gamertag}. Add “Xbox friends” to a board.`);
    }
    if (v?.pending) this.#waited = true;
    this.#draw();
  }
  set context(v: PageElementContext | null) {
    this.#context = v;
    this.#draw();
  }
  connectedCallback() {
    this.#look();
  }
  disconnectedCallback() {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** While a code waits, look more often than the page does by itself. */
  #look() {
    const wanted = this.isConnected && !!this.#data?.pending;
    if (wanted) this.#timer ??= setInterval(() => this.#context?.refresh?.(), LOOK_MS);
    else {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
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
    try {
      return await this.#context.runAction(`xbox.${action}`, null, params);
    } catch (err) {
      this.#say((err as Error).message, true);
      return null;
    } finally {
      this.#busy = false;
      this.#sign.removeAttribute('loading');
    }
  }

  async #start() {
    this.#say('');
    if (await this.#run('connect', { clientId: this.#client.value.trim() || '-' }))
      this.#context?.refresh?.();
  }

  async #disconnect() {
    const r = await this.#run('disconnect', {});
    if (r?.status !== 'ok') return;
    this.#say('Disconnected.');
    this.#context?.refresh?.();
  }

  #draw() {
    this.#look();
    const d = this.#data;
    const admin = !!this.#context?.runAction;
    for (const s of this.#steps) s.hidden = !admin;

    const p = d?.pending ?? null;
    this.#waiting.hidden = !p;
    if (p && this.#waiting.dataset.code !== p.code) {
      this.#waiting.dataset.code = p.code;
      const copy = button('Copy', 'secondary', () => {
        void navigator.clipboard?.writeText(p.code).then(() => {
          copy.textContent = 'Copied';
          setTimeout(() => (copy.textContent = 'Copy'), 2000);
        });
      });
      // The clipboard only exists on https; a click selects the code otherwise.
      copy.hidden = !navigator.clipboard;
      this.#waiting.replaceChildren(
        el('code', '', p.code),
        copy,
        el(
          'p',
          '',
          'Enter this code at ',
          outside(p.url, p.url.replace(/^https:\/\/(www\.)?/, '')),
          ' within 15 minutes, on any device. This page notices when you are done.',
        ),
      );
    }

    this.#state.hidden = !d?.gamertag;
    const key = JSON.stringify([d?.gamertag, d?.expired, admin]);
    if (!d?.gamertag || this.#state.dataset.key === key) return;
    this.#state.dataset.key = key;
    this.#state.replaceChildren(
      el('h3', '', d.expired ? 'Sign in again' : `Connected as ${d.gamertag}`),
      el(
        'p',
        '',
        d.expired
          ? 'Microsoft no longer accepts this sign-in. Your app is still there: do step 2 again.'
          : 'Colony keeps the sign-in alive by itself. It can end when you change your Microsoft password or remove the app from your account.',
      ),
      ...(admin ? [button('Disconnect', 'secondary', () => void this.#disconnect())] : []),
    );
  }
}

export function register() {
  customElements.define('colony-xbox-friends', Friends);
  customElements.define('colony-xbox-connect', Connect);
}
