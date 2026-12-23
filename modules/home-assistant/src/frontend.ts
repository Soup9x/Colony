import type { ElementContext, WidgetElementContext } from '@colony/sdk';
import type {
  Climate,
  ClimateData,
  Light,
  LightsData,
  Reading,
  SensorData,
  SensorsData,
} from './backend.ts';

/**
 * Home Assistant's widgets, drawn with design-system tokens; text goes in through textContent.
 * The only colors of their own are those of the lamps and a hint of warm or cold per room.
 */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag: string, attrs: Record<string, string | number>, ...children: Node[]) {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  e.append(...children);
  return e;
}
const bulb = () =>
  svg(
    'svg',
    { viewBox: '0 0 24 24', 'aria-hidden': 'true', class: 'bulb' },
    svg('path', {
      d: 'M12 3a6.5 6.5 0 00-3.8 11.8c.6.5.9 1 .9 1.7h5.8c0-.7.3-1.2.9-1.7A6.5 6.5 0 0012 3z',
    }),
    svg('path', { class: 'base', d: 'M9.5 19h5M10.5 21.5h3' }),
  );

const CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  * { box-sizing: border-box; }
  .pad { height: 100%; padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3);
    display: flex; flex-direction: column; gap: var(--colony-space-3); overflow-y: auto; }
  .muted { color: var(--colony-color-text-muted); margin: 0; }
  .center { margin: auto; text-align: center; }
  .error { color: var(--colony-color-down); margin: 0; }
  .ellipsis { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
  .head { display: flex; align-items: center; gap: var(--colony-space-2); min-height: 24px; }
  h3 { margin: 0; flex: 1; font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium); color: var(--colony-color-text-muted);
    text-transform: uppercase; letter-spacing: 0.04em; }
  .grid { display: grid; gap: var(--colony-space-2); }
