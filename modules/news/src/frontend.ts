import type { ElementContext } from '@colony/sdk';
import type { NewsData, NewsItem, NewsSite } from './backend.ts';

/**
 * The headlines, as cards with pictures or as a compact list, drawn with design-system tokens.
 * Text goes in through textContent. The shell draws the error and stale states around it.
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

const CSS = `
  :host { display: block; height: 100%; container-type: size; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  * { box-sizing: border-box; }
  p { margin: 0; }
  .pad { height: 100%; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3); overflow-y: auto;
    display: flex; flex-direction: column; gap: var(--colony-space-3); }
  a { color: inherit; text-decoration: none; }
  a:focus-visible, button:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; }
  .note { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); flex: none; overflow-wrap: anywhere; }
  .note b { color: var(--colony-color-degraded); font-weight: var(--colony-weight-medium); }
  .quiet { margin: auto; text-align: center; display: flex; flex-direction: column; gap: var(--colony-space-2); max-width: 32em; }
  .quiet b { font-family: var(--colony-font-display); font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .quiet span { color: var(--colony-color-text-muted); overflow-wrap: anywhere; }

  .sites { display: flex; flex-wrap: wrap; gap: var(--colony-space-1); flex: none; }
  .sites button { font: inherit; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); cursor: pointer;
    display: inline-flex; align-items: center; gap: 6px; max-width: 16em; padding: 3px var(--colony-space-2);
    border: 1px solid var(--colony-color-border); border-radius: 999px; background: transparent; }
  .sites button:hover { color: var(--colony-color-text); }
  .sites button[aria-pressed='true'] { color: var(--colony-color-text); border-color: var(--colony-color-accent);
    background: color-mix(in srgb, var(--colony-color-accent) 16%, transparent); }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--hue); flex: none; }
  .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }

  .stories { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 210px), 1fr)); gap: var(--colony-space-3); flex: none; }
  .story { position: relative; min-width: 0; display: flex; flex-direction: column; overflow: hidden; border-radius: var(--colony-radius);
    border: 1px solid var(--colony-color-border); background: var(--colony-color-surface-raised);
    transition: border-color var(--colony-motion-fast) var(--colony-ease); }
  a.story:hover { border-color: var(--colony-color-accent); }
  .pic { flex: none; aspect-ratio: 16 / 9; overflow: hidden; background: color-mix(in srgb, var(--hue) 25%, var(--colony-color-surface-raised)); }
  .pic img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .text { padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3); min-width: 0; display: flex; flex-direction: column; gap: var(--colony-space-1); }
  .from { display: flex; align-items: center; gap: 6px; min-width: 0; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
  .from time { flex: none; }
  .from time::before { content: '·'; margin-inline-end: 6px; }
  .title, .sum { display: -webkit-box; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  .title { font-weight: var(--colony-weight-medium); line-height: 1.35; -webkit-line-clamp: 3; }
  .sum { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); line-height: 1.45; -webkit-line-clamp: 2; }

  /* Without a picture the words get the room. */
  .plain { border-color: color-mix(in srgb, var(--hue) 35%, var(--colony-color-border));
    background: linear-gradient(150deg, color-mix(in srgb, var(--hue) 20%, var(--colony-color-surface-raised)), var(--colony-color-surface-raised) 75%); }
  .cards .plain .text { padding-top: var(--colony-space-3); gap: var(--colony-space-2); }
  .cards .plain .title { font-family: var(--colony-font-display); font-size: var(--colony-text-md); -webkit-line-clamp: 5; }
  .cards .plain .sum { -webkit-line-clamp: 5; }

  /* The newest story with a picture leads: across two columns, or filling a low widget. */
  @container (min-width: 560px) {
    .cards .lead { grid-column: span 2; min-height: 230px; }
  }
  @container (max-height: 330px) {
    .sites { display: none; }
    .cards .lead { min-height: calc(100cqh - var(--colony-space-2) - var(--colony-space-3)); }
  }
  @container (min-width: 560px) or (max-height: 330px) {
    .cards .lead { justify-content: flex-end; }
    .lead .pic { position: absolute; inset: 0; aspect-ratio: auto; }
    .lead .text { position: relative; padding-top: 36px;
      background: linear-gradient(0deg, var(--colony-color-surface-raised), color-mix(in srgb, var(--colony-color-surface-raised) 88%, transparent) calc(100% - 36px), transparent); }
    .lead .from { color: var(--colony-color-text); }
    .lead .title { font-family: var(--colony-font-display); font-size: var(--colony-text-md); font-weight: var(--colony-weight-bold); line-height: 1.25; }
    .lead .sum { color: var(--colony-color-text); }
  }
  @container (min-width: 560px) {
    .lead .title { font-size: var(--colony-text-lg); }
  }

  /* Compact list, and cards where there is only room for one column. */
  .list { grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr)); gap: 0 var(--colony-space-4); }
  .list .story, .list .plain { flex-direction: row-reverse; align-items: center; gap: var(--colony-space-3); padding: var(--colony-space-2) 0;
    border: 0; border-bottom: 1px solid var(--colony-color-border); border-radius: 0; background: none; }
  .list .text { flex: 1; padding: 0; }
  .list .title { -webkit-line-clamp: 2; }
  .list .sum { -webkit-line-clamp: 1; }
  .list a.story:hover .title { color: var(--colony-color-accent); }
  .list .pic { width: 84px; aspect-ratio: 3 / 2; border-radius: var(--colony-radius-sm); }
  @container (max-width: 459px) {
    .cards { gap: var(--colony-space-2); }
    .cards .story:not(.lead, .plain) { flex-direction: row-reverse; align-items: center; }
    .cards .story:not(.lead, .plain) .pic { width: 34%; align-self: stretch; aspect-ratio: auto; }
    .cards .story:not(.lead, .plain) .text { flex: 1; padding: var(--colony-space-2) var(--colony-space-3); }
    .cards .story:not(.lead, .plain) .sum { display: none; }
    .cards .plain .title { font-size: var(--colony-text-sm); font-family: inherit; }
    .cards .plain .sum { -webkit-line-clamp: 2; }
  }
  @container (max-width: 240px) {
    .list .pic { width: 60px; }
    .sum { display: none; }
  }
