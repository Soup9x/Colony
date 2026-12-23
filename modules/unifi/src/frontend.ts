import type { ElementContext, VideoState, WidgetElementContext } from '@colony/sdk';
import type { CameraData, ClientsData, Counts, DevicesData, NetworkData } from './backend.ts';
import type { Client, Device } from './unifi.ts';

/**
 * UniFi's widgets, drawn with design-system tokens; text goes in through textContent. The
 * shell draws the error and stale states around them.
 */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  .pad { height: 100%; box-sizing: border-box; padding: var(--colony-space-2) var(--colony-space-3);
    display: flex; flex-direction: column; gap: var(--colony-space-2); overflow-y: auto; }
  .fixed { overflow: hidden; }
  .empty { color: var(--colony-color-text-muted); margin: 0; }
  .good { color: var(--colony-color-up); }
  .scope { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); margin: 0; flex: none;
    text-transform: uppercase; letter-spacing: 0.04em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .warning { color: var(--colony-color-degraded); font-size: var(--colony-text-xs); margin: 0; flex: none;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .numbers { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--colony-space-2) var(--colony-space-5);
    font-variant-numeric: tabular-nums; flex: none; }
  .n { display: flex; flex-direction: column; }
  .n .l { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em; }
  .n .v { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); line-height: 1.2; white-space: nowrap; }
  .n .v small { font-size: var(--colony-text-sm); color: var(--colony-color-text-muted); font-weight: inherit; }
  .n.bad .v { color: var(--colony-color-down); }
  .n.warn .v { color: var(--colony-color-degraded); }
  .item { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: none; }
  .line { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; flex: none; }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--colony-color-up); }
  .dot.down { background: var(--colony-color-down); }
  .dot.attention { background: var(--colony-color-degraded); }
  .dot.waiting, .dot.busy { background: var(--colony-color-text-faint, var(--colony-color-text-muted)); }
  .title { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: var(--colony-weight-medium); }
  .side { flex: none; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); font-variant-numeric: tabular-nums; white-space: nowrap; }
  .down.side, td.down { color: var(--colony-color-down); }
  .attention.side, td.attention { color: var(--colony-color-degraded); }
  .sub { color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .item > .sub { padding-left: calc(8px + var(--colony-space-2)); }
  .scroll { overflow: auto; min-height: 0; }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th { position: sticky; top: 0; background: var(--colony-color-surface); text-align: left; font-weight: var(--colony-weight-medium);
    color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em;
    padding: var(--colony-space-1) var(--colony-space-2); border-bottom: 1px solid var(--colony-color-border); white-space: nowrap; }
  td { padding: var(--colony-space-1) var(--colony-space-2); border-bottom: 1px solid var(--colony-color-border); white-space: nowrap;
    max-width: 16em; overflow: hidden; text-overflow: ellipsis; color: var(--colony-color-text-muted); }
  th.num, td.num { text-align: right; }
  td.main { color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }
  td.main .dot { display: inline-block; margin-right: var(--colony-space-2); }
`;

/** Bits per second, as internet connections are sold: "86.4 Mbps". */
export function bits(bps: number): string {
  const units = ['bps', 'kbps', 'Mbps', 'Gbps'];
  let n = Math.max(0, bps);
  let u = 0;
  while (n >= 1000 && u < units.length - 1) {
    n /= 1000;
    u++;
  }
  return `${n >= 100 || u === 0 ? Math.round(n) : Math.round(n * 10) / 10} ${units[u]}`;
}

const TYPES: Record<Client['type'], string> = {
  wifi: 'Wi-Fi',
  wired: 'wired',
  vpn: 'VPN',
  other: '',
};
const KINDS: Record<Device['kind'], string> = {
  gateway: 'gateway',
  switch: 'switch',
  ap: 'access point',
  other: '',
};
const SHOWN: Record<string, [label: string, none: string]> = {
  all: ['clients', 'Nobody is connected.'],
  wifi: ['on Wi-Fi', 'Nobody is on Wi-Fi.'],
  wired: ['wired', 'Nothing is connected by cable.'],
  vpn: ['on VPN', 'Nobody is on VPN.'],
  guest: ['guests', 'No guests are connected.'],
};

function dot(problem: Device['problem']) {
  const s = el('span', `dot ${problem ?? ''}`.trim());
  s.setAttribute('aria-hidden', 'true');
  return s;
}

function number(label: string, value: string, cls = '', of = '') {
  const n = el('div', `n ${cls}`.trim());
  const v = el('span', 'v', value);
  if (of) v.append(el('small', '', of));
  n.append(v, el('span', 'l', label));
  return n;
}

function deviceNumbers(c: Counts): Node[] {
  return [
    number('devices up', String(c.up), '', ` / ${c.devices}`),
    ...(c.down ? [number('offline', String(c.down), 'bad')] : []),
    ...(c.attention ? [number('need attention', String(c.attention), 'warn')] : []),
    ...(c.busy ? [number('not ready', String(c.busy))] : []),
  ];
}

interface Shown {
  controllers: number;
  manySites: boolean;
  warnings: string[];
  scope: string | null;
}

/** What the widget is narrowed to, and controllers that couldn't be (fully) read. */
function top(d: Shown): Node[] {
  const out: Node[] = [];
  if (d.scope) out.push(el('p', 'scope', d.scope));
  if (d.warnings.length) {
    const more = d.warnings.length > 1 ? ` (and ${d.warnings.length - 1} more)` : '';
    const p = el('p', 'warning', d.warnings[0] + more);
    p.title = d.warnings.join('\n');
    p.setAttribute('role', 'status');
    out.push(p);
  }
  return out;
}

const where = (x: { controller: string; site: string }, d: Shown) =>
  [d.controllers > 1 ? x.controller : null, d.manySites ? x.site : null]
    .filter(Boolean)
    .join(' / ');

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
      const style = el('style');
      style.textContent = CSS;
      // Keep the place in a long list over a refresh.
      const scroller = () => this.#root.querySelector('.scroll, .pad');
      const scroll = scroller()?.scrollTop ?? 0;
      this.#root.replaceChildren(style, ...(this.data ? [this.view(this.data)] : []));
      const after = scroller();
      if (after && scroll) after.scrollTop = scroll;
    });
  }
  protected abstract view(d: D): Node;

  protected duration(sec: number | null) {
    return sec === null || !this.context ? '' : this.context.format.duration(sec * 1000);
  }
  protected ago(t: string | null) {
    return t && this.context ? this.context.format.relative(t) : '';
  }
}

class Network extends Base<NetworkData> {
  protected view(d: NetworkData) {
    const pad = el('div', 'pad');
    pad.append(...top(d));
    const c = d.clients;
    const numbers = el('div', 'numbers');
    numbers.append(...deviceNumbers(d.counts));
    if (c.total !== null) numbers.append(number('clients', String(c.total)));
    if (d.internet) {
      const down = number('download', bits(d.internet.downBps));
      const up = number('upload', bits(d.internet.upBps));
      down.title = up.title = 'Internet traffic through the gateway right now';
      numbers.append(down, up);
    }
    pad.append(numbers);

    const kinds = [
      c.wifi !== null ? `${c.wifi} on Wi-Fi` : null,
      c.wired !== null ? `${c.wired} wired` : null,
      c.vpn ? `${c.vpn} on VPN` : null,
      c.guests ? `${c.guests} ${c.guests === 1 ? 'guest' : 'guests'}` : null,
      d.counts.updates
        ? `${d.counts.updates} firmware ${d.counts.updates === 1 ? 'update' : 'updates'}`
        : null,
    ].filter(Boolean);
    if (kinds.length) {
      const p = el('p', 'empty', kinds.join(' · '));
      pad.append(p);
    }

    for (const x of d.problems) {
      const box = el('div', 'item');
      const line = el('div', 'line');
      line.append(dot(x.problem), el('span', 'title', x.name));
      line.append(el('span', `side ${x.problem ?? ''}`.trim(), x.state));
      box.append(line);
      const sub = [where(x, d), KINDS[x.kind], x.model].filter(Boolean).join(' · ');
      if (sub) box.append(el('span', 'sub', sub));
      box.title = [x.name, x.state, sub].filter(Boolean).join(' · ');
      pad.append(box);
    }
    if (!d.problems.length && d.counts.devices) {
      pad.append(el('p', 'empty good', 'Every device is online.'));
    } else if (!d.counts.devices && !d.warnings.length) {
      pad.append(el('p', 'empty', 'UniFi has no devices here yet.'));
    }

    for (const x of d.list) {
      const line = el('div', 'line');
      const worst = x.offline ? 'down' : x.up < x.devices ? 'attention' : null;
      line.append(dot(worst), el('span', 'title', x.name));
      const side = x.offline
        ? 'offline'
        : [`${x.up}/${x.devices} up`, x.clients !== null ? `${x.clients} clients` : null]
            .filter(Boolean)
            .join(' · ');
      line.append(el('span', `side ${worst ?? ''}`.trim(), side));
      pad.append(line);
    }
    return pad;
  }
}

/** A table from its column names (`#` in front: numbers, right-aligned) and rows of cells. */
function table(columns: string[], rows: HTMLTableCellElement[][]) {
  const t = el('table');
  const head = el('tr');
  for (const c of columns) {
    const th = el('th', c.startsWith('#') ? 'num' : '', c.replace(/^#/, ''));
    th.scope = 'col';
    head.append(th);
  }
  const thead = el('thead');
  thead.append(head);
  const body = el('tbody');
  for (const cells of rows) {
    const tr = el('tr');
    tr.append(...cells);
    body.append(tr);
  }
  t.append(thead, body);
  const scroll = el('div', 'scroll');
  scroll.append(t);
  return scroll;
}

class Devices extends Base<DevicesData> {
  protected view(d: DevicesData) {
    const pad = el('div', 'pad fixed');
    pad.append(...top(d));
    if (!d.devices.length) {
      if (!d.warnings.length) pad.append(el('p', 'empty', 'UniFi has no devices here yet.'));
      return pad;
    }
    const places = d.controllers > 1 || d.manySites;
    const stats = d.devices.some((x) => x.stats);
    const pct = (n: number | null | undefined) =>
      typeof n === 'number' ? `${Math.round(n)}%` : '';
    pad.append(
      table(
        [
          'Device',
          'Status',
          ...(places ? ['Where'] : []),
          ...(stats ? ['Uptime', '#CPU', '#Memory', 'Traffic'] : []),
          'Model',
          'Firmware',
        ],
        d.devices.map((x) => {
          const name = el('td', 'main');
          name.append(dot(x.problem), x.name);
          name.title = [x.name, KINDS[x.kind], x.ip].filter(Boolean).join(' · ');
          const s = x.stats;
          const traffic = el(
            'td',
            '',
            s && s.downBps !== null && s.upBps !== null
              ? `↓ ${bits(s.downBps)}  ↑ ${bits(s.upBps)}`
              : '',
          );
          traffic.title = x.kind === 'gateway' ? 'Internet traffic now' : 'Uplink traffic now';
          const firmware = el(
            'td',
            '',
            [x.firmware, x.updatable ? 'update' : null].filter(Boolean).join(' · '),
          );
          firmware.title = x.updatable
            ? `${x.firmware ?? ''} (an update is available)`.trim()
            : (x.firmware ?? '');
          return [
            name,
            el('td', x.problem ?? '', x.state),
            ...(places ? [el('td', '', where(x, d))] : []),
            ...(stats
              ? [
                  el('td', '', this.duration(s?.uptimeSec ?? null)),
                  el('td', 'num', pct(s?.cpuPct)),
                  el('td', 'num', pct(s?.memoryPct)),
                  traffic,
                ]
              : []),
            el('td', '', x.model ?? ''),
            firmware,
          ];
        }),
      ),
    );
    return pad;
  }
}

class Clients extends Base<ClientsData> {
  protected view(d: ClientsData) {
    const pad = el('div', 'pad fixed');
    pad.append(...top(d));
    const [label, none] = SHOWN[d.show] ?? SHOWN.all!;
    if (d.total !== null) {
      const numbers = el('div', 'numbers');
      numbers.append(number(label, String(d.total)));
      pad.append(numbers);
    }
    if (!d.clients.length) {
      if (d.total === 0) pad.append(el('p', 'empty', none));
      else if (!d.warnings.length || d.total) {
        pad.append(el('p', 'empty', 'UniFi doesn’t say who they are.'));
      }
      return pad;
    }
    const places = d.controllers > 1 || d.manySites;
    pad.append(
      table(
        ['Name', 'Via', ...(places ? ['Where'] : []), ...(d.addresses ? ['Address'] : []), 'Since'],
        d.clients.map((c) => {
          const name = el('td', 'main', c.name);
          name.title = c.name;
          const since = el('td', '', this.ago(c.connectedAt));
          if (c.connectedAt && this.context)
            since.title = this.context.format.dateTime(c.connectedAt);
          return [
            name,
            el('td', '', [TYPES[c.type], c.guest ? 'guest' : null].filter(Boolean).join(' · ')),
            ...(places ? [el('td', '', where(c, d))] : []),
            ...(d.addresses ? [el('td', '', c.ip ?? '')] : []),
            since,
          ];
        }),
      ),
    );
    if (d.total !== null && d.total > d.clients.length) {
      pad.append(el('p', 'sub', `The first ${d.clients.length} of ${d.total}.`));
    }
    return pad;
  }
}

const CAMERA_CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  .stage { position: relative; height: 100%; overflow: hidden; border-radius: inherit;
    background: var(--colony-color-surface-raised, var(--colony-color-surface)); }
  video, img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .stage:fullscreen video, .stage:fullscreen img { object-fit: contain; }
  video { opacity: 0; }
  .live video { opacity: 1; }
  img[hidden], .live img { display: none; }
  .note { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center;
    gap: var(--colony-space-2); padding: var(--colony-space-4); text-align: center; margin: 0;
    color: var(--colony-color-text-muted); }
  .picture .note, .live .note { display: none; }
  .bar { position: absolute; left: var(--colony-space-2); right: var(--colony-space-2); bottom: var(--colony-space-2);
    display: flex; align-items: center; gap: var(--colony-space-2); pointer-events: none; }
  .tag { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0;
    padding: var(--colony-space-1) var(--colony-space-2); border-radius: var(--colony-radius);
    background: color-mix(in srgb, var(--colony-color-surface) 82%, transparent); }
  .name { font-weight: var(--colony-weight-medium); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .state { flex: none; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); white-space: nowrap; }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--colony-color-text-muted); }
  .live .dot { background: var(--colony-color-up); }
  .offline .dot { background: var(--colony-color-down); }
  button { pointer-events: auto; margin-left: auto; flex: none; display: grid; place-items: center;
    width: 32px; height: 32px; border: 0; border-radius: var(--colony-radius); cursor: pointer;
    color: inherit; background: color-mix(in srgb, var(--colony-color-surface) 82%, transparent); }
  button:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; }
