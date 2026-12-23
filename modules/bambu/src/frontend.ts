import type { VideoState, WidgetElementContext } from '@colony/sdk';
import type { CameraData, PrintersData, PrinterView } from './backend.ts';
import type { Reading, Spool, State, Temperature } from './bambu.ts';

/**
 * 3D printers on a board: a card for each one, with a drawing of the print growing in the color of
 * its filament, and the camera. Text goes in through textContent; colors come from design-system
 * tokens, except the filament's own.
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

const CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm);
    --soft: var(--colony-color-text-muted); }
  * { box-sizing: border-box; }
  .pad { container-type: size; height: 100%; overflow-y: auto; }
  .all { min-height: 100%; display: grid; gap: var(--colony-space-3); padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3);
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 260px), 1fr)); }
  .cut { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .printer { --c: var(--colony-color-accent); position: relative; min-width: 0; display: grid; align-items: center;
    grid-template-columns: minmax(84px, 36%) minmax(0, 1fr); gap: var(--colony-space-2) var(--colony-space-4); }
  .many .printer { padding: var(--colony-space-3); border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius);
    background: linear-gradient(150deg, color-mix(in srgb, var(--c) 12%, transparent), transparent 60%); }
  .paused { --c: var(--colony-color-degraded); }
  .failed { --c: var(--colony-color-down); }
  .finished { --c: var(--colony-color-up); }
  .idle, .canceled, .unknown, .off { --c: var(--colony-color-unknown); }

  .art { display: block; width: 100%; height: 100%; max-height: 260px; min-height: 0; }
  .art .frame { fill: color-mix(in srgb, var(--colony-color-text) 5%, transparent); stroke: color-mix(in srgb, var(--colony-color-text) 34%, transparent); stroke-width: 2.5; }
  .art .top { fill: color-mix(in srgb, var(--colony-color-text) 16%, transparent); }
  .art .light { fill: var(--c); }
  .art .glow { fill: var(--spool); opacity: .13; }
  .art .rail { stroke: color-mix(in srgb, var(--colony-color-text) 34%, transparent); stroke-width: 2; }
  .art .head { fill: color-mix(in srgb, var(--colony-color-text) 62%, var(--colony-color-surface)); }
  .art .bed { fill: color-mix(in srgb, var(--colony-color-text) 42%, var(--colony-color-surface)); }
  .art .ghost { fill: color-mix(in srgb, var(--colony-color-text) 9%, transparent); stroke: color-mix(in srgb, var(--colony-color-text) 26%, transparent);
    stroke-width: 1; stroke-dasharray: 2.5 2.5; }
  .art .solid { fill: var(--spool); stroke: color-mix(in srgb, var(--colony-color-text) 45%, var(--spool)); stroke-width: .9; }
  .art .lines { stroke: color-mix(in srgb, var(--spool) 72%, #000); stroke-width: .7; opacity: .5; }
  .art .hot { fill: var(--colony-color-degraded); }
  .printing .art .move { animation: move 3.2s ease-in-out var(--since, 0ms) infinite alternate; }
  .off .art { opacity: .5; }
  @keyframes move { from { transform: translateX(-19px); } to { transform: translateX(19px); } }
  @media (prefers-reduced-motion: reduce) { .printing .art .move { animation: none; } }

  .facts { min-width: 0; display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .head { display: grid; gap: var(--colony-space-2); min-width: 0; }
  .who { display: flex; align-items: baseline; gap: var(--colony-space-2); min-width: 0; }
  .who .name { font-weight: var(--colony-weight-bold); }
  .who .model { flex: none; color: var(--soft); font-size: var(--colony-text-xs); }
  .big { display: flex; align-items: baseline; flex-wrap: wrap; gap: 0 var(--colony-space-2); line-height: 1.1; }
  .big b { font-size: var(--colony-text-2xl); font-weight: var(--colony-weight-bold); font-variant-numeric: tabular-nums; }
  .big.word b { font-size: var(--colony-text-xl); }
  .big span { color: var(--soft); font-variant-numeric: tabular-nums; }
  .track { height: 8px; border-radius: var(--colony-radius-pill); overflow: hidden; background: color-mix(in srgb, var(--colony-color-text) 12%, transparent); }
  .fill { display: block; height: 100%; border-radius: inherit; background: var(--c); transition: width var(--colony-motion-slow) var(--colony-ease); }
  .line { color: var(--soft); font-variant-numeric: tabular-nums; }
  .stage { color: var(--colony-color-text); }
  .paused .stage, .problem { color: var(--c); }
  a.problem { display: block; text-underline-offset: 2px; }
  a.problem.critical { --c: var(--colony-color-down); }
  a.problem.warning { --c: var(--colony-color-degraded); }
  a:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; }
  .temps { display: flex; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-4); font-variant-numeric: tabular-nums; }
  .temps span { white-space: nowrap; }
  .temps small { color: var(--soft); font-size: var(--colony-text-xs); }
  .temps i { font-style: normal; color: var(--soft); }

  .units { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: var(--colony-space-2) var(--colony-space-4); min-width: 0; }
  .unit { min-width: 0; flex: 0 1 auto; }
  .unit h4 { margin: 0 0 var(--colony-space-1); font-weight: var(--colony-weight-normal); font-size: var(--colony-text-xs); color: var(--soft); }
  .spools { display: flex; gap: var(--colony-space-2); }
  .spool { width: 58px; text-align: center; font-size: var(--colony-text-xs); min-width: 0; }
  .spool svg { display: block; width: 38px; height: 38px; margin: 0 auto 2px; }
  .spool .rim { fill: none; stroke: color-mix(in srgb, var(--colony-color-text) 14%, transparent); stroke-width: 3; }
  .spool .left { fill: none; stroke: var(--colony-color-text); stroke-width: 3; stroke-linecap: round; }
  .spool .roll { fill: var(--spool); stroke: color-mix(in srgb, var(--colony-color-text) 30%, transparent); stroke-width: 1; }
  .spool .hole { fill: var(--colony-color-surface); stroke: color-mix(in srgb, var(--colony-color-text) 30%, transparent); stroke-width: 1; }
  .spool .none { fill: none; stroke: color-mix(in srgb, var(--colony-color-text) 30%, transparent); stroke-width: 1.5; stroke-dasharray: 3 3; }
  .spool div { color: var(--soft); }
  .spool.active div { color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }
  .spool.active svg { filter: drop-shadow(0 0 4px var(--colony-color-accent)); }

  /* Several printers: a denser card each, with the spools as one row of rings. */
  .many .printer { grid-template-columns: 92px minmax(0, 1fr); gap: var(--colony-space-2) var(--colony-space-3); align-content: center; }
  .many .art { max-height: 120px; }
  .many .facts { gap: var(--colony-space-1); }
  .many .head { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 0 var(--colony-space-3); }
  .many .big b { font-size: var(--colony-text-xl); }
  .many .unit { display: flex; align-items: center; flex-wrap: wrap; gap: var(--colony-space-1) var(--colony-space-3); }
  .many .unit h4 { margin: 0; }
  .many .spool { width: auto; }
  .many .spool svg { width: 24px; height: 24px; margin: 0; }
  .many .spool div { display: none; }

  /* Small cards: what matters most stays. */
  @container (max-height: 250px) { .all:not(.many) .units { display: none; } }
  @container (max-height: 170px) {
    .all:not(.many) :is(.temps, .layer, .problem) { display: none; }
    .all:not(.many) .art { max-height: 108px; }
    .all:not(.many) .facts { gap: var(--colony-space-1); }
    .all:not(.many) .big b { font-size: var(--colony-text-xl); }
  }
  @container (max-height: 420px) {
    .many .printer { grid-template-columns: 80px minmax(0, 1fr); padding: var(--colony-space-2) var(--colony-space-3); }
    .many .units { grid-column: 2; }
    .many .printer:has(.units) .art { grid-row: span 2; }
    .many :is(.temps, .problem, .paused .layer, .unit h4) { display: none; }
  }
  @container (max-width: 250px) { .printer, .many .printer { grid-template-columns: minmax(0, 1fr); } .art { display: none; } .big b { font-size: var(--colony-text-xl); } }
