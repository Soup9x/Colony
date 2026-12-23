import type { ElementContext } from '@colony/sdk';
import type { FriendsData, Offer, Player, Playing, WishlistData } from './backend.ts';

/**
 * Steam's widgets, drawn with design-system tokens; text goes in through textContent. The shell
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
  a { color: inherit; text-decoration: none; }
  a:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; }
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
  a.title:hover, .who a:hover, a.person:hover { text-decoration: underline; }
  .who { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .faces { display: flex; flex: none; }
  .faces .face + .face { margin-inline-start: -7px; }
  .faces .face { box-shadow: 0 0 0 2px var(--colony-color-surface-raised); }
  .who .names { color: var(--soft); }

  .head { display: flex; align-items: center; gap: var(--colony-space-2); color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); flex: none; }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--colony-color-up); flex: none; }
  .people { display: flex; flex-wrap: wrap; gap: var(--colony-space-2) var(--colony-space-3); flex: none; }
  .person { display: flex; align-items: center; gap: var(--colony-space-2); max-width: 100%; min-width: 0; }
  .person.away { color: var(--colony-color-text-muted); }
  .group { display: flex; flex-direction: column; gap: var(--colony-space-2); flex: none; }

  .offers { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 190px), 1fr)); gap: var(--colony-space-3); flex: none; }
  .offer { min-width: 0; display: flex; flex-direction: column; border-radius: var(--colony-radius); overflow: hidden;
    border: 1px solid var(--colony-color-border); background: var(--colony-color-surface-raised);
    transition: border-color var(--colony-motion-fast) var(--colony-ease); }
  .offer:hover { border-color: var(--colony-color-accent); }
  .cover { position: relative; aspect-ratio: 460 / 215; flex: none; overflow: hidden; display: grid; place-items: center; color: var(--soft);
    background: linear-gradient(135deg, color-mix(in srgb, var(--hue) 55%, var(--colony-color-surface-raised)), color-mix(in srgb, var(--hue) 14%, var(--colony-color-surface-raised))); }
  .cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .off { position: absolute; right: var(--colony-space-2); bottom: var(--colony-space-2); padding: 1px var(--colony-space-2); border-radius: var(--colony-radius-sm);
    font-family: var(--colony-font-display); font-weight: var(--colony-weight-bold); font-size: var(--colony-text-md);
    color: var(--colony-color-accent-contrast); background: var(--colony-color-accent); }
  .about { padding: var(--colony-space-2) var(--colony-space-3); display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .about .name { font-weight: var(--colony-weight-medium); }
  .price { display: flex; align-items: baseline; gap: var(--colony-space-2); font-variant-numeric: tabular-nums; min-width: 0; }
  .price b { font-size: var(--colony-text-md); font-weight: var(--colony-weight-bold); }
  .price s { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
  .ends { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
  .ends.soon { color: var(--colony-color-degraded); }

  @container (max-width: 419px) {
    .offers { grid-template-columns: 1fr; gap: var(--colony-space-2); }
    .offer { flex-direction: row; align-items: center; }
    .cover { width: 42%; max-width: 140px; }
    .off { right: var(--colony-space-1); bottom: var(--colony-space-1); font-size: var(--colony-text-xs); padding: 0 var(--colony-space-1); }
    .price { flex-wrap: wrap; column-gap: var(--colony-space-2); row-gap: 0; }
    .about { flex: 1; padding: var(--colony-space-1) var(--colony-space-2); }
  }
  @container (max-width: 240px) {
    .game > .in { max-width: 100%; }
    .cover { width: 36%; }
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

/** From Steam's image servers; gone when it doesn't load, which leaves what is behind it. */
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

function link(href: string | null, cls: string, ...children: Child[]) {
  if (!href) return el('span', cls, ...children);
  const a = el('a', cls, ...children);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noreferrer';
  return a;
}

function face(p: Player) {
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
    if (d.total === null)
      return [
        quiet(
          'Steam doesn’t show your friends',
          'On your Steam profile, open Edit Profile › Privacy Settings and set Friends List to Public.',
        ),
      ];
    const { count, players } = d.online;
    if (!d.games.length && !players.length)
      return [
        quiet(
          'Nobody is playing right now',
          count ? `${plural(count, 'friend')} online.` : 'No friends are online.',
        ),
      ];
    return [
      d.games.length > 0 && el('div', 'games', ...d.games.map((g) => this.#game(g))),
      players.length > 0
        ? el(
            'div',
            'group',
            el(
              'div',
              'head',
              el('span', 'dot'),
              d.games.length
                ? `${count} online, not playing`
                : `Nobody is playing; ${count} online`,
            ),
            el('div', 'people', ...players.map((p) => this.#person(p))),
          )
        : count > 0 && el('p', 'note', `${plural(count, 'more friend')} online.`),
    ];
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
    const title = link(g.url, 'title in', g.game);
    title.title = g.game;
    const only = g.players.length === 1 ? g.players[0]! : null;
    const who = el(
      'div',
      'who in',
      g.players.length > 0 && el('span', 'faces', ...g.players.slice(0, FACES).map((p) => face(p))),
      only
        ? link(only.url, 'names cut', only.name)
        : el('span', 'names cut', names || plural(g.count, 'friend')),
    );
    who.title = names;
    card.append(title, who);
    return card;
  }

  #person(p: Player) {
    const a = link(p.url, `person${p.away ? ' away' : ''}`, face(p), el('span', 'cut', p.name));
    a.title = p.away ? `${p.name} (away)` : p.name;
    return a;
  }
}

class Sales extends Base<WishlistData> {
  protected view(d: WishlistData): Child[] {
    if (!d.total)
      return [
        quiet(
          'Steam shows no wishlist',
          'It is empty, or private: on your Steam profile, open Edit Profile › Privacy Settings and set Game details to Public.',
        ),
      ];
    const less = d.onSale - d.offers.length;
    const looked = d.first ? `the first ${d.first} of ${d.total} games` : plural(d.total, 'game');
    if (!d.offers.length)
      return [
        quiet(
          less ? `Nothing at ${d.minDiscount}% off or more` : 'Nothing is on sale',
          less
            ? `${plural(less, 'game')} on your wishlist ${less === 1 ? 'has' : 'have'} a smaller discount.`
            : `Colony checks ${looked} on your wishlist every half hour.`,
        ),
      ];
    return [
      el('div', 'offers', ...d.offers.map((o) => this.#offer(o))),
      el(
        'p',
        'note',
        `${d.onSale} on sale out of ${looked} on your wishlist${less ? `; ${less} below ${d.minDiscount}% not shown` : ''}.`,
      ),
    ];
  }

  #offer(o: Offer) {
    const cover = el('div', 'cover', gamepad(26));
    cover.style.setProperty('--hue', hue(o.name));
    if (o.art) cover.append(picture(o.art));
    cover.append(el('span', 'off', `-${o.discount}%`));
    const when = o.endsAt && this.relative(o.endsAt);
    const soon = o.endsAt && Date.parse(o.endsAt) - Date.now() < 86_400_000;
    const card = link(
      o.url,
      'offer',
      cover,
      el(
        'div',
        'about',
        el('span', 'name cut', o.name),
        el('span', 'price', el('b', '', o.price), o.was && el('s', '', o.was)),
        when && el('span', `ends cut${soon ? ' soon' : ''}`, `Ends ${when}`),
      ),
    );
    card.title = o.name;
    return card;
  }
}

export function register() {
  customElements.define('colony-steam-friends', Friends);
  customElements.define('colony-steam-wishlist', Sales);
}
