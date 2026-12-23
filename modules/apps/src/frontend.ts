import type { PageElementContext, WidgetElementContext } from '@colony/sdk';
import type { TileData } from './backend.ts';
import { parseHomarr, parseList, type ImportPlan } from './importer.ts';

/**
 * Apps in the browser: the tile (<colony-apps-tile>) and the "Add apps" page
 * (<colony-apps-add>). Everything is built from design-system elements and tokens, with text
 * set through textContent.
 */

interface TileOptions {
  name?: string;
  url?: string;
  icon?: string;
  description?: string;
  open?: 'tab' | 'same' | 'frame';
  status?: boolean;
  ping?: boolean;
}

/** An icon reference as an image URL (the same rules as the shell's icon picker). */
export function iconSrc(ref: string | undefined): string | null {
  if (!ref) return null;
  const m = /^(di|sh|si):([a-z0-9][a-z0-9._-]*\.(?:svg|png|webp))$/.exec(ref);
  if (m) return `/icons/${m[1]}/${m[2]}`;
  if (/^\/uploads\/[0-9a-f]{64}\.(png|jpe?g|webp|gif)$/.test(ref)) return ref;
  if (/^https?:\/\//i.test(ref)) return ref;
  return null;
}

/** The address shown when hovering a tile, without a password that may be in it. */
export function shownAddress(url: string): string {
  try {
    const u = new URL(url);
    if (!u.username && !u.password) return url;
    u.username = '';
    u.password = '';
    return u.href;
  } catch {
    return url;
  }
}

/** A design-system button (the real <button> is in its shadow root). */
function button(text: string) {
  const b = document.createElement('colony-button');
  b.textContent = text;
  return b;
}

const STATE_LABEL: Record<string, string> = {
  up: 'Up',
  down: 'Down',
  degraded: 'Degraded',
  unknown: 'Checking…',
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

const TILE_CSS = `
  :host { display: block; height: 100%; }
  a { display: flex; align-items: center; gap: var(--colony-space-3); height: 100%;
    box-sizing: border-box; padding: var(--colony-space-3); color: var(--colony-color-text);
    text-decoration: none; border-radius: inherit; position: relative; }
  a:hover .name { color: var(--colony-color-accent); }
  a:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: -2px; }
  .icon { width: var(--icon, 36px); height: var(--icon, 36px); flex: none; object-fit: contain; }
  .letter { width: 36px; height: 36px; flex: none; display: grid; place-items: center;
    border-radius: var(--colony-radius); background: var(--colony-color-surface-raised);
    font-weight: var(--colony-weight-bold); font-size: var(--colony-text-lg); }
  .text { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .name { font-weight: var(--colony-weight-medium); overflow: hidden; text-overflow: ellipsis;
    white-space: nowrap; transition: color var(--colony-motion-fast) var(--colony-ease); }
  .sub { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .meta { display: flex; gap: var(--colony-space-2); align-items: center;
    color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
  colony-status { position: absolute; top: var(--colony-space-2); right: var(--colony-space-2); }
  :host([data-shape='square']) a { flex-direction: column; justify-content: center;
    text-align: center; gap: var(--colony-space-2); }
  :host([data-shape='square']) .text { align-items: center; max-width: 100%; }
  :host([data-shape='square']) .sub { display: none; }
  :host([data-shape='square']) .icon { --icon: 40px; }
  :host([data-shape='tall']) a { flex-direction: column; justify-content: center; text-align: center; }
  :host([data-shape='tall']) .text { align-items: center; }
`;

export class AppTile extends HTMLElement {
  #options: TileOptions = {};
  #data: TileData | null = null;
  #size = '2x1';
  context: WidgetElementContext | null = null;
  readonly #root = this.attachShadow({ mode: 'open' });

  set options(v: TileOptions) {
    this.#options = v ?? {};
    this.render();
  }
  set data(v: TileData | null) {
    this.#data = v;
    this.render();
  }
  set size(v: string) {
    this.#size = v || '2x1';
    this.render();
  }

  connectedCallback() {
    this.render();
  }

  private open(e: MouseEvent) {
    const { url, open = 'tab' } = this.#options;
    if (!url || open !== 'frame' || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    openFrame(this.#options.name ?? url, url);
  }

  render() {
    const o = this.#options;
    const [w = 2, h = 1] = this.#size.split('x').map(Number);
    this.dataset.shape = w === 1 && h === 1 ? 'square' : h > w ? 'tall' : 'wide';
    const style = el('style');
    style.textContent = TILE_CSS;
    const a = el('a');
    a.href = o.url ?? '#';
    if (o.url) a.title = shownAddress(o.url);
    if ((o.open ?? 'tab') === 'tab') {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
    a.addEventListener('click', (e) => this.open(e));

    const src = iconSrc(o.icon);
    if (src) {
      const img = el('img', 'icon');
      img.src = src;
      img.alt = '';
      img.loading = 'lazy';
      img.addEventListener('error', () => img.replaceWith(letter()));
      a.append(img);
    } else a.append(letter());
    function letter() {
      return el('span', 'letter', (o.name ?? '?').charAt(0).toUpperCase());
    }

    const text = el('span', 'text');
    text.append(el('span', 'name', o.name ?? ''));
    const d = this.#data;
    const sub = o.description || d?.device?.name || d?.integration?.name;
    if (sub && w * h > 1) text.append(el('span', 'sub', sub));
    const c = d?.check;
    if (o.ping && c?.state === 'up' && (c.connectMs ?? c.responseMs) !== null) {
      const meta = el('span', 'meta');
      meta.append(el('span', '', `${c.connectMs ?? c.responseMs} ms`));
      text.append(meta);
    }
    a.append(text);

    // Status: the check, else a linked integration's health.
    const state = c ? c.state : d?.integration?.state;
    if (o.status !== false && state) {
      const dot = document.createElement('colony-status');
      dot.setAttribute('state', state);
      const reason = c?.reason ?? d?.integration?.reason;
      if (reason) dot.setAttribute('reason', reason);
      a.append(dot);
    }
    const label = [o.name, state ? (STATE_LABEL[state] ?? state) : '', o.description]
      .filter(Boolean)
      .join(', ');
    a.setAttribute('aria-label', label);
    this.#root.replaceChildren(style, a);
  }
}

/** "A window inside Colony": the app in a large dialog, sandboxed. */
function openFrame(title: string, url: string) {
  const modal = document.createElement('colony-modal');
  modal.setAttribute('heading', title);
  modal.setAttribute('width', 'min(1400px, 96vw)');
  const frame = document.createElement('iframe');
  frame.src = url;
  frame.title = title;
  frame.setAttribute(
    'sandbox',
    'allow-scripts allow-same-origin allow-forms allow-popups allow-downloads',
  );
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.style.cssText = 'width:100%;height:75vh;border:0;border-radius:var(--colony-radius)';
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = 'Open in a new tab';
  link.slot = 'footer';
  modal.append(frame, link);
  modal.addEventListener('colony-close', () => modal.remove());
  document.body.append(modal);
  modal.setAttribute('open', '');
}

// ---- "Add apps" page ---------------------------------------------------------------------

const PAGE_CSS = `
  :host { display: block; }
  h1 { margin: 0 0 var(--colony-space-2); font-size: var(--colony-text-xl); }
  p { color: var(--colony-color-text-muted); margin: 0 0 var(--colony-space-3); }
  .grid { display: grid; gap: var(--colony-space-4); grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); }
  label { display: block; font-size: var(--colony-text-sm); margin: var(--colony-space-3) 0 var(--colony-space-1); }
  textarea, input, select { width: 100%; box-sizing: border-box; font: inherit; color: var(--colony-color-text);
    background: var(--colony-color-surface); border: 1px solid var(--colony-color-border);
    border-radius: var(--colony-radius-sm); padding: var(--colony-space-2); }
  textarea { min-height: 180px; font-family: var(--colony-font-mono); font-size: var(--colony-text-sm); }
  .row { display: flex; gap: var(--colony-space-2); align-items: center; margin-top: var(--colony-space-3); flex-wrap: wrap; }
  .result { margin-top: var(--colony-space-3); font-size: var(--colony-text-sm); }
  .result.ok { color: var(--colony-color-up); }
  .result.error { color: var(--colony-color-down); }
  ul { margin: var(--colony-space-2) 0 0; padding-left: var(--colony-space-5); color: var(--colony-color-text-muted); font-size: var(--colony-text-sm); }
`;

export class AddAppsPage extends HTMLElement {
  #context: PageElementContext | null = null;
  readonly #root = this.attachShadow({ mode: 'open' });

  set context(v: PageElementContext) {
    const first = !this.#context;
    this.#context = v;
    if (first) void this.render();
  }

  private async render() {
    const ctx = this.#context;
    const style = el('style');
    style.textContent = PAGE_CSS;
    const wrap = el('div');
    wrap.append(el('h1', '', 'Add apps'));
    if (!ctx?.boards) {
      wrap.append(el('p', '', 'Only an admin can add apps to boards.'));
      this.#root.replaceChildren(style, wrap);
      return;
    }
    const boards = await ctx.boards.list();
    const installed = new Set((await ctx.boards.widgetTypes()).map((w) => w.key));
    const boardSelect = (id: string) => {
      const s = el('select');
      s.id = id;
      for (const b of boards) {
        const o = el('option', '', b.name);
        o.value = String(b.id);
        if (b.isDefault) o.selected = true;
        s.append(o);
      }
      return s;
    };

    wrap.append(
      el(
        'p',
        '',
        'Paste a list of apps, or import a Homarr configuration. Tiles go below what is on the board; arrange them afterwards in the editor.',
      ),
    );
    const grid = el('div', 'grid');

    // Bulk add
    const bulk = document.createElement('colony-card');
    bulk.setAttribute('heading', 'A list of apps');
    const listHelp = el(
      'p',
      '',
      'One per line: Name | address | icon | description. Only the address is needed.',
    );
    const listLabel = el('label', '', 'Apps');
    const list = el('textarea');
    list.id = 'apps-list';
    listLabel.htmlFor = list.id;
    list.placeholder =
      'Sonarr | http://192.168.1.10:8989 | di:sonarr.svg\nhttps://jellyfin.example.com';
    const sectionLabel = el('label', '', 'In a new section (optional)');
    const section = el('input');
    section.id = 'apps-section';
    sectionLabel.htmlFor = section.id;
    section.maxLength = 100;
    const boardLabel = el('label', '', 'Board');
    const bulkBoard = boardSelect('apps-board');
    boardLabel.htmlFor = bulkBoard.id;
    const bulkResult = el('div', 'result');
    bulkResult.setAttribute('role', 'status');
    const addBtn = button('Add apps');
    addBtn.setAttribute('variant', 'primary');
    addBtn.addEventListener(
      'click',
      () => void this.apply(parseList(list.value, section.value), bulkBoard.value, bulkResult),
    );
    const bulkRow = el('div', 'row');
    bulkRow.append(addBtn);
    bulk.append(
      listHelp,
      listLabel,
      list,
      sectionLabel,
      section,
      boardLabel,
      bulkBoard,
      bulkRow,
      bulkResult,
    );

    // Homarr import
    const homarr = document.createElement('colony-card');
    homarr.setAttribute('heading', 'Import from Homarr');
    const hHelp = el(
      'p',
      '',
      "Choose a Homarr board configuration (.json, from Homarr's data/configs folder). Categories become sections, apps become tiles, and clock, weather, RSS, iframe, bookmarks and notes come along when Essentials is installed.",
    );
    const fileLabel = el('label', '', 'Homarr configuration');
    const file = el('input');
    file.type = 'file';
    file.accept = 'application/json,.json';
    file.id = 'homarr-file';
    fileLabel.htmlFor = file.id;
    const hBoardLabel = el('label', '', 'Board');
    const hBoard = boardSelect('homarr-board');
    hBoardLabel.htmlFor = hBoard.id;
    const hResult = el('div', 'result');
    hResult.setAttribute('role', 'status');
    const importBtn = button('Import');
    importBtn.setAttribute('variant', 'primary');
    importBtn.addEventListener('click', () => {
      const f = file.files?.[0];
      if (!f) return this.show(hResult, false, 'Choose a file first.');
      void f.text().then((text) => {
        let plan: ImportPlan;
        try {
          plan = parseHomarr(JSON.parse(text), installed);
        } catch (err) {
          return this.show(hResult, false, (err as Error).message);
        }
        return this.apply(plan, hBoard.value, hResult);
      });
    });
    const hRow = el('div', 'row');
    hRow.append(importBtn);
    homarr.append(hHelp, fileLabel, file, hBoardLabel, hBoard, hRow, hResult);

    grid.append(bulk, homarr);
    wrap.append(grid);
    this.#root.replaceChildren(style, wrap);
  }

  private show(box: HTMLElement, ok: boolean, message: string, details: string[] = []) {
    box.className = `result ${ok ? 'ok' : 'error'}`;
    box.replaceChildren(el('span', '', message));
    if (details.length) {
      const ul = el('ul');
      for (const d of details.slice(0, 50)) ul.append(el('li', '', d));
      box.append(ul);
    }
  }

  private async apply(plan: ImportPlan, board: string, box: HTMLElement) {
    const ctx = this.#context;
    if (!ctx?.boards) return;
    if (!plan.items.some((i) => i.kind === 'widget')) {
      return this.show(box, false, 'Nothing to add.', plan.skipped);
    }
    try {
      const r = await ctx.boards.addItems(Number(board), plan.items);
      const parts = [
        `${plan.apps} app${plan.apps === 1 ? '' : 's'}`,
        plan.widgets ? `${plan.widgets} widget${plan.widgets === 1 ? '' : 's'}` : '',
        plan.sections ? `${plan.sections} section${plan.sections === 1 ? '' : 's'}` : '',
      ].filter(Boolean);
      this.show(box, true, `Added ${parts.join(', ')} (${r.added} items).`, plan.skipped);
      const go = button('Open the board');
      go.setAttribute('variant', 'ghost');
      go.setAttribute('size', 'sm');
      go.addEventListener('click', () => ctx.navigate(r.slug ? `/b/${r.slug}` : '/'));
      box.append(go);
    } catch (err) {
      this.show(box, false, (err as Error).message, plan.skipped);
    }
  }
}

export function register() {
  customElements.define('colony-apps-tile', AppTile);
  customElements.define('colony-apps-add', AddAppsPage);
}
