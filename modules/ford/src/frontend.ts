import type { PageElementContext, WidgetElementContext } from '@colony/sdk';
import type { AccountData, Amount, CarData } from './backend.ts';

/** The car widget (gas gauge, figures, the car from above) and the page to connect it. */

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
const line = (d: string) =>
  svg(
    'svg',
    {
      viewBox: '0 0 24 24',
      'aria-hidden': 'true',
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 2,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    },
    svg('path', { d }),
  );

const ICON = {
  road: 'M5 20L9 4M19 20L15 4M12 5v2M12 11v2M12 17v2',
  oil: 'M12 3.5c3.5 4.3 5.5 7.1 5.5 10a5.5 5.5 0 01-11 0c0-2.9 2-5.7 5.5-10z',
  battery: 'M4 8h16v11H4zM7 8V5.5M17 8V5.5M7 13h3M14 13h3M15.5 11.5v3',
  tire: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 8.5a3.5 3.5 0 100 7 3.5 3.5 0 000-7z',
  lock: 'M6 11h12v9H6zM8.5 11V7.5a3.5 3.5 0 017 0V11',
  unlock: 'M6 11h12v9H6zM8.5 11V7.5a3.5 3.5 0 016.8-1.2',
  warn: 'M12 4l9 16H3zM12 10v4.5M12 17.2v.1',
  car: 'M4 16.5H3v-4.2l2.4-1L7.6 7h7.8l3 4.3 2.6 1v4.2h-1.5M9.5 16.5h5M6.8 14.8a2 2 0 100 4 2 2 0 000-4zM17.2 14.8a2 2 0 100 4 2 2 0 000-4z',
};

/** Ford's paint names, by the words in them, for the drawing and a hint of it behind the text. */
const PAINT: [RegExp, string][] = [
  [/BLACK|EBONY|AGATE/, '#2b2e34'],
  [/WHITE|PLATINUM|OM 22.5FORD/, '#e8e9ea'],
  [/SILVER|INGOT|ICONIC/, '#b4b8bd'],
  [/MAGNETIC|GR[AE]Y|GUARD|STONE|CARBON/, '#6c737c'],
  [/RED|RUBY|MAROON|BURGUNDY|VELVET/, '#a3222b'],
  [/BLUE|VELOCITY/, '#2a62ac'],
  [/GREEN/, '#3d6b4f'],
  [/YELLOW|GOLD/, '#d9b23a'],
  [/ORANGE|COPPER|BRONZE/, '#b5622c'],
];
const paintOf = (name: string) => PAINT.find(([words]) => words.test(name.toUpperCase()))?.[1];

/** From this height on there's room for the car from above. */
const TALL = 300;

const CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm);
    --soft: color-mix(in srgb, var(--colony-color-text) 74%, transparent); }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  .box { container-type: size; height: 100%; border-radius: inherit; overflow: hidden;
    background: linear-gradient(120deg, color-mix(in srgb, var(--paint, transparent) 26%, transparent), transparent 62%); }
  .in { height: 100%; padding: var(--colony-space-3); display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .main { flex: 1; min-height: 0; display: flex; align-items: center; gap: var(--colony-space-4); }
  .gauge { flex: none; height: 100%; max-height: 148px; max-width: 44%; aspect-ratio: 1.16; display: block; }
  .gauge .track { stroke: color-mix(in srgb, var(--colony-color-text) 14%, transparent); }
  .gauge .level { stroke: var(--colony-color-accent); transition: stroke-dasharray var(--colony-motion-slow) var(--colony-ease); }
  .gauge.low .level { stroke: var(--colony-color-degraded); }
  .gauge text { fill: var(--colony-color-text); text-anchor: middle; font-family: var(--colony-font-display); }
  .gauge .big { font-size: 27px; font-weight: var(--colony-weight-bold); }
  .gauge .small { font-size: 10.5px; fill: var(--soft); font-family: var(--colony-font-sans); }
  .gauge .end { font-size: 10px; fill: var(--soft); }
  .info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .name { font-family: var(--colony-font-display); font-size: var(--colony-text-lg); font-weight: var(--colony-weight-bold); line-height: 1.2;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sub { font-size: var(--colony-text-xs); color: var(--soft); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(88px, 1fr)); gap: var(--colony-space-1) var(--colony-space-2); }
  .fact { display: flex; align-items: center; gap: var(--colony-space-2); min-width: 0; }
  .fact svg { flex: none; width: 18px; height: 18px; color: var(--soft); }
  .fact div { min-width: 0; line-height: 1.2; }
  .fact b, .fact span { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .fact b { font-weight: var(--colony-weight-bold); font-variant-numeric: tabular-nums; }
  .fact span { font-size: var(--colony-text-xs); color: var(--soft); }
  .fact.low svg, .fact.low b { color: var(--colony-color-degraded); }
  .above { flex: 1.2; min-height: 0; display: flex; justify-content: center; }
  .above svg { height: 100%; max-width: 100%; }
  .above text { fill: var(--colony-color-text); font-size: 13px; font-weight: 600; font-family: var(--colony-font-sans); }
  .above .unit { font-size: 9px; font-weight: 400; fill: var(--soft); }
  .above .low { fill: var(--colony-color-degraded); }
  .above .rubber { fill: color-mix(in srgb, var(--colony-color-text) 55%, var(--colony-color-surface)); }
  .above .rubber.low { fill: var(--colony-color-degraded); }
  .above .body { fill: var(--paint, var(--colony-color-unknown)); stroke: color-mix(in srgb, var(--colony-color-text) 40%, transparent); stroke-width: 0.8; }
  .above .open { stroke: var(--colony-color-degraded); stroke-width: 1.4; }
  /* A car is lit the same in a light and a dark theme, so these don't follow it. */
  .above .dark { stop-color: black; stop-opacity: 0.38; }
  .above .none { stop-color: black; stop-opacity: 0; }
  .above .light { stop-color: white; stop-opacity: 0.13; }
  .above .glass { fill: color-mix(in srgb, black 80%, var(--paint, var(--colony-color-unknown))); stroke: color-mix(in srgb, white 22%, transparent); stroke-width: 0.6; }
  .above .inside, .above .grille, .above .fin { fill: color-mix(in srgb, black 82%, transparent); }
  .above .roof { fill: color-mix(in srgb, white 9%, transparent); }
  .above :is(.seam, .crease, .shine, .handle, .wiper) { fill: none; stroke-width: 0.8; stroke-linecap: round; stroke-linejoin: round; }
  .above .seam { stroke: color-mix(in srgb, black 55%, transparent); }
  .above .crease { stroke: color-mix(in srgb, black 22%, transparent); }
  .above .shine { stroke: color-mix(in srgb, white 30%, transparent); }
  .above .handle { stroke: color-mix(in srgb, white 65%, transparent); stroke-width: 1.2; }
  .above .wiper { stroke: color-mix(in srgb, white 35%, transparent); }
  .above .headlight { fill: color-mix(in srgb, white 88%, var(--colony-color-accent)); stroke: color-mix(in srgb, black 45%, transparent); stroke-width: 0.6; }
  .above .taillight { fill: var(--colony-color-down); stroke: color-mix(in srgb, black 45%, transparent); stroke-width: 0.6; }
  .line { margin: 0; flex: none; display: flex; align-items: center; gap: var(--colony-space-2); font-size: var(--colony-text-xs); color: var(--soft); }
  .line svg { flex: none; width: 15px; height: 15px; color: var(--colony-color-degraded); }
  .line span { overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .welcome { margin: auto; display: flex; flex-direction: column; align-items: center; gap: var(--colony-space-2); text-align: center; max-width: 34em; }
  .welcome p { margin: 0; color: var(--soft); }
  .welcome strong { font-family: var(--colony-font-display); font-size: var(--colony-text-lg); }
  .disc { width: 44px; height: 44px; display: grid; place-items: center; border-radius: 50%; color: var(--colony-color-accent-text);
    background: color-mix(in srgb, var(--colony-color-accent) 16%, transparent); }
  .disc svg { width: 24px; height: 24px; }
  @container (max-height: 175px) { .disc { display: none; } .info { gap: var(--colony-space-1); } }
  @container (max-width: 380px) { .main { gap: var(--colony-space-3); } .gauge { max-width: 40%; }
    .fact svg { display: none; } .facts { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  @container (max-width: 250px) {
    .main { flex-direction: column; gap: 0; }
    .gauge { flex: 1; min-height: 0; max-width: 100%; height: auto; }
    .info { flex: none; width: 100%; text-align: center; } .facts { display: none; }
  }
`;

const amount = (a: Amount) => `${a.value.toLocaleString('en-US')} ${a.unit}`;

/** Half a circle and a bit, from E (empty) to F (full): the whole arc is the whole tank. */
function gauge(d: CarData) {
  const arc = 'M 22.5 84 A 44 44 0 1 1 93.5 84';
  const percent = d.fuel?.percent ?? 0;
  const stroke = { d: arc, fill: 'none', 'stroke-width': 10, 'stroke-linecap': 'round' };
  const text = (cls: string, x: number, y: number, t: string) => {
    const e = svg('text', { class: cls, x, y });
    e.textContent = t;
    return e;
  };
  const e = svg(
    'svg',
    { class: `gauge${d.fuel?.low ? ' low' : ''}`, viewBox: '0 0 116 100', role: 'img' },
    svg('path', { ...stroke, class: 'track' }),
    ...(percent > 0
      ? [
          svg('path', {
            ...stroke,
            class: 'level',
            pathLength: 100,
            'stroke-dasharray': `${percent} 200`,
          }),
        ]
      : []),
    text('end', 23, 99, 'E'),
    text('end', 93, 99, 'F'),
    text('big', 58, 62, d.fuel ? `${percent}%` : '—'),
    text('small', 58, 77, d.range ? amount(d.range) : 'gas'),
  );
  e.setAttribute(
    'aria-label',
    d.fuel
      ? `Gas ${percent}%${d.range ? `, about ${amount(d.range)} left` : ''}`
      : 'The car reports no gas level',
  );
  return e;
}

/** The left half of what is the same on both sides; the right half is its mirror image. */
const HALF: [string, string][] = [
  ['crease', 'M86 20C84 32 82 45 81.5 57M94 18L92.5 54'],
  ['shine', 'M72 48C73.5 78 73 108 71.5 146'],
  ['glass', 'M76 66L81.5 84L81 101H74.500C74 88 74.5 75 76 66z'],
  ['glass', 'M74.5 104H81L80.5 121L77 137C75 127 74.5 115 74.5 104z'],
  ['seam', 'M69.7 66H75.500M70 102.500H74.500M69.3 125C71 127 73 128 75.5 128'],
  ['handle', 'M72 93.500V99M72 117V121.5'],
  ['headlight', 'M72.5 20C74.5 13 80 9.5 87.5 8.500L85.5 12.500C80 14 76 18 73.5 26z'],
  ['taillight', 'M70.5 154C71 164 75 171 83.5 173L85.5 169C79 167 76 162 75.5 153z'],
];
/** What the car has once. */
const MIDDLE: [string, string][] = [
  ['grille', 'M89.5 7.300C96 6.3 104 6.3 110.5 7.300L108 10.800C103 10 97 10 92 10.800z'],
  ['seam', 'M75.5 58L76.5 27C82 16.5 118 16.5 123.5 27L124.5 58'],
  ['seam', 'M77.5 146C80 152 79 160 79.5 166C90 170 110 170 120.5 166C121 160 120 152 122.5 146'],
  ['glass', 'M77 63C90 56 110 56 123 63L117 83C108 79.5 92 79.5 83 83z'],
  ['glass', 'M82.5 123.500C92 126.5 108 126.5 117.5 123.500L122 142C110 147 90 147 78 142z'],
  ['wiper', 'M86 61.500L99 66M102 60.500L114 64.5'],
  ['roof', 'M83 84.500C92 81 108 81 117 84.500L118 121C108 124 92 124 82 121z'],
  ['fin', 'M100 114L98.8 120H101.200z'],
];
const BODY =
  'M100 5C86 5 76 8 72 17C69 24 68 32 68 44L69 64C70 80 70 100 69 114C68 126 68 138 69 150C70 163 75 172 84 174Q92 175.5 100 175.500Q108 175.5 116 174C125 172 130 163 131 150C132 138 132 126 131 114C130 100 130 80 131 64L132 44C132 32 131 24 128 17C124 8 114 5 100 5z';
const MIRROR = 'M70 67C66 64.5 62 65 61 68.500C61 71 63 71.5 70 71z';
/** The opened lids, seen from above: what's under them, and the lid standing up. */
const LIDS: Record<string, [string, string]> = {
  Hood: [
    'M76 56L77 27C83 17 117 17 123 27L124 56C110 51 90 51 76 56z',
    'M76 56L75 45C88 38 112 38 125 45L124 56C110 51 90 51 76 56z',
  ],
  Trunk: [
    'M78.5 147C80.5 152 79.5 160 80 165.500C90 169.5 110 169.5 120 165.500C120.5 160 119.5 152 121.5 147C110 151 90 151 78.5 147z',
    'M78.5 147C90 151 110 151 121.5 147L122.5 153C110 158 90 158 77.5 153z',
  ],
};
/** Ford names some front doors by who sits there: the driver is on the left, as in North America. */
const DOOR_AT: Record<string, { left: boolean; front: boolean }> = {
  'Front left door': { left: true, front: true },
  "Driver's door": { left: true, front: true },
  'Front right door': { left: false, front: true },
  'Front passenger door': { left: false, front: true },
  'Rear left door': { left: true, front: false },
  'Rear right door': { left: false, front: false },
};
const FLIP = 'translate(200 0) scale(-1 1)';
const shape = ([cls, d]: [string, string]) => svg('path', { class: cls, d });

/** One side of the car, drawn as the left one: mirror and any open doors. */
function side(left: boolean, open: string[]) {
  const has = (front: boolean) =>
    open.some((name) => DOOR_AT[name]?.left === left && DOOR_AT[name].front === front);
  const door = (y: number, length: number, ...more: Node[]) => [
    svg('path', { class: 'inside', d: `M69.5 ${y}H75V${y + length}H69.500z` }),
    svg(
      'g',
      { transform: `rotate(52 70 ${y})` },
      svg('rect', { class: 'body open', x: 68.5, y, width: 5, height: length, rx: 1.8 }),
      svg('rect', { class: 'glass', x: 70.1, y: y + 7, width: 1.8, height: length - 10, rx: 0.9 }),
      ...more,
    ),
  ];
  const mirror = svg('path', { class: 'body', d: MIRROR });
  return svg(
    'g',
    left ? {} : { transform: FLIP },
    ...HALF.map(shape),
    ...(has(true) ? door(66, 36, mirror) : [mirror]),
    ...(has(false) ? door(102.5, 24) : []),
  );
}

/** The car from above, front up, with each tire's pressure next to it and what's open. */
function above(d: CarData) {
  const at = { FL: [64, 30], FR: [126, 30], RL: [64, 120], RR: [126, 120] } as const;
  const open = d.open ?? [];
  const wheels = (Object.keys(at) as (keyof typeof at)[]).flatMap((w) => {
    const [x, y] = at[w];
    const t = d.tires.find((v) => v.wheel === w);
    const low = t?.low ? ' low' : '';
    const out: Node[] = [
      svg('rect', { class: `rubber${low}`, x, y, width: 10, height: 27, rx: 3 }),
    ];
    if (t) {
      const left = w.endsWith('L');
      const place = { x: left ? 56 : 144, 'text-anchor': left ? 'end' : 'start' };
      const big = svg('text', { ...place, class: low.trim(), y: y + 14 });
      big.textContent = t.pressure ? String(t.pressure.value) : t.low ? 'Low' : 'OK';
      const unit = svg('text', { ...place, class: 'unit', y: y + 25 });
      unit.textContent = t.pressure?.unit ?? '';
      out.push(big, unit);
    }
    return out;
  });
  const stop = (offset: number, cls: string) => svg('stop', { offset, class: cls });
  const box = el('div', 'above');
  const drawing = svg(
    'svg',
    { viewBox: '0 0 200 180', role: 'img' },
    // Light from above: the sides of the car fall away into shade.
    svg(
      'linearGradient',
      { id: 'round' },
      stop(0, 'dark'),
      stop(0.16, 'none'),
      stop(0.5, 'light'),
      stop(0.84, 'none'),
      stop(1, 'dark'),
    ),
    ...wheels,
    svg('path', { class: 'body', d: BODY }),
    svg('path', { d: BODY, fill: 'url(#round)' }),
    ...MIDDLE.map(shape),
    side(true, open),
    side(false, open),
    ...open.flatMap((name) => {
      const lid = LIDS[name];
      return lid ? [shape(['inside', lid[0]]), shape(['body open', lid[1]])] : [];
    }),
  );
  const said = [
    ...(d.tires.length
      ? [
          `Tire pressure: ${d.tires.map((t) => `${WHERE[t.wheel]} ${t.pressure ? amount(t.pressure) : t.low ? 'low' : 'OK'}`).join(', ')}`,
        ]
      : []),
    ...(open.length ? [`Open: ${open.join(', ')}`] : []),
  ];
  drawing.setAttribute('aria-label', said.join('. ') || 'The car from above');
  box.append(drawing);
  return box;
}
const WHERE = { FL: 'front left', FR: 'front right', RL: 'rear left', RR: 'rear right' };

function fact(icon: string, value: string, label: string, low = false) {
  const f = el('div', `fact${low ? ' low' : ''}`);
  f.title = `${label}: ${value}`;
  const words = el('div');
  words.append(el('b', '', value), el('span', '', label));
  f.append(line(icon), words);
  return f;
}

function note(text: string) {
  const p = el('p', 'line');
  p.title = text;
  p.append(line(ICON.warn), el('span', '', text));
  return p;
}

class CarWidget extends HTMLElement {
  #data: CarData | null = null;
  #context: WidgetElementContext | null = null;
  #tall = false;
  readonly #sizes = new ResizeObserver(() => {
    const tall = this.clientHeight >= TALL;
    if (tall === this.#tall) return;
    this.#tall = tall;
    this.#draw();
  });
  readonly #box = el('div', 'box');
  readonly #in = el('div', 'in');

  constructor() {
    super();
    const style = el('style');
    style.textContent = CSS;
    this.#box.append(this.#in);
    this.attachShadow({ mode: 'open' }).append(style, this.#box);
  }

  set data(v: CarData | null) {
    this.#data = v;
    this.#draw();
  }
  set context(v: WidgetElementContext | null) {
    this.#context = v;
    this.#draw();
  }
  connectedCallback() {
    // The background goes up to the card's edges.
    this.dataset.bleed = '';
    this.#sizes.observe(this);
  }
  disconnectedCallback() {
    this.#sizes.disconnect();
  }

  #draw() {
    const d = this.#data;
    if (!d) return;
    const paint = d.state === 'ok' ? paintOf(d.color) : undefined;
    if (paint) this.#box.style.setProperty('--paint', paint);
    else this.#box.style.removeProperty('--paint');
    if (d.state !== 'ok') return this.#in.replaceChildren(this.#welcome(d));

    const main = el('div', 'main');
    const info = el('div', 'info');
    const head = el('div');
    const name = el('div', 'name', d.name);
    name.title = d.name;
    const when =
      d.at && this.#context?.format
        ? `Reported ${this.#context.format.relative(d.at)}`
        : 'Last report';
    const sub = el('div', 'sub', d.engineOn ? `Engine on · ${when}` : when);
    sub.title = 'When the car last sent something to Ford. A parked car can stay quiet for days.';
    head.append(name, sub);
    info.append(head, this.#facts(d));
    main.append(gauge(d), info);

    const out: Node[] = [main];
    if (this.#tall && (d.tires.length || d.open)) out.push(above(d));
    if (d.warnings.length) out.push(note(d.warnings.join(', ')));
    if (d.note) out.push(note(d.note));
    this.#in.replaceChildren(...out);
  }

  #facts(d: CarData) {
    const facts = el('div', 'facts');
    if (d.odometer) facts.append(fact(ICON.road, amount(d.odometer), 'Mileage'));
    if (d.tiresLow !== null)
      facts.append(fact(ICON.tire, d.tiresLow ? 'Low' : 'OK', 'Tires', d.tiresLow));
    if (d.oil) facts.append(fact(ICON.oil, `${d.oil.percent}%`, 'Oil life', d.oil.low));
    if (d.battery) facts.append(fact(ICON.battery, d.battery.text, 'Battery', d.battery.low));
    if (d.open?.length)
      facts.append(
        fact(ICON.unlock, d.open.length === 1 ? d.open[0]! : `${d.open.length} open`, 'Open', true),
      );
    else if (d.locked !== null)
      facts.append(
        fact(
          d.locked ? ICON.lock : ICON.unlock,
          d.locked ? 'Locked' : 'Unlocked',
          'Doors',
          !d.locked,
        ),
      );
    return facts;
  }

  #welcome(d: CarData) {
    const admin = !!this.#context?.runAction && !this.#context.readOnly;
    const box = el('div', 'welcome');
    const disc = el('span', 'disc');
    disc.append(line(ICON.car));
    const setup = d.state === 'setup';
    box.append(
      disc,
      el('strong', '', setup ? 'Connect your Ford' : 'Waiting for the car'),
      el(
        'p',
        '',
        !setup
          ? (d.note ?? 'Ford is asked every ten minutes.')
          : admin
            ? 'See its gas, range, tires and more right here.'
            : 'An admin can do this on the Ford account page.',
      ),
    );
    if (admin && (setup || d.expired)) {
      const b = button(setup ? 'Connect' : 'Sign in', 'primary', () =>
        this.#context?.navigate('/admin/m/ford/connect'),
      );
      b.setAttribute('size', 'sm');
      box.append(b);
    }
    return box;
  }
}

// ---- the account page --------------------------------------------------------------------------

const PAGE_CSS = `
  :host { display: block; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  .page { display: flex; flex-direction: column; gap: var(--colony-space-4); padding: var(--colony-space-4); max-width: 760px; }
  h2 { margin: 0; font-size: var(--colony-text-xl); font-weight: var(--colony-weight-medium); }
  h3 { margin: 0; font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  p { margin: 0; color: var(--colony-color-text-muted); }
  b { color: var(--colony-color-text); font-weight: var(--colony-weight-medium); }
  ol { margin: 0; padding-inline-start: 1.4em; color: var(--colony-color-text-muted); display: grid; gap: var(--colony-space-2); }
  a { color: var(--colony-color-accent-text); }
  .card { border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); background: var(--colony-color-surface);
    padding: var(--colony-space-4); display: flex; flex-direction: column; align-items: flex-start; gap: var(--colony-space-3); }
  .step { display: flex; align-items: center; gap: var(--colony-space-3); }
  .step > span { flex: none; width: 26px; height: 26px; display: grid; place-items: center; border-radius: 50%; font-weight: var(--colony-weight-medium);
    color: var(--colony-color-accent-text); background: color-mix(in srgb, var(--colony-color-accent) 16%, transparent); }
  .row { display: flex; align-items: center; flex-wrap: wrap; gap: var(--colony-space-2); width: 100%; }
  code { font-family: var(--colony-font-mono); background: var(--colony-color-surface-raised); padding: var(--colony-space-2) var(--colony-space-3);
    border-radius: var(--colony-radius); overflow-wrap: anywhere; user-select: all; }
  input[type='text'], input[type='password'] { flex: 1 1 260px; min-width: 0; font: inherit; color: var(--colony-color-text); background: var(--colony-color-bg);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); padding: var(--colony-space-2) var(--colony-space-3); }
  input:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 1px; }
  label.check { display: flex; align-items: flex-start; gap: var(--colony-space-2); color: var(--colony-color-text-muted); }
  .message { color: var(--colony-color-text); }
  .message.bad { color: var(--colony-color-down); }
`;

/** Where Ford sends the browser when it can't come back to Colony by itself. */
const LOOPBACK = 'http://localhost:8765/colony';
const PATH = '/m/ford/connect';
const secure = () => window.location.protocol === 'https:';

function button(text: string, variant: string, onClick: () => void) {
  const b = document.createElement('colony-button');
  b.setAttribute('variant', variant);
  b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

function step(n: number, title: string, ...body: Node[]) {
  const card = el('section', 'card');
  const head = el('div', 'step');
  head.append(el('span', '', String(n)), el('h3', '', title));
  card.append(head, ...body);
  return card;
}

/** Text with [bold] parts. */
function rich<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  ...parts: (string | [string] | Node)[]
) {
  const p = el(tag);
  p.append(...parts.map((x) => (Array.isArray(x) ? el('b', '', x[0]) : x)));
  return p;
}

function out(href: string, text: string) {
  const a = el('a', '', text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noreferrer';
  return a;
}

function input(type: string, label: string, max: number) {
  const i = el('input');
  i.type = type;
  i.setAttribute('aria-label', label);
  i.placeholder = label;
  i.maxLength = max;
  i.autocomplete = type === 'password' ? 'new-password' : 'off';
  i.spellcheck = false;
  return i;
}

class Connect extends HTMLElement {
  #data: AccountData | null = null;
  #context: PageElementContext | null = null;
  #returned = false;
  #busy = false;
  /** Ford comes back to this page itself, instead of the owner pasting an address. */
  #direct = secure();

  readonly #state = el('section', 'card');
  readonly #message = el('p', 'message');
  readonly #address = el('code');
  readonly #client = input('text', 'Client ID', 200);
  readonly #secret = input('password', 'Client Secret', 500);
  readonly #sign = button('Sign in with Ford', 'primary', () => void this.#start());
  readonly #link = out('#', "If no new tab opened, open Ford's page here.");
  readonly #paste = input('text', 'Address after signing in', 8000);
  readonly #finish = button('Finish', 'primary', () => this.#pasted());
  readonly #third: HTMLElement;
  readonly #steps: HTMLElement[];

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    const style = el('style');
    style.textContent = PAGE_CSS;
    const page = el('div', 'page');
    this.#message.setAttribute('role', 'status');
    this.#message.hidden = true;
    this.#state.hidden = true;

    const copy = button('Copy', 'secondary', () => {
      // The clipboard only exists on https; the address is selected by a click otherwise.
      void navigator.clipboard?.writeText(this.#redirect).then(() => {
        copy.textContent = 'Copied';
        setTimeout(() => (copy.textContent = 'Copy'), 2000);
      });
    });
    copy.hidden = !navigator.clipboard;
    const address = el('div', 'row');
    address.append(this.#address, copy);

    const outside = el('input');
    outside.type = 'checkbox';
    outside.checked = !this.#direct;
    outside.addEventListener('change', () => {
      this.#direct = !outside.checked;
      this.#mode();
    });
    const reach = el('label', 'check');
    reach.append(
      outside,
      "This Colony can't be reached from the internet (Ford checks the address, and refuses it then)",
    );
    reach.hidden = !secure();

    const how = el('ol');
    how.append(
      rich(
        'li',
        'Make a free developer account at ',
        out('https://developer.ford.com/', 'developer.ford.com'),
        '. In your name there, use only plain letters, digits and spaces: others make the next part fail.',
      ),
      rich(
        'li',
        'Register an app for ',
        out('https://developer.ford.com/developer-na', 'North America'),
        ' (or ',
        out('https://developer.ford.com/developer-eu', 'the EU'),
        ', ',
        out('https://developer.ford.com/developer-uk', 'the UK'),
        '), and say it is for ',
        ['personal use'],
        '. Any name and purpose will do, again in plain letters.',
      ),
      rich('li', 'Tick all ', ['vehicle types'], ' and all ', ['data categories'], '.'),
      rich('li', 'Enter exactly this as the ', ['redirect URL'], ':'),
    );

    const id = el('div', 'row');
    id.append(this.#client, this.#secret, this.#sign);
    this.#link.hidden = true;
    const paste = el('div', 'row');
    paste.append(this.#paste, this.#finish);
    this.#paste.placeholder = `${LOOPBACK}?state=…&code=…`;

    this.#third = step(
      3,
      'Bring back the address',
      rich(
        'p',
        'Your browser then shows a page that ',
        ["can't be reached"],
        '. That is expected. Copy the whole address of that page (it is very long) and paste it here.',
      ),
      paste,
    );
    this.#steps = [
      step(1, 'Register an app at Ford', how, address, reach),
      step(
        2,
        'Sign in',
        rich(
          'p',
          'Ford shows a ',
          ['Client ID'],
          ' and a ',
          ['Client Secret'],
          '. Paste both here, sign in with your ',
          ['FordPass account'],
          ', choose your car and approve. A new app needs about two hours at Ford before this works, sometimes longer.',
        ),
        id,
        this.#link,
      ),
      this.#third,
    ];
    page.append(
      el('h2', '', 'Ford account'),
      rich(
        'p',
        "Colony reads what your car reports through FordConnect Query, Ford's own service for car owners. It can only read: nothing here can start, lock or unlock the car. Colony doesn't keep where the car is.",
      ),
      this.#message,
      this.#state,
      ...this.#steps,
    );
    root.append(style, page);
    this.#mode();
  }

  get #redirect() {
    return this.#direct ? window.location.origin + PATH : LOOPBACK;
  }
  #mode() {
    this.#address.textContent = this.#redirect;
    this.#draw();
  }

  set data(v: AccountData | null) {
    this.#data = v;
    if (v?.clientId && !this.#client.value) this.#client.value = v.clientId;
    if (v?.connected) this.#secret.placeholder = 'Client Secret (blank to keep it)';
    this.#draw();
  }
  set context(v: PageElementContext | null) {
    this.#context = v;
    this.#draw();
    this.#back();
  }

  #say(message: string, bad = false) {
    this.#message.textContent = message;
    this.#message.classList.toggle('bad', bad);
    this.#message.hidden = !message;
  }

  async #run(action: string, params: Record<string, unknown>) {
    if (this.#busy || !this.#context?.runAction) return null;
    this.#busy = true;
    for (const b of [this.#sign, this.#finish]) b.toggleAttribute('loading', true);
    try {
      return await this.#context.runAction(`ford.${action}`, null, params);
    } catch (err) {
      this.#say((err as Error).message, true);
      return null;
    } finally {
      this.#busy = false;
      for (const b of [this.#sign, this.#finish]) b.removeAttribute('loading');
    }
  }

  async #start() {
    this.#say('');
    // Opened now, while the click still allows it; it goes to Ford once Colony answered.
    const tab = this.#direct ? null : window.open('', '_blank');
    if (tab) tab.opener = null;
    const r = await this.#run('connect', {
      clientId: this.#client.value.trim(),
      clientSecret: this.#secret.value.trim(),
      redirectUri: this.#redirect,
    });
    const url = (r?.data as { url?: string } | undefined)?.url;
    if (!url) return tab?.close();
    if (this.#direct) return window.location.assign(url);
    if (tab) tab.location.href = url;
    this.#link.href = url;
    this.#link.hidden = false;
    this.#paste.focus();
  }

  /** Back from Ford on this very page: finish, and take the code out of the address. */
  #back() {
    if (this.#returned || !this.#context?.runAction) return;
    this.#returned = true;
    const q = new URLSearchParams(window.location.search);
    if (!q.has('code') && !q.has('error')) return;
    window.history.replaceState(window.history.state, '', window.location.pathname);
    void this.#complete(q);
  }

  #pasted() {
    const raw = this.#paste.value.trim();
    const q = new URLSearchParams(raw.slice(raw.indexOf('?') + 1).split('#')[0]);
    if (!raw.includes('?') || !(q.has('code') || q.has('error')))
      return this.#say(
        `That isn't the whole address. It starts with ${LOOPBACK}? and is very long.`,
        true,
      );
    void this.#complete(q);
  }

  async #complete(q: URLSearchParams) {
    if (!q.has('code'))
      return this.#say(
        `Ford didn't approve it: ${q.get('error_description') ?? q.get('error')}. If the app is new, wait a few hours and sign in again.`,
        true,
      );
    this.#say('Finishing…');
    const r = await this.#run('finish', { code: q.get('code'), state: q.get('state') || '-' });
    if (!r) return;
    this.#paste.value = this.#secret.value = '';
    this.#link.hidden = true;
    this.#say(`${r.message ?? 'Connected.'} Add "Ford car" to a board to see it.`);
    this.#context?.refresh?.();
  }

  async #disconnect() {
    const r = await this.#run('disconnect', {});
    if (r?.status !== 'ok') return;
    this.#say('Disconnected.');
    this.#context?.refresh?.();
  }

  #draw() {
    const d = this.#data;
    const format = this.#context?.format;
    const admin = !!this.#context?.runAction;
    for (const s of this.#steps) s.hidden = !admin;
    this.#third.hidden = !admin || this.#direct;
    this.#state.hidden = !d?.connected;
    if (!d?.connected) return;
    const key = JSON.stringify([d, !!format, admin]);
    if (this.#state.dataset.key === key) return;
    this.#state.dataset.key = key;
    const until = d.until && format ? format.date(d.until) : '';
    this.#state.replaceChildren(
      el('h3', '', d.expired ? 'Sign in again' : `Connected: ${d.name ?? 'your Ford'}`),
      rich(
        'p',
        d.expired
          ? 'Ford no longer accepts this sign-in. Your app is still there: do step 2 again.'
          : `Ford ends every approval after a year, this one on ${until}. Colony reminds you two weeks before; then do step 2 again.`,
      ),
      ...(d.problem ? [rich('p', ['Last try: '], d.problem)] : []),
      ...(admin ? [button('Disconnect', 'secondary', () => void this.#disconnect())] : []),
    );
  }
}

export function register() {
  customElements.define('colony-ford-car', CarWidget);
  customElements.define('colony-ford-connect', Connect);
}
