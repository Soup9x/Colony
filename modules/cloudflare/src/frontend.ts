import type { ElementContext } from '@colony/sdk';
import type { Expiry, ExpiryData, Level, OverviewData, TunnelsData } from './backend.ts';

/**
 * Cloudflare's widgets, drawn with design-system tokens; text goes in through textContent. The
 * shell draws the error and stale states around them.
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

function icon(name: string, size = 16) {
  const i = document.createElement('colony-icon');
  i.setAttribute('name', name);
  i.setAttribute('size', String(size));
  return i;
}

const CSS = `
  :host { display: block; height: 100%; container-type: size; color: var(--colony-color-text); font-size: var(--colony-text-sm);
    --ok: var(--colony-color-up); --soon: var(--colony-color-degraded); --bad: var(--colony-color-down); --off: var(--colony-color-text-faint); }
  .pad { height: 100%; box-sizing: border-box; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3);
    display: flex; flex-direction: column; gap: var(--colony-space-3); overflow-y: auto; }
  .ok { --tone: var(--ok); } .soon { --tone: var(--soon); } .bad { --tone: var(--bad); } .off { --tone: var(--off); }
  a { color: inherit; text-decoration: none; }
  a:hover { text-decoration: underline; }
  a:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; border-radius: var(--colony-radius-sm); }
  p { margin: 0; }
  .muted, .note { color: var(--colony-color-text-muted); }
  .note { font-size: var(--colony-text-xs); flex: none; }
  .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }

  .hero { display: flex; align-items: center; gap: var(--colony-space-3); flex: none; min-width: 0; }
  .orb { flex: none; width: 40px; height: 40px; border-radius: 50%; display: grid; place-items: center; color: var(--tone);
    background: color-mix(in srgb, var(--tone) 16%, transparent); box-shadow: 0 0 0 1px color-mix(in srgb, var(--tone) 40%, transparent); }
  .hero .big { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-lg); font-weight: var(--colony-weight-medium); line-height: 1.2; }
  .hero .text { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .hero .muted { font-size: var(--colony-text-xs); }

  .tiles { display: grid; grid-template-columns: 1fr 1fr; gap: var(--colony-space-2); flex: none; }
  .tile { display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0; padding: var(--colony-space-2) var(--colony-space-3);
    border-radius: var(--colony-radius); background: color-mix(in srgb, var(--tone) 7%, transparent); border: 1px solid color-mix(in srgb, var(--tone) 22%, transparent); }
  .tile .body { min-width: 0; display: flex; flex-direction: column; }
  .label { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); }
  .ring { position: relative; flex: none; width: 48px; height: 48px; }
  .ring svg { width: 100%; height: 100%; transform: rotate(-90deg); display: block; }
  .ring circle { fill: none; stroke-width: 4; }
  .ring .track { stroke: color-mix(in srgb, var(--tone) 20%, transparent); }
  .ring .value { stroke: var(--tone); stroke-linecap: round; }
  .ring b { position: absolute; inset: 0; display: grid; place-items: center; font-variant-numeric: tabular-nums; font-weight: var(--colony-weight-bold); font-size: var(--colony-text-sm); }

  .list { display: flex; flex-direction: column; gap: var(--colony-space-1); flex: none; }
  .problem { display: flex; gap: var(--colony-space-2); align-items: baseline; min-width: 0; }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--tone); }
  .problem .text { min-width: 0; }
  .problem .muted { font-size: var(--colony-text-xs); }

  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 250px), 1fr)); gap: var(--colony-space-3); align-items: start; }
  .card { min-width: 0; padding: var(--colony-space-3); border-radius: var(--colony-radius); display: flex; flex-direction: column; gap: var(--colony-space-2);
    border: 1px solid color-mix(in srgb, var(--tone) 26%, transparent);
    background: linear-gradient(135deg, color-mix(in srgb, var(--tone) 14%, transparent), color-mix(in srgb, var(--tone) 3%, transparent) 60%); }
  .top { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .top .name { flex: 1; font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .pill { flex: none; font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium); padding: 1px var(--colony-space-2); border-radius: var(--colony-radius-pill);
    color: var(--tone); background: color-mix(in srgb, var(--tone) 16%, transparent); }
  .wire { display: flex; align-items: center; gap: var(--colony-space-2); color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); min-width: 0; }
  .links { flex: none; display: flex; gap: 3px; }
  .links i { width: 18px; height: 5px; border-radius: 3px; background: var(--tone); }
  .links i.none { background: color-mix(in srgb, var(--colony-color-text-muted) 28%, transparent); }
  .names { display: flex; flex-wrap: wrap; gap: var(--colony-space-1); }
  .chip { max-width: 100%; box-sizing: border-box; font-size: var(--colony-text-xs); padding: 1px var(--colony-space-2); border-radius: var(--colony-radius-sm);
    background: color-mix(in srgb, var(--colony-color-text) 7%, transparent); }

  .row { display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0; }
  .row > .kind { flex: none; color: var(--tone); display: grid; place-items: center; width: 30px; height: 30px; border-radius: var(--colony-radius-sm); background: color-mix(in srgb, var(--tone) 14%, transparent); }
  .row > .body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .row .line { display: flex; align-items: baseline; gap: var(--colony-space-2); min-width: 0; }
  .row .name { flex: 1; font-weight: var(--colony-weight-medium); }
  .row .days { flex: none; font-variant-numeric: tabular-nums; font-weight: var(--colony-weight-medium); }
  .soon .days, .bad .days, .soon .why, .bad .why { color: var(--tone); }
  .bar { height: 4px; border-radius: 2px; background: color-mix(in srgb, var(--tone) 18%, transparent); overflow: hidden; }
  .bar i { display: block; height: 100%; border-radius: 2px; background: var(--tone); }
  .sub { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
  .rows { display: flex; flex-direction: column; gap: var(--colony-space-3); }

  @container (max-width: 300px) {
    .tiles { grid-template-columns: 1fr; }
    .row > .kind { display: none; }
    .hero .big { white-space: normal; font-size: var(--colony-text-md); }
  }
  @container (max-height: 170px) {
    .pad { gap: var(--colony-space-2); }
    .orb { width: 28px; height: 28px; }
    .hero .big { font-size: var(--colony-text-md); }
    .hero .muted, .tile .sub { display: none; }
    .ring { width: 38px; height: 38px; }
    .tile { padding: var(--colony-space-1) var(--colony-space-2); gap: var(--colony-space-2); }
  }
`;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function link(href: string, ...children: Child[]) {
  const a = el('a', 'cut', ...children);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noreferrer';
  return a;
}

/** "in 9 days", "today", "expired". */
const daysText = (e: Expiry) =>
  e.days === null
    ? e.level === 'bad'
      ? 'none'
      : ''
    : e.days < 0
      ? 'expired'
      : e.days === 0
        ? 'today'
        : plural(e.days, 'day');