`;

/** A little boat, as every 3D printer has made once. From the bed (y 0) up to 46. */
const BOAT =
  'M-27 -17 L-22 0 H18 Q25 -7 29 -21 L13 -19 V-17 H11 V-36 H14 V-40 H-9 V-36 H-6 V-17 H-14 V-29 H-20 V-17 Z M-1 -33 H7 V-22 H-1 Z';
const BOAT_HEIGHT = 40;
let count = 0;

function drawing(r: Reading | null) {
  const share = r ? Math.max(0, Math.min(1, r.percent / 100)) : 0;
  const shown = r !== null && r.job !== null && r.state !== 'idle';
  const height = BOAT_HEIGHT * share;
  const busy = r?.state === 'printing' || r?.state === 'paused' || r?.state === 'preparing';
  const bed = 100;
  // Above the newest layer while it works, parked at the top otherwise.
  const head = busy ? bed - height - 13 : 32;
  const id = `print-${++count}`;
  const at = `translate(60 ${bed})`;
  const lines: Node[] = [];
  for (let y = 2.5; y < height; y += 2.5) {
    lines.push(svg('line', { x1: -30, x2: 30, y1: -y, y2: -y, class: 'lines' }));
  }
  return svg(
    'svg',
    { viewBox: '0 0 120 120', class: 'art', 'aria-hidden': 'true' },
    svg('rect', { x: 6, y: 5, width: 108, height: 110, rx: 9, class: 'frame' }),
    svg('path', { d: 'M6 20 V14 a9 9 0 0 1 9 -9 H105 a9 9 0 0 1 9 9 V20 Z', class: 'top' }),
    svg('circle', { cx: 104, cy: 12.5, r: 2.6, class: 'light' }),
    ...(busy ? [svg('ellipse', { cx: 60, cy: 88, rx: 44, ry: 26, class: 'glow' })] : []),
    svg('rect', { x: 22, y: bed, width: 76, height: 4, rx: 1.5, class: 'bed' }),
    ...(shown
      ? [
          svg(
            'clipPath',
            { id },
            svg('rect', { x: -40, y: -height, width: 80, height: height + 1 }),
          ),
          ...(share < 1 ? [svg('path', { d: BOAT, transform: at, class: 'ghost' })] : []),
          svg(
            'g',
            { transform: at },
            svg(
              'g',
              { 'clip-path': `url(#${id})` },
              svg('path', { d: BOAT, 'fill-rule': 'evenodd', class: 'solid' }),
            ),
            svg('clipPath', { id: `${id}-b` }, svg('path', { d: BOAT, 'clip-rule': 'evenodd' })),
            svg('g', { 'clip-path': `url(#${id}-b)` }, ...lines),
          ),
        ]
      : []),
    svg('line', { x1: 12, x2: 108, y1: head, y2: head, class: 'rail' }),
    svg(
      'g',
      { class: 'move' },
      svg('path', {
        d: `M52 ${head - 7} H68 V${head + 5} L62 ${head + 9} H58 L52 ${head + 5} Z`,
        class: 'head',
      }),
      ...(busy
        ? [svg('path', { d: `M58 ${head + 9} H62 L60 ${head + 12.5} Z`, class: 'hot' })]
        : []),
    ),
  );
}

