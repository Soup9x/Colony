import type { AttentionEntry, WidgetElementContext } from '@colony/sdk';
import type { HideFor, ListData } from './hidden.ts';

/**
 * Needs attention in the browser: a headline that answers "does anything need me?" at a
 * glance, and below it one line per problem. Built from design-system elements and tokens;
 * text goes in through textContent.
 */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function icon(name: string, size: number) {
  const i = document.createElement('colony-icon');
  i.setAttribute('name', name);
  i.setAttribute('size', String(size));
  return i;
}

/** Glyphs by who found it (the start of the key), else by severity. */
const GLYPHS: [prefix: string, glyph: string][] = [
  ['docker:', 'box'],
  ['hosts:', 'hard-drive'],
  ['pulse:', 'activity'],
  ['apps:', 'external'],
  ['stratum:', 'network'],
  ['unifi:', 'wifi'],
  ['status:agent:', 'server'],
  ['status:integration:', 'link'],
  ['status:module:', 'layers'],
  ['status:backup', 'history'],
  ['status:ups:', 'battery'],
  ['alert:', 'bell'],
];
const glyphOf = (i: AttentionEntry) =>
  GLYPHS.find(([p]) => i.key.startsWith(p))?.[1] ??
  (/disk|pool|drive/.test(i.key) ? 'hard-drive' : 'alert');

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const HIDE: [HideFor, string][] = [
  ['day', 'For a day'],
  ['fixed', "Until it's fixed"],
  ['always', 'Always'],
];

const CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm); --tone: var(--colony-color-up); }
  .box { height: 100%; box-sizing: border-box; display: flex; flex-direction: column; overflow: hidden; border-radius: inherit;
    background: radial-gradient(120% 90% at 0% 0%, color-mix(in srgb, var(--tone) 16%, transparent), transparent 62%); }
  .critical { --tone: var(--colony-color-down); }
  .warning { --tone: var(--colony-color-degraded); }
  .unsure { --tone: var(--colony-color-unknown); }

  .head { flex: none; display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0;
    padding: var(--colony-space-3) var(--colony-space-4); }
  .mark { flex: none; width: 40px; height: 40px; display: grid; place-items: center; border-radius: 50%; color: var(--tone);
    background: color-mix(in srgb, var(--tone) 16%, transparent); box-shadow: 0 0 0 1px color-mix(in srgb, var(--tone) 34%, transparent);
    font-family: var(--colony-font-display); font-size: var(--colony-text-xl); font-weight: var(--colony-weight-bold); line-height: 1;
    font-variant-numeric: tabular-nums; }
  .words { min-width: 0; flex: 1; }
  .big { margin: 0; font-family: var(--colony-font-display); font-size: var(--colony-text-lg); font-weight: var(--colony-weight-bold); line-height: 1.25; }
  .sub { margin: 0; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
  .title { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; line-height: 1.35; }
  .big, .sub, .detail { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .calm .head { flex: 1; flex-direction: column; justify-content: center; text-align: center; }
  .calm .words { flex: none; max-width: 100%; }
  .calm .mark { width: 64px; height: 64px; }
  .calm .big { font-size: var(--colony-text-xl); }
  .calm .sub { white-space: normal; }
  .low .head { flex: 1; flex-direction: row; justify-content: flex-start; text-align: left; padding-block: 0; }
  .low .mark { width: 40px; height: 40px; }
  .low .big { font-size: var(--colony-text-lg); }
  .low .sub { white-space: nowrap; }
  .low .words { flex: 1; }

  .list { flex: 1; min-height: 0; overflow-y: auto; list-style: none; margin: 0; padding: 0 var(--colony-space-3) var(--colony-space-3);
    display: grid; gap: var(--colony-space-2); align-content: start; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); }
  .item { min-width: 0; border-radius: var(--colony-radius); border: 1px solid color-mix(in srgb, var(--tone) 26%, var(--colony-color-border));
    background: linear-gradient(90deg, color-mix(in srgb, var(--tone) 12%, transparent), transparent 55%), var(--colony-color-surface-raised); }
  .row { display: flex; align-items: center; min-width: 0; }
  .open { flex: 1; min-width: 0; display: flex; align-items: center; gap: var(--colony-space-3); color: inherit; text-decoration: none;
    padding: var(--colony-space-2) var(--colony-space-3); border-radius: inherit; }
  a.open:hover .title { color: var(--colony-color-accent-text); }
  .glyph { flex: none; width: 30px; height: 30px; display: grid; place-items: center; border-radius: var(--colony-radius-sm); color: var(--tone);
    background: color-mix(in srgb, var(--tone) 16%, transparent); }
  .main { flex: 1; min-width: 0; }
  .title { font-weight: var(--colony-weight-medium); }
  .detail { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); display: block; }
  .when { flex: none; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); white-space: nowrap; }

  button { all: unset; box-sizing: border-box; cursor: pointer; }
  .hide { flex: none; width: 28px; height: 28px; margin-right: var(--colony-space-2); display: grid; place-items: center; border-radius: var(--colony-radius-sm);
    color: var(--colony-color-text-faint); transition: opacity var(--colony-motion-fast) var(--colony-ease); }
  .hide:hover, .hide[aria-expanded='true'] { color: var(--colony-color-text); }
  @media (hover: hover) {
    /* Over the end of the line, so that an unseen button takes no room. */
    .row { position: relative; }
    .hide { opacity: 0; position: absolute; right: 0; background: var(--colony-color-surface-raised); }
    .item:hover .when, .item:focus-within .when { visibility: hidden; }
    .item:hover .hide, .hide:focus-visible, .hide[aria-expanded='true'] { opacity: 1; }
  }
  a:focus-visible, button:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 1px; }
  .choices { display: flex; flex-wrap: wrap; align-items: center; gap: var(--colony-space-1) var(--colony-space-2); font-size: var(--colony-text-xs);
    color: var(--colony-color-text-muted); padding: 0 var(--colony-space-3) var(--colony-space-2); }
  .chip { padding: 2px var(--colony-space-2); border-radius: var(--colony-radius-pill); border: 1px solid var(--colony-color-border);
    color: var(--colony-color-text); font-size: var(--colony-text-xs); white-space: nowrap; }
  .chip:hover { border-color: var(--colony-color-text-faint); }
  .busy { opacity: 0.55; pointer-events: none; }

  .foot { flex: none; padding: 0 var(--colony-space-4) var(--colony-space-2); display: flex; flex-wrap: wrap; gap: 0 var(--colony-space-3);
    color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
  .calm .foot { justify-content: center; }
  .link:hover { color: var(--colony-color-text); text-decoration: underline; }
  .box { container-type: inline-size; }
  @container (max-width: 260px) { .when, .glyph { display: none; } }
  .off .title { color: var(--colony-color-text-muted); font-weight: var(--colony-weight-normal); }
  .error { color: var(--colony-color-down); }
`;

class List extends HTMLElement {
  #data: ListData | null = null;
  #context: WidgetElementContext | null = null;
  #size = '4x3';
  #queued = false;
  /** The line whose "hide" choices are open. */
  #open: string | null = null;
  #showHidden = false;
  #busy = false;
  #error: string | null = null;
  readonly #root = this.attachShadow({ mode: 'open' });

  get data() {
    return this.#data;
  }
  set data(v: ListData | null) {
    this.#data = v;
    this.#queue();
  }
  get context() {
    return this.#context;
  }
  set context(v: WidgetElementContext | null) {
    this.#context = v;
    this.#queue();
  }
  get size() {
    return this.#size;
  }
  set size(v: string) {
    this.#size = v || '4x3';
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
      this.#render();
    });
  }

  #render() {
    const style = el('style');
    style.textContent = CSS;
    // New data redraws the list: keep the reader's place and the keyboard's.
    const top = this.#root.querySelector('.list')?.scrollTop ?? 0;
    const focus = (this.#root.activeElement as HTMLElement | null)?.dataset.id;
    this.#root.replaceChildren(style, ...(this.#data ? [this.#view(this.#data)] : []));
    const list = this.#root.querySelector('.list');
    if (list) list.scrollTop = top;
    if (focus)
      [...this.#root.querySelectorAll<HTMLElement>('[data-id]')]
        .find((e) => e.dataset.id === focus)
        ?.focus({ preventScroll: true });
  }

  #view(d: ListData) {
    const [w = 4, h = 3] = this.#size.split('x').map(Number);
    const total = d.items.length + d.more;
    const critical = d.items.filter((i) => i.severity === 'critical').length;
    const tone = critical ? 'critical' : total ? 'warning' : d.unchecked.length ? 'unsure' : 'good';
    const list = this.#showHidden && d.hidden.length && h > 1 ? this.#hidden(d) : null;
    const box = el('div', `box ${tone}`);
    box.classList.toggle('calm', !total && !list);
    box.classList.toggle('low', h <= 1);

    const head = el('div', 'head');
    const mark = el('div', 'mark');
    if (total) mark.textContent = total > 99 ? '99+' : String(total);
    else mark.append(icon(d.unchecked.length ? 'info' : 'check', h > 1 && !list ? 34 : 22));
    mark.setAttribute('aria-hidden', 'true');
    const words = el('div', 'words');
    const big = el(
      'h3',
      'big',
      total
        ? w <= 2
          ? plural(total, 'problem')
          : `${plural(total, 'thing')} ${total === 1 ? 'needs' : 'need'} attention`
        : d.unchecked.length
          ? 'Nothing found so far'
          : 'All good',
    );
    const missing = d.unchecked.length ? `Couldn't check ${d.unchecked.join(', ')}` : '';
    const warnings = total - critical;
    let sub: string;
    if (total && h <= 1) sub = d.items[0]?.title ?? '';
    else if (total)
      sub = [
        critical ? `${critical} not working` : '',
        warnings ? plural(warnings, 'warning') : '',
        missing,
      ]
        .filter(Boolean)
        .join(' · ');
    else
      sub =
        missing ||
        (d.watching
          ? h <= 1
            ? `Watching ${plural(d.watching, 'thing')}`
            : `Nothing needs you. Colony is watching ${plural(d.watching, 'thing')}.`
          : 'Nothing needs you right now.');
    const line = el('p', 'sub', sub);
    line.title = [sub, missing].filter(Boolean).join('\n');
    words.append(big, line);
    head.append(mark, words);
    box.append(head);
    if (h <= 1) return box;

    if (list) box.append(list);
    else if (total) {
      const ul = el('ul', 'list');
      ul.append(...d.items.map((i) => this.#item(i)));
      box.append(ul);
    }
    const foot = this.#foot(d, Boolean(list));
    if (foot.childNodes.length) box.append(foot);
    return box;
  }

  /** Where a line leads for this reader: Admin only for admins, Colony only when signed in. */
  #href(i: AttentionEntry) {
    const c = this.#context;
    if (!i.href || (i.href.startsWith('/') && !c?.load)) return null;
    return i.href.startsWith('/admin') && !c?.runAction ? null : i.href;
  }

  #item(i: AttentionEntry) {
    const li = el('li', `item ${i.severity}`);
    const row = el('div', 'row');
    const href = this.#href(i);
    const open = href ? el('a', 'open') : el('div', 'open');
    if (href && open instanceof HTMLAnchorElement) {
      open.href = href;
      open.dataset.id = `open ${i.key}`;
      if (href.startsWith('/'))
        open.addEventListener('click', (e) => {
          if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          this.#context?.navigate(href);
        });
      else {
        open.target = '_blank';
        open.rel = 'noopener noreferrer';
      }
    }
    const glyph = el('span', 'glyph');
    glyph.append(icon(glyphOf(i), 18));
    const main = el('span', 'main');
    main.append(
      el('span', 'title', i.title),
      el('span', 'detail', [i.source, i.detail].filter(Boolean).join(' · ')),
    );
    open.append(glyph, main);
    if (i.since && this.#context)
      open.append(el('span', 'when', this.#context.format.relative(i.since)));
    open.title = [i.title, i.detail].filter(Boolean).join('\n');
    row.append(open);
    li.append(row);

    if (this.#context?.runAction) {
      const expanded = this.#open === i.key;
      const b = el('button', 'hide');
      b.type = 'button';
      b.dataset.id = `hide ${i.key}`;
      b.title = 'Hide this';
      b.setAttribute('aria-label', `Hide: ${i.title}`);
      b.setAttribute('aria-expanded', String(expanded));
      b.append(icon('eye-off', 16));
      b.addEventListener('click', () => {
        this.#open = expanded ? null : i.key;
        this.#error = null;
        this.#queue();
      });
      row.append(b);
      if (expanded) {
        const choices = el('div', `choices${this.#busy ? ' busy' : ''}`);
        choices.append(el('span', '', 'Hide:'));
        for (const [value, label] of HIDE)
          choices.append(
            this.#button('chip', label, `${value} ${i.key}`, () =>
              this.#run('hide', { key: i.key, for: value }),
            ),
          );
        if (this.#error) choices.append(el('span', 'error', this.#error));
        li.append(choices);
      }
    }
    return li;
  }

  #hidden(d: ListData) {
    const ul = el('ul', 'list');
    for (const x of d.hidden) {
      const li = el('li', 'item unsure off');
      const row = el('div', 'row');
      const open = el('div', 'open');
      const main = el('span', 'main');
      const how =
        x.for === 'always'
          ? 'Always hidden'
          : x.for === 'fixed'
            ? "Hidden until it's fixed"
            : `Hidden, back ${x.until && this.#context ? this.#context.format.relative(x.until) : 'within a day'}`;
      main.append(
        el('span', 'title', x.title),
        el('span', 'detail', x.now ? how : `${how} · not a problem now`),
      );
      open.title = x.title;
      open.append(main);
      if (this.#context?.runAction)
        open.append(
          this.#button('chip', 'Show again', `show ${x.key}`, () =>
            this.#run('show', { key: x.key }),
          ),
        );
      row.append(open);
      li.append(row);
      ul.append(li);
    }
    if (this.#busy) ul.classList.add('busy');
    return ul;
  }

  #foot(d: ListData, showing: boolean) {
    const foot = el('div', 'foot');
    if (d.more && !showing) foot.append(el('span', '', `${d.more} more not shown`));
    if (d.hidden.length)
      foot.append(
        this.#button(
          'link',
          showing ? 'Back to the list' : `${d.hidden.length} hidden`,
          'foot',
          () => {
            this.#showHidden = !showing;
            this.#queue();
          },
        ),
      );
    return foot;
  }

  #button(cls: string, text: string, id: string, fn: () => void) {
    const b = el('button', cls, text);
    b.type = 'button';
    b.dataset.id = id;
    b.addEventListener('click', fn);
    return b;
  }

  /** The widget's data comes anew after every action of its module. */
  async #run(action: 'hide' | 'show', params: Record<string, string>) {
    if (this.#busy || !this.#context?.runAction) return;
    this.#busy = true;
    this.#error = null;
    this.#queue();
    try {
      await this.#context.runAction(`attention.${action}`, null, params);
      if (action === 'hide') this.#open = null;
    } catch (e) {
      this.#error = (e as Error).message;
    }
    this.#busy = false;
    this.#queue();
  }
}

if (!customElements.get('colony-attention-list'))
  customElements.define('colony-attention-list', List);