const SVG = 'http://www.w3.org/2000/svg';
/** The share of its time that is left, as a circle, with the days in the middle. */
function ring(e: Expiry) {
  const s = document.createElementNS(SVG, 'svg');
  s.setAttribute('viewBox', '0 0 48 48');
  s.setAttribute('aria-hidden', 'true');
  const length = 2 * Math.PI * 21;
  for (const cls of ['track', ...(e.left > 0 ? ['value'] : [])]) {
    const c = document.createElementNS(SVG, 'circle');
    c.setAttribute('class', cls);
    c.setAttribute('cx', '24');
    c.setAttribute('cy', '24');
    c.setAttribute('r', '21');
    if (cls === 'value') c.setAttribute('stroke-dasharray', `${e.left * length} ${length}`);
    s.append(c);
  }
  return el('div', 'ring', s, el('b', '', e.days === null || e.days < 0 ? '!' : String(e.days)));
}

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
      const style = el('style', '', CSS);
      // Keep the place in a long list over a refresh.
      const scroll = this.#root.querySelector('.pad')?.scrollTop ?? 0;
      this.#root.replaceChildren(style, ...(this.data ? [this.view(this.data)] : []));
      const after = this.#root.querySelector('.pad');
      if (after && scroll) after.scrollTop = scroll;
    });
  }
  protected abstract view(d: D): Node;

  protected date(t: string | null) {
    return t && this.context ? this.context.format.date(t) : '';
  }
  protected ago(t: string | null) {
    return t && this.context ? this.context.format.relative(t) : '';
  }
}