const WORDS: Record<State, string> = {
  printing: 'Printing',
  preparing: 'Preparing',
  paused: 'Paused',
  finished: 'Finished',
  failed: 'Print failed',
  canceled: 'Canceled',
  idle: 'Ready',
  unknown: 'Connected',
};

type Ctx = WidgetElementContext | null;

const whole = (c: number, ctx: Ctx) => {
  const f = ctx?.format.prefs?.temperatureUnit === 'F';
  return `${Math.round(f ? (c * 9) / 5 + 32 : c)}°`;
};
const left = (minutes: number, ctx: Ctx) =>
  minutes < 1
    ? 'almost done'
    : `${ctx?.format.duration(minutes * 60_000) ?? `${minutes} min`} left`;

function temperatures(r: Reading, ctx: Ctx) {
  const box = el('div', 'temps');
  const one = (name: string, t: Temperature | null | undefined) => {
    if (!t) return;
    const s = el('span');
    s.append(el('small', '', `${name} `), whole(t.now, ctx));
    if (t.target && Math.abs(t.target - t.now) > 2)
      s.append(el('i', '', ` / ${whole(t.target, ctx)}`));
    box.append(s);
  };
  if (r.nozzles.length > 1) {
    // As on the printer: the first is the right one.
    one('Left', r.nozzles[1]);
    one('Right', r.nozzles[0]);
  } else one('Nozzle', r.nozzles[0]);
  one('Bed', r.bed);
  one('Chamber', r.chamber);
  return box;
}