`;

/** Shared plumbing: the shell sets these properties; render once per task. */
abstract class Base<D, C extends ElementContext = ElementContext> extends HTMLElement {
  #data: D | null = null;
  #context: C | null = null;
  #queued = false;
  protected readonly root = this.attachShadow({ mode: 'open' });
  protected abstract readonly css: string;

  get data(): D | null {
    return this.#data;
  }
  set data(v: D | null) {
    this.#data = v;
    this.queue();
  }
  get context(): C | null {
    return this.#context;
  }
  set context(v: C | null) {
    this.#context = v;
    this.queue();
  }
  connectedCallback() {
    this.queue();
  }
  protected queue() {
    if (this.#queued) return;
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      this.render();
    });
  }
  /** Keeps the place in a long list, and the button that has the keyboard, over a refresh. */
  protected render() {
    const style = el('style');
    style.textContent = CSS + this.css;
    const scroll = this.root.querySelector('.pad')?.scrollTop ?? 0;
    const focused = (this.root.activeElement as HTMLElement | null)?.dataset.focus;
    this.root.replaceChildren(style, ...(this.data ? [this.view(this.data)] : []));
    const pad = this.root.querySelector('.pad');
    if (pad && scroll) pad.scrollTop = scroll;
    if (focused) {
      this.root.querySelector<HTMLElement>(`[data-focus="${window.CSS.escape(focused)}"]`)?.focus();
    }
  }
  protected abstract view(d: D): Node;
}

// ── Lights ─────────────────────────────────────────────────────────────────────────────────

/** How long a click is believed over what Home Assistant says, as lamps take a moment. */
const PENDING_MS = 5_000;

class Lights extends Base<LightsData, WidgetElementContext> {
  protected readonly css = `
    .rooms { display: flex; flex-wrap: wrap; align-content: flex-start; gap: var(--colony-space-3) var(--colony-space-2); }
    .grid { grid-template-columns: repeat(auto-fill, minmax(min(100%, 136px), 1fr)); }
    /* Small rooms share a line: as wide as their lights need, at --n lights of 150px. */
    .room { display: flex; flex-direction: column; gap: var(--colony-space-1); width: min(100%, var(--n) * (150px + var(--colony-space-2)) - var(--colony-space-2)); }
    .room.only { width: 100%; }
    .off { font: inherit; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); background: none; cursor: pointer;
      border: 1px solid var(--colony-color-border); border-radius: 999px; padding: 2px var(--colony-space-2); }
    .off:hover { color: var(--colony-color-text); }
    .light { --lamp: var(--colony-color-accent); position: relative; min-width: 0; border-radius: var(--colony-radius); overflow: hidden;
      border: 1px solid var(--colony-color-border); background: var(--colony-color-surface-raised); }
    .light.on { border-color: color-mix(in srgb, var(--lamp) 45%, var(--colony-color-border));
      background: radial-gradient(circle at 26px 24px, color-mix(in srgb, var(--lamp) 42%, transparent), transparent 75%),
        color-mix(in srgb, var(--lamp) 12%, var(--colony-color-surface-raised)); }
    .light.gone { opacity: 0.6; }
    .face { display: flex; align-items: center; gap: var(--colony-space-2); width: 100%; min-height: 52px; text-align: start; font: inherit; color: inherit;
      background: none; border: 0; padding: var(--colony-space-2); }
    button.face { cursor: pointer; }
    button.face:disabled { cursor: default; }
    :focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: -2px; border-radius: var(--colony-radius); }
    .bulb { flex: none; width: 30px; height: 30px; padding: 4px; border-radius: 50%; stroke: currentColor; stroke-width: 1.6; fill: none;
      stroke-linecap: round; stroke-linejoin: round; color: var(--colony-color-text-muted); }
    .on .bulb { color: var(--colony-color-text); fill: var(--lamp); }
    .on .bulb .base { fill: none; }
    .words { display: flex; flex-direction: column; min-width: 0; line-height: 1.3; }
    .words b { font-weight: var(--colony-weight-medium); }
    .words span { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
    .on .words span { color: color-mix(in srgb, var(--colony-color-text) 78%, transparent); }
    .light.dims.on .face { padding-bottom: 18px; }
    .dim { position: absolute; inset: auto 0 0 0; width: 100%; height: 16px; margin: 0; appearance: none; background: none; cursor: ew-resize; touch-action: pan-y; }
    .dim::-webkit-slider-runnable-track { height: 6px; margin-top: 10px;
      background: linear-gradient(90deg, var(--lamp) var(--level), color-mix(in srgb, var(--colony-color-text) 14%, transparent) var(--level)); }
    .dim::-moz-range-track { height: 6px; background: linear-gradient(90deg, var(--lamp) var(--level), color-mix(in srgb, var(--colony-color-text) 14%, transparent) var(--level)); }
    .dim::-webkit-slider-thumb { appearance: none; width: 10px; height: 14px; margin-top: -4px; border-radius: 4px; background: var(--colony-color-text); }
    .dim::-moz-range-thumb { width: 10px; height: 14px; border: 0; border-radius: 4px; background: var(--colony-color-text); }
    .bar { position: absolute; inset: auto 0 0 0; height: 4px; }
    .bar i { display: block; height: 100%; width: var(--level); background: var(--lamp); }
  `;
  #pending = new Map<string, { on: boolean; level: number | null; until: number }>();
  #error = '';
  /** While a slider is held, a refresh would take it out of the hand. */
  #sliding = false;
  #later: ReturnType<typeof setTimeout> | null = null;

  disconnectedCallback() {
    if (this.#later) clearTimeout(this.#later);
  }

  protected override render() {
    if (!this.#sliding) super.render();
  }

  /** The light as it is, or as it was just asked to be. */
  #now(l: Light): Light {
    const p = this.#pending.get(l.id);
    if (!p) return l;
    if (Date.now() > p.until || (p.on === l.on && (p.level === null || p.level === l.level))) {
      this.#pending.delete(l.id);
      return l;
    }
    return { ...l, on: p.on, level: p.on ? (p.level ?? l.level) : null };
  }

  protected view(d: LightsData) {
    const pad = el('div', 'pad');
    const canSwitch = !!this.context?.runAction && !this.context.readOnly;
    const rooms = d.rooms.map((r) => ({ ...r, lights: r.lights.map((l) => this.#now(l)) }));
    if (this.#error) {
      const p = el('p', 'error', this.#error);
      p.setAttribute('role', 'alert');
      pad.append(p);
    }
    if (!rooms.length) {
      pad.append(
        el(
          'p',
          'muted center',
          d.total ? 'Every light is off.' : 'Home Assistant has no lights here.',
        ),
      );
      return pad;
    }
    const all = el('div', 'rooms');
    for (const r of rooms) {
      const box = el('section', rooms.length > 1 ? 'room' : 'room only');
      box.style.setProperty('--n', String(r.lights.length));
      const on = r.lights.filter((l) => l.on);
      // One list without rooms still gets its "All off".
      const title =
        r.name ?? (rooms.length > 1 ? 'Elsewhere' : `${on.length} of ${r.lights.length} on`);
      const head = el('div', 'head');
      const h = el('h3', 'ellipsis', title);
      head.append(h);
      if (canSwitch && on.length > 1) {
        const off = el('button', 'off', 'All off');
        off.type = 'button';
        off.dataset.focus = `off:${r.name ?? ''}`;
        off.setAttribute('aria-label', r.name ? `All lights off in ${r.name}` : 'All lights off');
        off.addEventListener('click', () => void this.#turn(on, false));
        head.append(off);
      }
      const grid = el('div', 'grid');
      grid.append(...r.lights.map((l) => this.#light(l, canSwitch)));
      box.append(head, grid);
      all.append(box);
    }
    pad.append(all);
    return pad;
  }

  #light(l: Light, canSwitch: boolean) {
    const box = el(
      'div',
      ['light', l.on && 'on', l.gone && 'gone', l.dims && 'dims'].filter(Boolean).join(' '),
    );
    if (l.color && l.on) box.style.setProperty('--lamp', l.color);
    const says = (level: number | null) =>
      l.gone ? 'No answer' : l.on ? (level !== null ? `${level}%` : 'On') : 'Off';
    const words = el('span', 'words');
    const state = el('span', '', says(l.level));
    words.append(el('b', 'ellipsis', l.name), state);
    const face = canSwitch ? el('button', 'face') : el('div', 'face');
    face.title = l.name;
    face.append(bulb(), words);
    if (face instanceof HTMLButtonElement) {
      face.type = 'button';
      face.disabled = l.gone;
      face.dataset.focus = l.id;
      face.setAttribute('aria-pressed', String(l.on));
      face.addEventListener('click', () => void this.#turn([l], !l.on));
    }
    box.append(face);
    if (l.level === null || !l.dims) return box;
    box.style.setProperty('--level', `${l.level}%`);
    if (canSwitch) {
      const dim = el('input', 'dim');
      dim.type = 'range';
      dim.min = '1';
      dim.max = '100';
      dim.value = String(l.level);
      dim.dataset.focus = `dim:${l.id}`;
      dim.setAttribute('aria-label', `Brightness of ${l.name}`);
      dim.addEventListener('input', () => {
        this.#sliding = true;
        box.style.setProperty('--level', `${dim.value}%`);
        state.textContent = says(Number(dim.value));
      });
      dim.addEventListener('change', () => {
        this.#sliding = false;
        void this.#turn([l], true, Number(dim.value));
      });
      box.append(dim);
    } else {
      const bar = el('div', 'bar');
      bar.append(el('i'));
      box.append(bar);
    }
    return box;
  }

  async #turn(lights: Light[], on: boolean, level: number | null = null) {
    const run = this.context?.runAction;
    if (!run || !this.data) return;
    const until = Date.now() + PENDING_MS;
    for (const l of lights) this.#pending.set(l.id, { on, level, until });
    this.#error = '';
    this.queue();
    try {
      // The action takes at most 100 at a time.
      for (let i = 0; i < lights.length; i += 100) {
        await run('home-assistant.turn', `integration:${this.data.integrationId}`, {
          entities: lights.slice(i, i + 100).map((l) => l.id),
          on,
          ...(level !== null ? { brightness: level } : {}),
        });
      }
    } catch (err) {
      for (const l of lights) this.#pending.delete(l.id);
      this.#error = (err as Error).message;
      this.queue();
      return;
    }
    // Some lamps report back at once, others after a second or two.
    if (this.#later) clearTimeout(this.#later);
    this.#later = setTimeout(() => void this.#look(), 1200);
  }

  async #look() {
    try {
      const d = await this.context?.load?.<LightsData>({ fresh: '1' });
      if (d) this.data = d;
    } catch {
      // The regular refresh will tell.
    }
  }
}

// ── Temperatures ───────────────────────────────────────────────────────────────────────────

/** From blue at 5 °C over green at 20 °C to red at 30 °C and up. */
export function hue(celsius: number): number {
  const c = Math.min(32, Math.max(0, celsius));
  return Math.round(c <= 20 ? 215 - (c / 20) * 80 : 135 - ((c - 20) / 12) * 130);
}

function spark(points: Climate['points']) {
  const known = points.filter((p): p is [number, number] => p[1] !== null);
  if (known.length < 3) return null;
  const lo = Math.min(...known.map((p) => p[1]));
  // A flat day stays a flat line instead of blown-up noise.
  const span = Math.max(Math.max(...known.map((p) => p[1])) - lo, 2);
  const [first, last] = [points[0]![0], points.at(-1)![0]];
  const at = ([t, v]: [number, number]) =>
    `${(((t - first) / (last - first)) * 100).toFixed(1)} ${(27 - ((v - lo) / span) * 24).toFixed(1)}`;
  const d = `M${known.map(at).join('L')}`;
  const box = svg(
    'svg',
    { viewBox: '0 0 100 30', preserveAspectRatio: 'none', class: 'spark', 'aria-hidden': 'true' },
    svg('path', { class: 'area', d: `${d}L100 30L${at(known[0]!).split(' ')[0]} 30Z` }),
    svg('path', { class: 'line', d, 'vector-effect': 'non-scaling-stroke' }),
  );
  return box;
}

class ClimateWidget extends Base<ClimateData> {
  protected readonly css = `
    .grid { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); grid-auto-rows: minmax(108px, 1fr); flex: 1; }
    .room { --tint: var(--colony-color-text-muted); position: relative; overflow: hidden; border-radius: var(--colony-radius); min-width: 0;
      padding: var(--colony-space-2) var(--colony-space-3); display: flex; flex-direction: column;
      border: 1px solid color-mix(in srgb, var(--tint) 30%, var(--colony-color-border));
      background: linear-gradient(150deg, color-mix(in srgb, var(--tint) 24%, var(--colony-color-surface-raised)), var(--colony-color-surface-raised) 80%); }
    .room > :not(svg) { position: relative; }
    .value { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium);
      line-height: 1.25; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .sub { font-size: var(--colony-text-xs); color: color-mix(in srgb, var(--colony-color-text) 78%, transparent); }
    .spark { position: absolute; inset: auto 0 0 0; width: 100%; height: 30%; }
    .spark .line { fill: none; stroke: color-mix(in srgb, var(--tint) 75%, transparent); stroke-width: 1.5; }
    .spark .area { fill: color-mix(in srgb, var(--tint) 14%, transparent); }
    .legend { font-size: var(--colony-text-xs); }
  `;

  protected view(d: ClimateData) {
    const pad = el('div', 'pad');
    if (!d.rooms.length) {
      pad.append(el('p', 'muted center', 'Home Assistant has no room temperatures here.'));
      return pad;
    }
    const grid = el('div', 'grid');
    let graphs = false;
    for (const r of d.rooms) {
      const box = el('div', 'room');
      if (r.temperature !== null) {
        box.style.setProperty('--tint', `hsl(${hue(r.temperature)} 75% 50%)`);
      }
      const line = spark(r.points);
      if (line) {
        graphs = true;
        box.append(line);
      }
      const degrees = (c: number) => this.context?.format.temperature(c) ?? '';
      const doing =
        r.target === null
          ? null
          : r.action === 'heating'
            ? `Heating to ${degrees(r.target)}`
            : r.action === 'cooling'
              ? `Cooling to ${degrees(r.target)}`
              : `Set to ${degrees(r.target)}`;
      const sub = [r.humidity === null ? null : `${Math.round(r.humidity)}% humidity`, doing];
      box.append(
        el('span', 'ellipsis', r.name),
        el('span', 'value', r.temperature === null ? 'No reading' : degrees(r.temperature)),
        ...sub.filter((s) => s !== null).map((s) => el('span', 'sub ellipsis', s)),
      );
      const known = r.points.flatMap((p) => p[1] ?? []);
      box.title = [
        r.name,
        ...(known.length
          ? [`Last 24 hours: ${degrees(Math.min(...known))} to ${degrees(Math.max(...known))}`]
          : []),
        ...r.others,
      ].join('\n');
      grid.append(box);
    }
    pad.append(grid);
    if (graphs) pad.append(el('p', 'muted legend', 'The lines show the last 24 hours.'));
    return pad;
  }
}

// ── Sensors ────────────────────────────────────────────────────────────────────────────────

const TONES = `
  .bad { --tone: var(--colony-color-down); }
  .warn { --tone: var(--colony-color-degraded); }
  .active { --tone: var(--colony-color-accent); }
  .plain, .muted-tone { --tone: var(--colony-color-text-faint); }