const notes = (list: string[]) => list.map((n) => el('p', 'note', n));

class Overview extends Base<OverviewData> {
  protected view(d: OverviewData) {
    const t = d.tunnels;
    const level: Level | 'off' = !t
      ? (d.problems[0]?.level ?? 'ok')
      : !t.total
        ? 'off'
        : t.up < t.total
          ? 'bad'
          : d.problems.some((p) => p.href.endsWith('/tunnels'))
            ? 'soon'
            : 'ok';
    const title = !t
      ? d.problems.length
        ? `${plural(d.problems.length, 'thing')} to look at`
        : 'Nothing about to expire'
      : !t.total
        ? 'No tunnels in use'
        : t.up === t.total
          ? t.total === 1
            ? 'The tunnel is up'
            : `All ${t.total} tunnels are up`
          : t.total === 1
            ? 'The tunnel is down'
            : `${t.up} of ${t.total} tunnels are up`;
    const sub = t?.names
      ? `${plural(t.names, 'public name')} behind ${t.total === 1 ? 'it' : 'them'}`
      : '';
    const hero = el(
      'div',
      `hero ${level}`,
      el('div', 'orb', icon(level === 'ok' ? 'check' : level === 'off' ? 'cloud' : 'alert', 20)),
      el('div', 'text', el('span', 'big cut', title), sub && el('span', 'muted cut', sub)),
    );
    const tile = (label: string, e: Expiry) => {
      const x = el(
        'div',
        `tile ${e.level}`,
        ring(e),
        el(
          'div',
          'body',
          el('span', 'label cut', label),
          el('span', 'cut', e.name),
          el('span', 'sub cut', e.expiresAt ? this.date(e.expiresAt) : (e.problem ?? '')),
        ),
      );
      x.title = [
        e.name,
        e.expiresAt
          ? `${e.days !== null && e.days < 0 ? 'expired' : 'expires'} ${this.date(e.expiresAt)}`
          : null,
        e.detail,
        e.problem,
      ]
        .filter(Boolean)
        .join(' · ');
      return x;
    };
    const tiles = [
      d.certificate && tile('Next certificate', d.certificate),
      d.domain && tile('Next domain', d.domain),
    ].filter((x) => x !== null);
    return el(
      'div',
      'pad',
      hero,
      tiles.length > 0 && el('div', 'tiles', ...tiles),
      d.problems.length > 0 &&
        el(
          'div',
          'list',
          ...d.problems.map((p) => {
            const row = el(
              'div',
              `problem ${p.level}`,
              el('span', 'dot'),
              el(
                'div',
                'text',
                link(p.href, p.title),
                p.detail && el('div', 'muted cut', p.detail),
              ),
            );
            row.title = [p.title, p.detail].filter(Boolean).join(' · ');
            return row;
          }),
        ),
      ...notes(d.notes),
    );
  }
}

const STATES: Record<string, [tone: Level | 'off', text: string]> = {
  healthy: ['ok', 'up'],
  degraded: ['soon', 'degraded'],
  down: ['bad', 'down'],
  inactive: ['off', 'never ran'],
  unknown: ['off', 'unknown'],
};