const RING = 2 * Math.PI * 17;
function spoolOf(s: Spool, slot: number) {
  const box = el('div', `spool${s.active ? ' active' : ''}`);
  if (s.color) box.style.setProperty('--spool', s.color);
  else box.style.setProperty('--spool', 'transparent');
  box.append(
    s.material
      ? svg(
          'svg',
          { viewBox: '0 0 40 40', 'aria-hidden': 'true' },
          svg('circle', { cx: 20, cy: 20, r: 17, class: 'rim' }),
          ...(s.left !== null
            ? [
                svg('circle', {
                  cx: 20,
                  cy: 20,
                  r: 17,
                  class: 'left',
                  transform: 'rotate(-90 20 20)',
                  'stroke-dasharray': `${(RING * s.left) / 100} ${RING}`,
                }),
              ]
            : []),
          svg('circle', { cx: 20, cy: 20, r: 13, class: 'roll' }),
          svg('circle', { cx: 20, cy: 20, r: 4.5, class: 'hole' }),
        )
      : svg(
          'svg',
          { viewBox: '0 0 40 40', 'aria-hidden': 'true' },
          svg('circle', { cx: 20, cy: 20, r: 15, class: 'none' }),
        ),
    el('div', 'cut', s.material ?? 'Empty'),
  );
  box.title = [
    `Slot ${slot}: ${s.material ?? 'empty'}`,
    s.left !== null ? `${s.left}% left` : null,
    s.active ? 'in use' : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return box;
}

function units(r: Reading) {
  const box = el('div', 'units');
  for (const u of r.units) {
    const unit = el('div', 'unit');
    const air =
      u.humidity !== null
        ? ` · ${u.humidity}% humidity`
        : u.dryness !== null
          ? ` · ${['wet', 'damp', 'fair', 'dry', 'very dry'][u.dryness - 1]}`
          : '';
    const spools = el('div', 'spools');
    spools.append(...u.spools.map((s, i) => spoolOf(s, i + 1)));
    unit.append(el('h4', 'cut', `${u.name}${air}`), spools);
    box.append(unit);
  }
  return box;
}

class PrinterCards extends HTMLElement {
  #data: PrintersData | null = null;
  #context: Ctx = null;
  #options: Record<string, unknown> = {};
  #queued = false;
  readonly #root = this.attachShadow({ mode: 'open' });

  get data() {
    return this.#data;
  }
  set data(v: PrintersData | null) {
    this.#data = v;
    this.#queue();
  }
  get context() {
    return this.#context;
  }
  set context(v: Ctx) {
    this.#context = v;
    this.#queue();
  }
  get options() {
    return this.#options;
  }
  set options(v: Record<string, unknown>) {
    this.#options = v ?? {};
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
      const scroll = this.#root.querySelector('.pad')?.scrollTop ?? 0;
      const pad = el('div', 'pad');
      const printers = this.#data?.printers ?? [];
      const all = el('div', `all${printers.length > 1 ? ' many' : ''}`);
      all.append(...printers.map((p) => this.#card(p)));
      pad.append(all);
      this.#root.replaceChildren(style, pad);
      if (scroll) pad.scrollTop = scroll;
    });
  }

  #card(p: PrinterView) {
    const ctx = this.#context;
    const r = p.reading;
    const card = el('section', `printer ${r?.state ?? 'off'}`);
    card.setAttribute('aria-label', p.name);
    const active = r?.units.flatMap((u) => u.spools).find((s) => s.active)?.color;
    card.style.setProperty('--spool', active ?? 'var(--colony-color-accent)');
    // The card is made anew at each refresh; the nozzle goes on where it was.
    card.style.setProperty('--since', `${-(Date.now() % 6400)}ms`);
    const facts = el('div', 'facts');
    const who = el('div', 'who');
    who.append(el('span', 'name cut', p.name), el('span', 'model', p.model));
    const big = el('div', 'big');
    const head = el('div', 'head');
    head.append(who, big);
    facts.append(head);
    if (!r) {
      big.classList.add('word');
      big.append(el('b', '', p.off ? 'Off' : 'Not connected'));
      facts.append(
        el('div', 'line', p.off ? 'It shows up here when you turn it on.' : (p.note ?? '')),
      );
      card.append(drawing(null), facts);
      return card;
    }

    const running = r.state === 'printing' || r.state === 'paused';
    if (running) {
      big.append(el('b', '', `${r.percent}%`));
      if (r.minutesLeft !== null) big.append(el('span', '', left(r.minutesLeft, ctx)));
    } else {
      big.classList.add('word');
      big.append(el('b', '', WORDS[r.state]));
      if (p.endedAt && ctx && r.state !== 'idle') {
        big.append(el('span', '', ctx.format.relative(p.endedAt)));
      }
    }
    if (running) {
      const track = el('div', 'track');
      track.setAttribute('role', 'progressbar');
      track.setAttribute('aria-label', `${p.name}: print progress`);
      track.setAttribute('aria-valuenow', String(r.percent));
      track.setAttribute('aria-valuemin', '0');
      track.setAttribute('aria-valuemax', '100');
      const fill = el('span', 'fill');
      fill.style.width = `${r.percent}%`;
      track.append(fill);
      facts.append(track);
    }
    if (r.job) {
      const job = el('div', 'cut', r.job);
      job.title = r.job;
      facts.append(job);
    }
    if (r.state === 'paused') {
      facts.append(el('div', 'stage', r.byChoice || !r.stage ? 'Paused' : `Paused: ${r.stage}`));
    } else if (r.stage) facts.append(el('div', 'stage', r.stage));
    if (running) {
      const parts = [
        r.layers !== null ? `Layer ${r.layer ?? 0} of ${r.layers}` : null,
        r.state === 'printing' && r.minutesLeft && ctx
          ? `done at ${ctx.format.time(Date.now() + r.minutesLeft * 60_000)}`
          : null,
        r.speed ? `${r.speed} speed` : null,
      ].filter(Boolean);
      if (parts.length) facts.append(el('div', 'line layer', parts.join(' · ')));
    }
    for (const t of r.troubles.filter((x) => x.severity !== 'info').slice(0, 3)) {
      const a = el('a', `problem cut ${t.severity}`, `${t.part}: code ${t.code}`);
      a.href = t.url;
      a.target = '_blank';
      a.rel = 'noreferrer';
      a.title = 'What Bambu Lab says about it';
      facts.append(a);
    }
    facts.append(temperatures(r, ctx));
    card.append(drawing(r), facts);
    if (this.#options.filament !== false && r.units.length) card.append(units(r));
    return card;
  }
}

/** A new picture this often, and through Cloudflare, whose terms don't allow video. */
const PICTURE_MS = 2_000;
const REMOTE_PICTURE_MS = 10_000;

const CAMERA_CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  .stage { position: relative; height: 100%; overflow: hidden; border-radius: inherit;
    background: var(--colony-color-surface-raised, var(--colony-color-surface)); }
  video, img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  .stage:fullscreen video, .stage:fullscreen img { object-fit: contain; }
  video { opacity: 0; }
  .live video { opacity: 1; }
  img[hidden] { display: none; }
  .note { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center;
    padding: var(--colony-space-4); padding-bottom: 48px; text-align: center; margin: 0; color: var(--colony-color-text-muted); }
  .picture .note, .live .note { display: none; }
  .bar { position: absolute; left: var(--colony-space-2); right: var(--colony-space-2); bottom: var(--colony-space-2);
    display: flex; align-items: center; gap: var(--colony-space-2); pointer-events: none; }
  .tag { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0;
    padding: var(--colony-space-1) var(--colony-space-2); border-radius: var(--colony-radius);
    background: color-mix(in srgb, var(--colony-color-surface) 82%, transparent); }
  .name { font-weight: var(--colony-weight-medium); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .state { flex: none; color: var(--colony-color-text-muted); font-size: var(--colony-text-xs); white-space: nowrap; font-variant-numeric: tabular-nums; }
  .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: var(--colony-color-text-muted); }
  .live .dot, .picture .dot { background: var(--colony-color-up); }
  button { pointer-events: auto; margin-left: auto; flex: none; display: grid; place-items: center;
    width: 32px; height: 32px; border: 0; border-radius: var(--colony-radius); cursor: pointer;
    color: inherit; background: color-mix(in srgb, var(--colony-color-surface) 82%, transparent); }
  button:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; }
