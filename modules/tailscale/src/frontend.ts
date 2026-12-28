import type { ElementContext } from '@colony/sdk';
import type {
  ChangesData,
  KeysData,
  Level,
  MachineRow,
  MachinesData,
  OverviewData,
  RoutesData,
} from './backend.ts';

/**
 * Tailscale's widgets, drawn with design-system tokens; text goes in through textContent. The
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
  p, h3 { margin: 0; }
  .muted, .note { color: var(--colony-color-text-muted); }
  .note { font-size: var(--colony-text-xs); flex: none; }
  .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .sub { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }

  .hero { display: flex; align-items: center; gap: var(--colony-space-4); flex: none; min-width: 0; }
  .hero .text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .hero .big { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-lg); font-weight: var(--colony-weight-medium); line-height: 1.2; }
  .hero .state { color: var(--tone); }
  .dots { flex: none; display: grid; gap: 5px; }
  .dots i { width: 11px; height: 11px; border-radius: 50%; box-sizing: border-box; background: var(--tone); }
  .dots i.lit { box-shadow: 0 0 8px color-mix(in srgb, var(--tone) 55%, transparent); }
  .dots i.off { background: color-mix(in srgb, var(--colony-color-text-muted) 30%, transparent); }

  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(84px, 1fr)); gap: var(--colony-space-2); flex: none; }
  .tile { min-width: 0; display: flex; flex-direction: column; padding: var(--colony-space-2) var(--colony-space-3); border-radius: var(--colony-radius);
    background: color-mix(in srgb, var(--tone) 7%, transparent); border: 1px solid color-mix(in srgb, var(--tone) 22%, transparent); }
  .tile b { font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); font-variant-numeric: tabular-nums; }

  /* With room for both, the numbers come first; otherwise what is wrong does. */
  @container (min-height: 200px) and (min-width: 340px) { .pad > .tiles { order: 1; } .pad > .list { order: 2; } }

  .list { display: flex; flex-direction: column; gap: var(--colony-space-1); flex: none; }
  .problem { display: flex; gap: var(--colony-space-2); align-items: baseline; min-width: 0; }
  .problem .text { min-width: 0; }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--tone); }

  .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 210px), 1fr)); gap: var(--colony-space-2); }
  .card { min-width: 0; display: flex; align-items: center; gap: var(--colony-space-3); padding: var(--colony-space-2) var(--colony-space-3); border-radius: var(--colony-radius);
    border: 1px solid color-mix(in srgb, var(--tone) 26%, transparent);
    background: linear-gradient(135deg, color-mix(in srgb, var(--tone) 13%, transparent), color-mix(in srgb, var(--tone) 3%, transparent) 60%); }
  .kind { position: relative; flex: none; width: 34px; height: 34px; display: grid; place-items: center; border-radius: var(--colony-radius-sm);
    color: var(--tone); background: color-mix(in srgb, var(--tone) 15%, transparent); }
  .card .body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .line { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .name { font-weight: var(--colony-weight-medium); }
  .card.off .name { color: var(--colony-color-text-muted); }
  .why { color: var(--tone); font-size: var(--colony-text-xs); }
  .address { font-variant-numeric: tabular-nums; }
  .marks { margin-left: auto; flex: none; display: flex; gap: var(--colony-space-1); color: var(--colony-color-text-muted); }

  .group { display: flex; flex-direction: column; gap: var(--colony-space-2); flex: none; }
  h3 { font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium); color: var(--colony-color-text-muted); }
  .route { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .route .net { flex: none; max-width: 55%; font-weight: var(--colony-weight-medium); font-variant-numeric: tabular-nums; }
  .route .wire { flex: 1; min-width: 12px; height: 0; border-top: 2px solid color-mix(in srgb, var(--tone) 45%, transparent); }
  .route.bad .wire { border-top-style: dashed; }
  .chips { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: var(--colony-space-1); min-width: 0; }
  .group > .chips { justify-content: flex-start; }
  .chip { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; box-sizing: border-box; font-size: var(--colony-text-xs); padding: 2px var(--colony-space-2);
    border-radius: var(--colony-radius-pill); background: color-mix(in srgb, var(--tone) 14%, transparent); }
  .chip .dot { width: 6px; height: 6px; }

  .rows { display: flex; flex-direction: column; gap: var(--colony-space-3); }
  .row { display: flex; align-items: center; gap: var(--colony-space-3); min-width: 0; }
  .row .body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .row .name { flex: 1; }
  .row .days { flex: none; font-variant-numeric: tabular-nums; font-weight: var(--colony-weight-medium); }
  .row.soon .days { color: var(--tone); }
  .bar { height: 4px; border-radius: 2px; background: color-mix(in srgb, var(--tone) 18%, transparent); overflow: hidden; }
  .bar i { display: block; height: 100%; border-radius: 2px; background: var(--tone); }
  .row .what { font-weight: var(--colony-weight-medium); overflow-wrap: anywhere; }

  @container (max-width: 300px) {
    .hero { gap: var(--colony-space-3); }
    .hero .big { font-size: var(--colony-text-md); }
    .dots { gap: 4px; }
    .dots i { width: 8px; height: 8px; }
    .marks { display: none; }
  }
  @container (max-height: 170px) {
    .pad { gap: var(--colony-space-2); }
    .hero .big { font-size: var(--colony-text-md); }
    .tile { padding: var(--colony-space-1) var(--colony-space-2); }
    .tile b { font-size: var(--colony-text-sm); }
  }
`;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

function link(href: string, ...children: Child[]) {
  const a = el('a', '', ...children);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noreferrer';
  return a;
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

  protected date(t: string) {
    return this.context ? this.context.format.date(t) : '';
  }
  protected ago(t: string | null) {
    return t && this.context ? this.context.format.relative(t) : '';
  }
}

/** More than this and the dots are too many to read; the numbers say the rest. */
const MAX_DOTS = 40;

class Overview extends Base<OverviewData> {
  protected view(d: OverviewData) {
    const w = d.watched;
    const missing = w.total - w.online;
    const level: Level | 'off' = !d.total ? 'off' : (d.problems[0]?.level ?? 'ok');
    const state = missing
      ? `${missing === 1 ? 'One' : missing} that should be online ${missing === 1 ? 'isn’t' : 'aren’t'}`
      : d.problems.length
        ? `${plural(d.problems.length, 'thing')} to look at`
        : w.total
          ? w.total === 1
            ? 'The one that should be online is'
            : `All ${w.total} that should be online are`
          : '';
    const dots = el('div', 'dots');
    const shown = d.dots.slice(0, MAX_DOTS);
    const rows = shown.length < 5 ? 1 : shown.length < 15 ? 2 : shown.length < 25 ? 3 : 4;
    dots.style.gridTemplateColumns = `repeat(${Math.ceil(shown.length / rows)}, auto)`;
    for (const m of shown) {
      const dot = el('i', m.online ? `${m.level} lit` : m.level === 'bad' ? 'bad' : 'off');
      dot.title = `${m.name}: ${m.online ? 'online' : 'offline'}`;
      dots.append(dot);
    }
    const hero = el(
      'div',
      `hero ${level}`,
      shown.length > 0 && dots,
      el(
        'div',
        'text',
        el(
          'span',
          'big',
          d.total ? `${d.online} of ${plural(d.total, 'machine')} online` : 'No machines yet',
        ),
        state && el('span', 'sub state', state),
      ),
    );
    const tile = (tone: Level | 'off', value: string, label: string, title = '') => {
      const x = el('div', `tile ${tone}`, el('b', 'cut', value), el('span', 'sub cut', label));
      x.title = title || `${value} ${label}`;
      return x;
    };
    const share = (n: { up: number; total: number }, label: string) =>
      n.total > 0 &&
      tile(
        n.up === n.total ? 'ok' : 'bad',
        n.up === n.total ? String(n.total) : `${n.up} of ${n.total}`,
        `${label}${n.total === 1 ? '' : 's'}`,
        `${n.up} of ${plural(n.total, label)} in reach`,
      );
    const key = d.nextKey;
    const tiles = [
      share(d.networks, 'network'),
      share(d.exitNodes, 'exit node'),
      d.updates > 0 &&
        tile(
          'off',
          String(d.updates),
          d.updates === 1 ? 'update' : 'updates',
          `${plural(d.updates, 'machine')} can update Tailscale`,
        ),
      // Sooner than that and it's among the problems.
      key &&
        key.days >= 14 &&
        tile(
          'off',
          plural(key.days, 'day'),
          'to next key end',
          `The key of ${key.name} expires ${this.date(key.expiresAt)}`,
        ),
    ].filter((x) => x instanceof Node);
    return el(
      'div',
      'pad',
      hero,
      d.problems.length > 0 &&
        el(
          'div',
          'list',
          ...d.problems.map((p) =>
            el(
              'div',
              `problem ${p.level}`,
              el('span', 'dot'),
              el('div', 'text', link(p.href, p.title), p.detail && el('div', 'sub', p.detail)),
            ),
          ),
        ),
      tiles.length > 0 && el('div', 'tiles', ...tiles),
    );
  }
}

const SYSTEMS: Record<string, [icon: string, name: string]> = {
  linux: ['server', 'Linux'],
  freebsd: ['server', 'FreeBSD'],
  windows: ['monitor', 'Windows'],
  macos: ['monitor', 'macOS'],
  ios: ['remote', 'iOS'],
  android: ['remote', 'Android'],
  tvos: ['tv', 'tvOS'],
};
const systemOf = (m: MachineRow) => SYSTEMS[m.os.toLowerCase()] ?? ['box', m.os];

const DIRECT = {
  hard: 'Its router makes direct connections hard, so traffic may take a relay',
  blocked: 'UDP is blocked where it is, so all traffic takes a relay',
};

const EMPTY = {
  all: 'There are no machines in this network yet.',
  online: 'No machine is online.',
  watched: 'No machine is set to always be online.',
};

class Machines extends Base<MachinesData> {
  protected view(d: MachinesData) {
    const cards = d.machines.map((m) => {
      const [glyph, system] = systemOf(m);
      const tone = m.level !== 'ok' ? m.level : m.online ? 'ok' : 'off';
      const seen = m.online ? null : m.lastSeen ? `seen ${this.ago(m.lastSeen)}` : 'never online';
      const mark = (name: string, title: string) => {
        const s = el('span', '', icon(name, 14));
        s.title = title;
        return s;
      };
      const marks = [
        m.exitNode && mark('globe', 'Exit node'),
        m.networks > 0 && mark('network', `Shares ${plural(m.networks, 'network')}`),
        m.updateAvailable && mark('download', 'An update for Tailscale is available'),
        m.link && m.link.direct !== 'ok' && mark('route', DIRECT[m.link.direct]),
        m.external && mark('user', 'Shared with you from another network'),
      ].filter((x) => x instanceof Node);
      // "Offline" is said by when it was last seen.
      const why = m.problems.find((p) => p.short !== 'offline')?.short;
      const rest = [seen, m.address].filter(Boolean).join(' · ') || (why ? '' : 'online');
      const relay =
        m.link?.relay && `${m.link.relay}${m.link.latencyMs ? ` ${m.link.latencyMs} ms` : ''}`;
      const about = [relay, m.owner?.split('@')[0], m.tags.join(', ')].filter(Boolean).join(' · ');
      const card = el(
        'div',
        `card ${tone}`,
        el('span', 'kind', icon(glyph, 18)),
        el(
          'div',
          'body',
          el(
            'div',
            'line',
            el('span', 'name cut', m.name),
            marks.length > 0 && el('span', 'marks', ...marks),
          ),
          el(
            'div',
            'sub address cut',
            // First, so that a narrow card cuts the address instead.
            why && el('span', 'why', why),
            why && rest && ' · ',
            rest,
          ),
          about && el('div', 'sub address cut', about),
        ),
      );
      card.title = [
        m.name,
        system,
        m.online ? 'online' : seen,
        m.version && `Tailscale ${m.version}${m.updateAvailable ? ' (update available)' : ''}`,
        relay && `nearest relay: ${relay}`,
        m.link && m.link.direct !== 'ok' && DIRECT[m.link.direct],
        m.owner && `owner: ${m.owner}`,
        m.tags.length > 0 && `tags: ${m.tags.join(', ')}`,
        m.added && `added ${this.date(m.added)}`,
        ...m.problems.map((p) => p.title),
      ]
        .filter(Boolean)
        .join(' · ');
      return card;
    });
    return el(
      'div',
      'pad',
      cards.length ? el('div', 'cards', ...cards) : el('p', 'muted', EMPTY[d.show]),
    );
  }
}

class Routes extends Base<RoutesData> {
  protected view(d: RoutesData) {
    const chip = (m: { name: string; online: boolean }) => {
      const c = el(
        'span',
        `chip ${m.online ? 'ok' : 'bad'}`,
        el('span', 'dot'),
        el('span', 'cut', m.name),
      );
      c.title = `${m.name}: ${m.online ? 'online' : 'offline'}`;
      return c;
    };
    const group = (title: string, ...rows: Node[]) =>
      rows.length > 0 && el('div', 'group', el('h3', '', title), ...rows);
    const networks = d.networks.map((n) => {
      const up = n.machines.some((m) => m.online);
      const net = el('span', 'net cut', n.network);
      net.title = `${n.network}: ${up ? 'in reach' : 'out of reach'}`;
      return el(
        'div',
        `route ${up ? 'ok' : 'bad'}`,
        net,
        el('span', 'wire'),
        el('span', 'chips', ...n.machines.map(chip)),
      );
    });
    const waiting = d.waiting.map((w) =>
      el(
        'div',
        'route soon',
        el('span', 'net cut', w.what),
        el('span', 'wire'),
        el('span', 'chips', el('span', 'chip soon', el('span', 'dot'), el('span', 'cut', w.name))),
      ),
    );
    const nothing = !networks.length && !d.exitNodes.length && !waiting.length;
    return el(
      'div',
      'pad',
      group('Networks, and the machines they go through', ...networks),
      d.more > 0 && el('p', 'note', `And ${plural(d.more, 'more network')}.`),
      group(
        'Exit nodes',
        ...(d.exitNodes.length ? [el('div', 'chips', ...d.exitNodes.map(chip))] : []),
      ),
      group('Waiting for your approval in Tailscale', ...waiting),
      nothing && el('p', 'muted', 'No machine shares a network or is an exit node.'),
    );
  }
}

class Keys extends Base<KeysData> {
  protected view(d: KeysData) {
    const rows = d.keys.map((k) => {
      const over = k.days !== null && k.days < 0;
      const left =
        k.days === null
          ? 'no end'
          : over
            ? 'expired'
            : k.days === 0
              ? 'today'
              : plural(k.days, 'day');
      const fill = el('i');
      fill.style.width = `${Math.round(k.left * 100)}%`;
      const about = [
        k.expires && this.date(k.expires),
        k.reusable ? 'reusable' : 'for one machine',
        k.ephemeral && 'temporary machines',
        k.tags.join(', '),
      ];
      const row = el(
        'div',
        `row ${over && k.level === 'ok' ? 'off' : k.level}`,
        el('span', 'kind', icon('key')),
        el(
          'div',
          'body',
          el('div', 'line', el('span', 'name cut', k.name), el('span', 'days', left)),
          k.expires && el('div', 'bar', fill),
          el('div', 'sub cut', about.filter(Boolean).join(' · ')),
        ),
      );
      row.title = [k.name, ...about].filter(Boolean).join(' · ');
      return row;
    });
    return el(
      'div',
      'pad',
      rows.length > 0 && el('div', 'rows', ...rows),
      rows.length > 0 && el('p', 'note', 'Bars show how much is left of each key’s lifetime.'),
      !rows.length && !d.note && el('p', 'muted', 'There are no auth keys in use.'),
      d.note && el('p', 'note', d.note),
    );
  }
}

const KINDS = {
  machine: 'server',
  person: 'user',
  key: 'key',
  rules: 'shield',
  settings: 'settings',
};
const TONES = { add: 'ok', remove: 'bad', edit: 'off' };

class Changes extends Base<ChangesData> {
  protected view(d: ChangesData) {
    const rows = d.changes.map((c) => {
      const row = el(
        'div',
        `row ${TONES[c.tone]}`,
        el('span', 'kind', icon(KINDS[c.kind])),
        el(
          'div',
          'body',
          el('div', 'what', c.failed ? `Failed: ${c.what}` : c.what),
          el('div', 'sub cut', [c.who, this.ago(c.at)].filter(Boolean).join(' · ')),
        ),
      );
      row.title = this.date(c.at);
      return row;
    });
    return el(
      'div',
      'pad',
      rows.length > 0 && el('div', 'rows', ...rows),
      !rows.length && !d.note && el('p', 'muted', 'Nothing changed in the last 30 days.'),
      d.note && el('p', 'note', d.note),
    );
  }
}

export function register() {
  customElements.define('colony-tailscale-overview', Overview);
  customElements.define('colony-tailscale-machines', Machines);
  customElements.define('colony-tailscale-routes', Routes);
  customElements.define('colony-tailscale-keys', Keys);
  customElements.define('colony-tailscale-changes', Changes);
}