class Tunnels extends Base<TunnelsData> {
  protected view(d: TunnelsData) {
    const cards = d.tunnels.map((t) => {
      const [tone, text] = STATES[t.status] ?? STATES.unknown!;
      const live = t.connections.filter((c) => !c.reconnecting).length;
      // Each cloudflared keeps four connections.
      const wanted = Math.max(4, t.connectors * 4, t.connections.length);
      const bars = el('span', 'links');
      for (let n = 0; n < Math.min(wanted, 16); n++) bars.append(el('i', n < live ? '' : 'none'));
      const colos = [...new Set(t.connections.map((c) => c.colo).filter(Boolean))].join(', ');
      const wire = el(
        'div',
        'wire',
        bars,
        el(
          'span',
          'cut',
          [
            `${live} of ${wanted}${colos ? '' : ' connections'}`,
            colos,
            t.connectors > 1 ? `${t.connectors} machines` : null,
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      );
      wire.title = [
        `${live} of ${wanted} connections to Cloudflare`,
        colos && `data centers ${colos}`,
        t.versions.length ? `cloudflared ${t.versions.join(', ')}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      const since = this.ago(t.since);
      const about = [
        since &&
          (t.status === 'down'
            ? `Went down ${since}`
            : t.status !== 'inactive'
              ? `Connected ${since}`
              : null),
        t.versions.length ? `cloudflared ${t.versions.join(', ')}` : null,
      ].filter(Boolean);
      const name = el('span', 'name cut', t.name);
      name.title = t.name;
      return el(
        'div',
        `card ${tone}`,
        el('div', 'top', el('span', 'dot'), name, el('span', 'pill', text)),
        t.status !== 'inactive' && wire,
        about.length > 0 && el('div', 'sub cut', about.join(' · ')),
        d.showNames &&
          !!t.hostnames?.length &&
          el(
            'div',
            'names',
            ...t.hostnames.map((h) => {
              // A wildcard isn't an address to open.
              const chip = h.includes('*') ? el('span', 'cut', h) : link(`https://${h}`, h);
              chip.classList.add('chip');
              chip.title = h;
              return chip;
            }),
          ),
      );
    });
    return el(
      'div',
      'pad',
      cards.length > 0 && el('div', 'cards', ...cards),
      !cards.length && !d.notes.length && el('p', 'muted', 'This account has no tunnels.'),
      ...notes(d.notes),
    );
  }
}

class Expiries extends Base<ExpiryData> {
  protected view(d: ExpiryData) {
    const rows = d.items.map((e) => {
      const bar = el('div', 'bar');
      const fill = el('i');
      fill.style.width = `${Math.round(e.left * 100)}%`;
      bar.append(fill);
      const name = el('span', 'name cut', e.name);
      name.title = e.name;
      const when = e.expiresAt ? this.date(e.expiresAt) : null;
      const row = el(
        'div',
        `row ${e.level}`,
        el('span', 'kind', icon(e.kind === 'certificate' ? 'lock' : 'globe')),
        el(
          'div',
          'body',
          el('div', 'line', name, el('span', 'days', daysText(e))),
          e.expiresAt && bar,
          el(
            'div',
            'sub cut',
            e.problem && el('span', 'why', e.problem),
            e.problem && ' · ',
            [when, e.kind === 'certificate' ? 'certificate' : 'domain', e.detail]
              .filter(Boolean)
              .join(' · '),
          ),
        ),
      );
      row.title = [e.name, e.problem, when && `until ${when}`, e.detail]
        .filter(Boolean)
        .join(' · ');
      return row;
    });
    const kinds = new Set(d.items.filter((e) => e.expiresAt).map((e) => e.kind));
    const legend = [
      kinds.has('certificate') ? 'a certificate’s lifetime' : null,
      kinds.has('domain') ? 'a year for a domain' : null,
    ].filter(Boolean);
    return el(
      'div',
      'pad',
      rows.length > 0 && el('div', 'rows', ...rows),
      !rows.length && !d.notes.length && el('p', 'muted', 'There is nothing here that expires.'),
      legend.length > 0 &&
        el('p', 'note', `Bars show how much is left of ${legend.join(', or of ')}.`),
      ...notes(d.notes),
    );
  }
}

export function register() {
  customElements.define('colony-cloudflare-overview', Overview);
  customElements.define('colony-cloudflare-tunnels', Tunnels);
  customElements.define('colony-cloudflare-expiry', Expiries);
}