`;

/** A color of its own for each site, far from those of its neighbours in the settings. */
const hue = (site: number) => `hsl(${Math.round(210 + site * 137.5) % 360} 60% 52%)`;

const quiet = (title: string, text: string) =>
  el('div', 'quiet', el('b', '', title), el('span', '', text));

class Headlines extends HTMLElement {
  #data: NewsData | null = null;
  #options: Record<string, unknown> = {};
  #context: ElementContext | null = null;
  /** The site chosen above the headlines, by name; null for all. */
  #only: string | null = null;
  #queued = false;
  readonly #root = this.attachShadow({ mode: 'open' });

  get data() {
    return this.#data;
  }
  set data(v: NewsData | null) {
    this.#data = v;
    this.#queue();
  }
  get options() {
    return this.#options;
  }
  set options(v: Record<string, unknown>) {
    this.#options = v ?? {};
    this.#queue();
  }
  get context() {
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
      // Keep the place in the list, and the keyboard's, over a refresh.
      const scroll = this.#root.querySelector('.pad')?.scrollTop ?? 0;
      const focused = this.#focusables().indexOf(this.#root.activeElement as HTMLElement);
      this.#root.replaceChildren(
        el('style', '', CSS),
        ...(this.#data ? [el('div', 'pad', ...this.#view(this.#data))] : []),
      );
      const pad = this.#root.querySelector('.pad');
      if (pad && scroll) pad.scrollTop = scroll;
      if (focused >= 0) this.#focusables()[focused]?.focus({ preventScroll: true });
    });
  }

  #focusables() {
    return [...this.#root.querySelectorAll<HTMLElement>('button, a')];
  }

  #view(d: NewsData): Child[] {
    if (!d.sites.length)
      return [
        quiet(
          'No sites yet',
          'Enter the addresses of your news sites and blogs in this widget’s settings, one per line.',
        ),
      ];
    const problems = d.sites
      .filter((s) => s.problem)
      .map((s) => el('p', 'note', el('b', '', s.name), ` ${s.problem!}`));
    const pending = d.sites.filter((s) => s.pending).length;
    const reading = pending > 0 && el('p', 'note', 'Still reading the other sites…');
    if (!d.items.length) {
      if (pending) return [quiet('Reading your sites…', 'The headlines appear here shortly.')];
      return [
        problems.length < d.sites.length &&
          quiet(
            'No headlines',
            d.hidden ? 'The words you hide leave none over.' : 'These sites have none right now.',
          ),
        ...problems,
      ];
    }
    const names = [...new Set(d.items.map((i) => d.sites[i.site]!.name))];
    if (this.#only !== null && !names.includes(this.#only)) this.#only = null;
    const items = d.items.filter((i) => !this.#only || d.sites[i.site]!.name === this.#only);
    const cards = this.#options.layout !== 'list';
    const lead = cards ? items.findIndex((i) => i.image) : -1;
    // Only when it is among the newest: an old picture shouldn't lead.
    const ordered =
      lead > 0 && lead < 4 ? [items[lead]!, ...items.filter((_, n) => n !== lead)] : items;
    return [
      names.length > 1 && this.#sites(d.sites, names),
      el(
        'div',
        `stories ${cards ? 'cards' : 'list'}`,
        ...ordered.map((i, n) =>
          this.#story(i, d.sites[i.site]!.name, lead >= 0 && lead < 4 && n === 0),
        ),
      ),
      reading,
      ...problems,
    ];
  }

  #sites(sites: NewsSite[], names: string[]) {
    const button = (label: string, value: string | null, site: number | null) => {
      const b = el('button', '', value !== null && el('span', 'dot'), el('span', 'cut', label));
      b.type = 'button';
      if (site !== null) b.style.setProperty('--hue', hue(site));
      b.setAttribute('aria-pressed', String(this.#only === value));
      b.addEventListener('click', () => {
        this.#only = value;
        this.#queue();
      });
      return b;
    };
    const row = el(
      'div',
      'sites',
      button('All', null, null),
      ...names.map((n) =>
        button(
          n,
          n,
          sites.findIndex((s) => s.name === n),
        ),
      ),
    );
    row.setAttribute('role', 'group');
    row.setAttribute('aria-label', 'Show one site');
    return row;
  }

  #story(i: NewsItem, site: string, lead: boolean) {
    const when = i.date && this.#context?.format.relative(i.date);
    const time = when ? el('time', '', when) : null;
    const title = el('span', 'title', i.title);
    title.dir = 'auto';
    const sum =
      this.#options.summaries !== false && i.summary ? el('span', 'sum', i.summary) : null;
    if (sum) sum.dir = 'auto';
    const text = el(
      'div',
      'text',
      el('div', 'from', el('span', 'dot'), el('span', 'cut', site), time),
      title,
      sum,
    );
    const card = i.link ? el('a', 'story') : el('div', 'story');
    if (card instanceof HTMLAnchorElement) {
      card.href = i.link!;
      card.target = '_blank';
      card.rel = 'noopener noreferrer';
    }
    card.title = i.title;
    card.style.setProperty('--hue', hue(i.site));
    if (i.image) {
      const img = el('img');
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      const pic = el('div', 'pic', img);
      img.addEventListener('error', () => {
        pic.remove();
        card.classList.remove('lead');
        card.classList.add('plain');
      });
      img.src = i.image;
      card.append(pic);
      if (lead) card.classList.add('lead');
    } else card.classList.add('plain');
    card.append(text);
    return card;
  }
}

export function register() {
  customElements.define('colony-news-headlines', Headlines);
}