`;
const toneClass = (r: Reading) => (r.tone === 'muted' ? 'muted-tone' : r.tone);

class Sensors extends Base<SensorsData> {
  protected readonly css = `${TONES}
    section { display: flex; flex-direction: column; gap: 2px; }
    .row { display: flex; align-items: center; gap: var(--colony-space-2); padding: 5px var(--colony-space-2); border-radius: var(--colony-radius); min-width: 0; }
    .row.bad, .row.warn, .row.active { background: color-mix(in srgb, var(--tone) 14%, transparent); }
    .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--tone); }
    .name { flex: 1; display: flex; flex-direction: column; line-height: 1.3; }
    .name small { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
    .side { flex: none; max-width: 50%; text-align: end; font-variant-numeric: tabular-nums; font-weight: var(--colony-weight-medium); }
    .plain .side, .muted-tone .side { color: var(--colony-color-text-muted); font-weight: inherit; }
    .level { flex: none; width: 44px; height: 6px; border-radius: 3px; overflow: hidden; background: color-mix(in srgb, var(--colony-color-text) 14%, transparent); }
    .level i { display: block; height: 100%; background: var(--colony-color-meter, var(--colony-color-up)); }
    .warn .level i { background: var(--tone); }
  `;

  protected view(d: SensorsData) {
    const pad = el('div', 'pad');
    if (!d.groups.length) {
      pad.append(el('p', 'muted center', d.empty));
      return pad;
    }
    for (const g of d.groups) {
      const box = el('section');
      if (g.title && d.groups.length > 1) box.append(el('h3', '', g.title));
      box.append(...g.items.map((r) => this.#row(r)));
      pad.append(box);
    }
    if (d.more) pad.append(el('p', 'muted', `And ${d.more} more.`));
    return pad;
  }

  #row(r: Reading) {
    const row = el('div', `row ${toneClass(r)}`);
    const dot = el('span', 'dot');
    dot.setAttribute('aria-hidden', 'true');
    const name = el('div', 'name ellipsis');
    name.append(el('span', 'ellipsis', r.name));
    const ago = r.since && this.context ? this.context.format.relative(r.since) : null;
    // How long it has been closed isn't news; how long it has been open is.
    const loud = r.tone === 'bad' || r.tone === 'warn' || r.tone === 'active';
    const inName = r.room && r.name.toLowerCase().includes(r.room.toLowerCase());
    const sub = [inName ? null : r.room, loud ? ago : null].filter(Boolean).join(' · ');
    if (sub) name.append(el('small', 'ellipsis', sub));
    row.append(dot, name);
    if (r.level !== null) {
      const level = el('span', 'level');
      const fill = el('i');
      fill.style.width = `${Math.min(100, Math.max(0, r.level))}%`;
      level.append(fill);
      level.setAttribute('aria-hidden', 'true');
      row.append(level);
    }
    row.append(el('span', 'side ellipsis', r.text));
    row.title = [`${r.name}: ${r.text}`, r.room, ago && `Since ${ago}`, r.id]
      .filter(Boolean)
      .join('\n');
    return row;
  }
}

class One extends Base<SensorData> {
  protected readonly css = `${TONES}
    .pad { gap: var(--colony-space-1); overflow: hidden; }
    .value { font-family: var(--colony-font-display, inherit); font-size: var(--colony-text-2xl, 2rem); font-weight: var(--colony-weight-medium);
      line-height: 1.15; font-variant-numeric: tabular-nums; }
    .bad .value, .warn .value, .active .value { color: var(--tone); }
    .sub { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
    colony-chart { margin-top: auto; }
    .pad { container-type: size; }
    @container (max-height: 84px) { .sub { display: none; } }
  `;
  #chart: HTMLElement | null = null;
  #height = 0;
  readonly #sizes = new ResizeObserver(() => this.#fit());

  override connectedCallback() {
    super.connectedCallback();
    this.#sizes.observe(this);
  }
  disconnectedCallback() {
    this.#sizes.disconnect();
  }
  protected override render() {
    this.#chart = null;
    super.render();
    this.#fit();
  }

  /** The chart has a fixed height: give it what is left, or leave it out when that's too little. */
  #fit() {
    const c = this.#chart;
    if (!c || !this.clientHeight) return;
    const above = this.root.querySelector<HTMLElement>('.above');
    const free = Math.floor(this.clientHeight - (above?.offsetHeight ?? 0) - 28);
    c.hidden = free < 56;
    c.style.display = c.hidden ? 'none' : '';
    if (c.hidden || Math.abs(free - this.#height) < 3) return;
    this.#height = free;
    c.setAttribute('height', String(free));
  }

  protected view(d: SensorData) {
    const pad = el('div', `pad ${toneClass(d)}`);
    const above = el('div', 'above');
    const ago = d.since && this.context ? `Since ${this.context.format.relative(d.since)}` : null;
    const known = d.points.flatMap((p) => p[1] ?? []);
    const graph = known.length >= 2;
    const span = d.hours === 72 ? '3 days' : `${d.hours} hours`;
    const round = (n: number) =>
      `${this.context?.format.number(n, { maximumFractionDigits: 1 }) ?? n}${d.unit === '%' ? '' : ' '}${d.unit}`;
    const range = graph
      ? `Last ${span}: ${round(Math.min(...known))} to ${round(Math.max(...known))}`
      : null;
    above.append(
      el('div', 'ellipsis', d.name),
      el('div', 'value ellipsis', d.text),
      el('div', 'sub ellipsis', range ?? [d.room, ago].filter(Boolean).join(' · ')),
    );
    pad.append(above);
    pad.title = [`${d.name}: ${d.text}`, d.room, range, d.id].filter(Boolean).join('\n');
    if (graph) {
      const c = document.createElement('colony-chart') as HTMLElement & { data: unknown };
      if (this.#height) c.setAttribute('height', String(this.#height));
      c.setAttribute('role', 'img');
      c.setAttribute('aria-label', range ?? '');
      c.data = {
        x: d.points.map((p) => p[0]),
        series: [{ label: d.name, values: d.points.map((p) => p[1]), unit: d.unit, fill: true }],
        ...(d.percent ? { max: 100 } : {}),
      };
      pad.append(c);
      this.#chart = c;
    }
    return pad;
  }
}

export function register() {
  customElements.define('colony-home-assistant-lights', Lights);
  customElements.define('colony-home-assistant-climate', ClimateWidget);
  customElements.define('colony-home-assistant-sensors', Sensors);
  customElements.define('colony-home-assistant-sensor', One);
}