`;

class CameraView extends HTMLElement {
  #data: CameraData | null = null;
  #context: Ctx = null;
  #options: Record<string, unknown> = {};
  #player: { stop(): void } | null = null;
  /** What is shown: another printer or option starts over. */
  #playing = '';
  #timer: ReturnType<typeof setTimeout> | undefined;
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
    const light = el('span', 'dot');
    light.setAttribute('aria-hidden', 'true');
    this.#note.setAttribute('role', 'status');
    const tag = el('div', 'tag');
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
  set context(v: Ctx) {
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
    // The picture fills the card to its edges.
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
    const ctx = this.#context;
    if (!this.isConnected || !ctx || !d) return;
    this.#name.textContent = d.name;
    this.#name.title = `${d.name} · ${d.model}`;
    this.#state.textContent =
      d.state === 'printing' || d.state === 'paused'
        ? [
            d.state === 'paused' ? 'paused' : null,
            `${d.percent}%`,
            d.minutesLeft !== null && d.state === 'printing' ? left(d.minutesLeft, ctx) : null,
          ]
            .filter(Boolean)
            .join(' · ')
        : d.state
          ? WORDS[d.state].toLowerCase()
          : '';
    if (d.hint) {
      this.#stop();
      return this.#say(d.hint);
    }
    // A visitor of a public board, when the widget allows it.
    if (d.picture && !ctx.load) return this.#show(d.picture);
    const key = `${d.name} ${d.kind} ${String(this.#options.signedOut)}`;
    if (this.#playing === key) return;
    this.#stop();
    this.#playing = key;
    this.#say('Connecting…');
    if (d.kind === 'pictures' && !ctx.load) return this.#say('Sign in to see this camera.');
    // Asked for pictures too: the core then says whether Colony is open through Cloudflare.
    this.#player =
      ctx.playVideo?.(this.#video, (s) => {
        if (this.#playing === key) this.#onState(s, d.kind);
      }) ?? null;
  }

  #onState(s: VideoState, kind: CameraData['kind']) {
    if (kind === 'pictures') {
      if (s.state === 'connecting') return;
      this.#player?.stop();
      this.#player = null;
      const every =
        s.state === 'unavailable' && s.reason === 'remote' ? REMOTE_PICTURE_MS : PICTURE_MS;
      return void this.#pictures(every);
    }
    this.#stage.classList.toggle('live', s.state === 'playing');
    if (s.state === 'connecting') this.#say('Connecting…');
    else if (s.state === 'retrying') this.#say(s.message || 'The video stopped. Trying again…');
    else if (s.state === 'unavailable') {
      this.#say(
        s.reason === 'remote'
          ? 'Colony is open through Cloudflare, which doesn’t allow live video. Open Colony by its address at home to see it.'
          : 'This browser can’t play this printer’s video.',
      );
    }
  }

  /** One after another, never two at a time, and none while nobody can see them. */
  async #pictures(every: number) {
    const playing = this.#playing;
    const started = Date.now();
    if (!document.hidden) {
      try {
        const r = await this.#context?.load?.<{ picture?: string }>({ picture: '1' });
        if (playing !== this.#playing) return;
        if (r?.picture) this.#show(r.picture);
      } catch (err) {
        if (playing !== this.#playing) return;
        this.#stage.classList.remove('picture');
        this.#img.hidden = true;
        this.#say(err instanceof Error ? err.message : String(err));
        every = Math.max(every, 10_000);
      }
    }
    clearTimeout(this.#timer);
    this.#timer = setTimeout(
      () => void this.#pictures(every),
      Math.max(250, every - (Date.now() - started)),
    );
  }

  #show(picture: string) {
    if (!picture.startsWith('data:image/jpeg;base64,')) return;
    this.#img.src = picture;
    this.#img.alt = `The camera of ${this.#data?.name ?? 'the printer'}`;
    this.#img.hidden = false;
    this.#stage.classList.add('picture');
  }

  #say(note: string) {
    this.#note.textContent = note;
    this.#video.setAttribute('aria-label', `Live video of ${this.#data?.name ?? 'the printer'}`);
  }

  #stop() {
    clearTimeout(this.#timer);
    this.#playing = '';
    this.#player?.stop();
    this.#player = null;
    this.#img.hidden = true;
    this.#stage.classList.remove('live', 'picture');
  }
}

if (!customElements.get('colony-bambu-printer')) {
  customElements.define('colony-bambu-printer', PrinterCards);
  customElements.define('colony-bambu-camera', CameraView);
}