`;

/** A new still picture this often, where live video isn't possible. */
const PICTURE_MS = 10_000;

/**
 * Live video. Unlike the other widgets it is built once and then changed: drawing it anew
 * would start the video over.
 */
class CameraView extends HTMLElement {
  #data: CameraData | null = null;
  #context: WidgetElementContext | null = null;
  #options: Record<string, unknown> = {};
  #player: { stop(): void } | null = null;
  /** What `#player` plays: another camera or quality starts another one. */
  #playing = '';
  #still: VideoState | null = null;
  #timer: ReturnType<typeof setInterval> | undefined;
  #stage = el('div', 'stage');
  #video = el('video');
  #img = el('img');
  #note = el('p', 'note');
  #name = el('span', 'name');
  #state = el('span', 'state');

  constructor() {
    super();
    const style = el('style');
    style.textContent = CAMERA_CSS;
    this.#img.hidden = true;
    const tag = el('div', 'tag');
    const light = el('span', 'dot');
    light.setAttribute('aria-hidden', 'true');
    this.#state.setAttribute('role', 'status');
    tag.append(light, this.#name, this.#state);
    const full = el('button');
    full.type = 'button';
    full.title = 'Full screen';
    full.setAttribute('aria-label', 'Full screen');
    const icon = document.createElement('colony-icon');
    icon.setAttribute('name', 'expand');
    icon.setAttribute('size', '16');
    full.append(icon);
    full.addEventListener('click', () => this.#fullscreen());
    const bar = el('div', 'bar');
    bar.append(tag, full);
    this.#stage.append(this.#img, this.#video, this.#note, bar);
    this.attachShadow({ mode: 'open' }).append(style, this.#stage);
  }

  get data() {
    return this.#data;
  }
  set data(v: CameraData | null) {
    this.#data = v;
    this.#update();
  }
  get context() {
    return this.#context;
  }
  set context(v: WidgetElementContext | null) {
    this.#context = v;
    this.#update();
  }
  get options() {
    return this.#options;
  }
  set options(v: Record<string, unknown>) {
    this.#options = v ?? {};
    this.#update();
  }
  connectedCallback() {
    // The video fills the card to its edges.
    this.dataset.bleed = '';
    this.#update();
  }
  disconnectedCallback() {
    this.#stop();
  }

  #fullscreen() {
    if (document.fullscreenElement) return void document.exitFullscreen();
    if (this.#stage.requestFullscreen) return void this.#stage.requestFullscreen().catch(() => {});
    // iPhones: only the video itself.
    (this.#video as { webkitEnterFullscreen?(): void }).webkitEnterFullscreen?.();
  }

  #update() {
    const d = this.#data;
    if (!this.isConnected || !this.#context || !d) return;
    const { camera } = d;
    this.#name.textContent = camera.name;
    this.#name.title = [
      camera.name,
      camera.model,
      d.others ? `the first of ${d.others + 1} cameras: choose another in the settings` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    this.#video.setAttribute('aria-label', `Live video of ${camera.name}`);
    this.#stage.classList.toggle('offline', !camera.online);
    if (!camera.online) {
      this.#stop();
      this.#img.hidden = true;
      this.#stage.classList.remove('picture');
      return this.#say(camera.state, `${camera.name} is ${camera.state}.`);
    }
    const key = `${camera.id} ${String(this.#options.quality)} ${String(this.#options.signedOut)}`;
    if (this.#playing === key) return;
    this.#stop();
    this.#playing = key;
    this.#img.hidden = true;
    this.#stage.classList.remove('picture');
    this.#say('connecting', 'Connecting…');
    // Something to look at until the video is there.
    void this.#picture();
    this.#player =
      this.#context.playVideo?.(this.#video, (s) => {
        if (this.#playing === key) this.#onState(s);
      }) ?? null;
  }

  #onState(s: VideoState) {
    this.#stage.classList.toggle('live', s.state === 'playing');
    if (s.state === 'playing') this.#say('live', '');
    else if (s.state === 'connecting') this.#say('connecting', 'Connecting…');
    else if (s.state === 'retrying') {
      this.#say('no video', s.message || 'The video stopped. Trying again…');
      void this.#picture();
    } else if (s.state === 'unavailable') {
      this.#still = s;
      const why =
        s.reason === 'remote'
          ? 'Colony is open through Cloudflare, which doesn’t allow live video'
          : 'This browser can’t play this camera’s video format';
      this.#say('still pictures', `${why}.`);
      this.#state.title = `${why}: a new picture every ${PICTURE_MS / 1000} seconds.`;
      void this.#picture();
      this.#timer = setInterval(() => {
        if (!document.hidden) void this.#picture();
      }, PICTURE_MS);
    }
  }

  /** `state` in the corner, `note` in the middle while there is no picture. */
  #say(state: string, note: string) {
    this.#state.textContent = state;
    this.#state.title = note;
    this.#note.textContent = note;
  }

  /** A still picture. Not for visitors of a public board, who have no `load`. */
  async #picture() {
    const playing = this.#playing;
    try {
      const r = await this.#context?.load?.<{ picture?: string }>({ picture: '1' });
      if (!r?.picture?.startsWith('data:image/jpeg;base64,') || playing !== this.#playing) return;
      this.#img.src = r.picture;
      this.#img.alt = `${this.#data?.camera.name ?? 'Camera'}, a still picture`;
      this.#img.hidden = false;
      this.#stage.classList.add('picture');
    } catch (err) {
      if (this.#still && playing === this.#playing)
        this.#say('no picture', err instanceof Error ? err.message : String(err));
    }
  }

  #stop() {
    clearInterval(this.#timer);
    this.#still = null;
    this.#playing = '';
    this.#player?.stop();
    this.#player = null;
    this.#stage.classList.remove('live');
  }
}

export function register() {
  customElements.define('colony-unifi-camera', CameraView);
  customElements.define('colony-unifi-network', Network);
  customElements.define('colony-unifi-devices', Devices);
  customElements.define('colony-unifi-clients', Clients);
}
