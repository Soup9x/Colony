import type { WidgetElementContext } from '@colony/sdk';
import type { Amount, Drive, DriveData, Gas } from './backend.ts';

/** The commute widget: the time, the way with its slow spots, and the car's gas next to it. */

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
const icon = (d: string) =>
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
  home: 'M4 11.5L12 4l8 7.5M6 10v10h12V10M10 20v-5h4v5',
  work: 'M4 8h16v11H4zM9 8V5h6v3M4 13h16',
  warn: 'M12 4l9 16H3zM12 10v4.5M12 17.2v.1',
  route:
    'M6 21a2 2 0 100-4 2 2 0 000 4zM8 19h8a3.5 3.5 0 000-7H8a3.5 3.5 0 010-7h8M18 7a2 2 0 100-4 2 2 0 000 4z',
};

const CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm);
    --soft: color-mix(in srgb, var(--colony-color-text) 74%, transparent); }
  * { box-sizing: border-box; }
  .box { container-type: size; height: 100%; border-radius: inherit; overflow: hidden; --tone: var(--colony-color-up);
    background: linear-gradient(120deg, color-mix(in srgb, var(--tone) 20%, transparent), transparent 62%); }
  .box.slow { --tone: var(--colony-color-degraded); }
  .box.bad { --tone: var(--colony-color-down); }
  .box.plain { background: none; }
  .in { height: 100%; padding: var(--colony-space-3) var(--colony-space-4); display: flex; flex-direction: column; gap: var(--colony-space-2); }
  .main { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: space-between; gap: var(--colony-space-4); }
  .time { min-width: 0; flex: 1; }
  .cut { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .where { font-weight: var(--colony-weight-bold); }
  .big { font-family: var(--colony-font-display); font-weight: var(--colony-weight-bold); font-size: 2.9rem; line-height: 1.05; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .big small { font-size: 0.42em; font-weight: var(--colony-weight-medium); margin-inline: 0.2em 0.35em; }
  .how { display: flex; align-items: center; gap: var(--colony-space-2); font-weight: var(--colony-weight-medium); }
  .how i { flex: none; width: 9px; height: 9px; border-radius: 50%; background: var(--tone); }
  .sub { font-size: var(--colony-text-xs); color: var(--soft); }
  .gas { flex: none; height: 100%; max-height: 118px; max-width: 34%; aspect-ratio: 1.16; display: block; }
  .gas .track { stroke: color-mix(in srgb, var(--colony-color-text) 14%, transparent); }
  .gas .level { stroke: var(--colony-color-accent); transition: stroke-dasharray var(--colony-motion-slow) var(--colony-ease); }
  .gas.low .level { stroke: var(--colony-color-degraded); }
  .gas text { fill: var(--colony-color-text); text-anchor: middle; font-family: var(--colony-font-display); }
  .gas .value { font-size: 25px; font-weight: var(--colony-weight-bold); }
  .gas .small { font-size: 12.5px; fill: var(--soft); font-family: var(--colony-font-sans); }
  .way { flex: none; display: flex; align-items: center; gap: var(--colony-space-2); color: var(--soft); }
  .way > svg { flex: none; width: 18px; height: 18px; }
  .road { position: relative; flex: 1; height: 8px; border-radius: var(--colony-radius-pill); overflow: hidden;
    background: color-mix(in srgb, var(--colony-color-up) 55%, transparent); }
  .road.unplaced { background: color-mix(in srgb, var(--tone) 60%, transparent); }
  .road i { position: absolute; inset-block: 0; min-width: 8px; background: var(--colony-color-degraded); }
  .road i.bad { background: var(--colony-color-down); }
  .spots { display: none; flex: none; list-style: none; margin: 0; padding: 0; gap: var(--colony-space-1); }
  .spots li { display: flex; align-items: center; gap: var(--colony-space-2); }
  .spots i { flex: none; width: 9px; height: 9px; border-radius: 2px; background: var(--colony-color-degraded); }
  .spots i.bad { background: var(--colony-color-down); }
  .spots span { flex: 1; min-width: 0; }
  .spots b { flex: none; font-weight: var(--colony-weight-bold); font-variant-numeric: tabular-nums; }
  .note { margin: 0; flex: none; display: flex; align-items: center; gap: var(--colony-space-2); font-size: var(--colony-text-xs); color: var(--soft); }
  .note svg { flex: none; width: 15px; height: 15px; color: var(--colony-color-degraded); }
  .foot { flex: none; display: flex; justify-content: space-between; gap: var(--colony-space-2); font-size: var(--colony-text-xs); color: var(--soft); }
  .foot .cut:last-child { flex: none; }
  .welcome { margin: auto; display: flex; flex-direction: column; align-items: center; gap: var(--colony-space-2); text-align: center; max-width: 34em; }
  .welcome p { margin: 0; color: var(--soft); }
  .welcome strong { font-family: var(--colony-font-display); font-size: var(--colony-text-lg); }
  .disc { width: 44px; height: 44px; display: grid; place-items: center; border-radius: 50%; color: var(--colony-color-accent-text);
    background: color-mix(in srgb, var(--colony-color-accent) 16%, transparent); }
  .disc svg { width: 24px; height: 24px; }
  @container (min-height: 240px) { .spots { display: grid; } .big { font-size: 3.4rem; } }
  @container (max-height: 175px) { .disc { display: none; } }
  @container (max-width: 380px) { .in { padding: var(--colony-space-3); } .big { font-size: 2.4rem; } }
  @container (max-width: 290px) { .gas, .via { display: none; } }
  @container (min-width: 291px) { .foot .gasline { display: none; } }
`;

const amount = (a: Amount) => `${a.value.toLocaleString('en-US')} ${a.unit}`;

/** Half a circle and a bit, as in the Ford car widget: the whole arc is the whole tank. */
function gauge(g: Gas) {
  const arc = 'M 22.5 84 A 44 44 0 1 1 93.5 84';
  const stroke = { d: arc, fill: 'none', 'stroke-width': 10, 'stroke-linecap': 'round' };
  const text = (cls: string, y: number, t: string) => {
    const e = svg('text', { class: cls, x: 58, y });
    e.textContent = t;
    return e;
  };
  const e = svg(
    'svg',
    { class: `gas${g.low ? ' low' : ''}`, viewBox: '0 0 116 104', role: 'img' },
    svg('path', { ...stroke, class: 'track' }),
    ...(g.percent
      ? [
          svg('path', {
            ...stroke,
            class: 'level',
            pathLength: 100,
            'stroke-dasharray': `${g.percent} 200`,
          }),
        ]
      : []),
    text('value', 60, g.percent === null ? amount(g.range!) : `${g.percent}%`),
    text('small', 78, g.percent !== null && g.range ? amount(g.range) : 'left'),
    text('small', 101, 'Gas'),
  );
  e.setAttribute('aria-label', gasWords(g));
  const title = svg('title', {});
  title.textContent = gasWords(g);
  e.prepend(title);
  return e;
}
const gasWords = (g: Gas) =>
  `${g.car}: gas${g.percent === null ? '' : ` ${g.percent}%`}${g.range ? `, about ${amount(g.range)} left` : ''}`;

function howLong(d: Drive): string {
  const n = Math.abs(d.extraMinutes);
  if (!d.comparedTo) return 'With the traffic of right now';
  const than = d.comparedTo === 'usual' ? 'than usual' : 'than on empty roads';
  if (n < 2) return d.comparedTo === 'usual' ? 'As usual' : 'No delays';
  return `${n} min ${d.extraMinutes > 0 ? 'longer' : 'shorter'} ${than}`;
}

const KIND = { jam: 'Traffic jam', roadwork: 'Road work', closure: 'Closed road', other: 'Delay' };
type Slow = Drive['slow'][number];
const slowWords = (s: Slow) => `${KIND[s.kind]}${s.road ? ` on ${s.road}` : ''}`;
const isBad = (s: Slow) => s.bad || s.kind === 'closure';

function note(text: string) {
  const p = el('p', 'note');
  p.title = text;
  p.append(icon(ICON.warn), el('span', 'cut', text));
  return p;
}

class DriveWidget extends HTMLElement {
  #data: DriveData | null = null;
  #context: WidgetElementContext | null = null;
  readonly #box = el('div', 'box');
  readonly #in = el('div', 'in');

  constructor() {
    super();
    const style = el('style');
    style.textContent = CSS;
    this.#box.append(this.#in);
    this.attachShadow({ mode: 'open' }).append(style, this.#box);
  }

  set data(v: DriveData | null) {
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
  }

  #draw() {
    const d = this.#data;
    if (!d) return;
    const v = d.drive;
    this.#box.className = `box ${v ? v.level : 'plain'}`;
    if (!v) return this.#in.replaceChildren(this.#welcome(d));

    const time = el('div', 'time');
    const where = el('div', 'where cut', `${d.from} to ${d.to}`);
    const big = el('div', 'big');
    const hours = Math.floor(v.minutes / 60);
    if (hours) big.append(String(hours), el('small', '', 'h'));
    big.append(String(v.minutes % 60), el('small', '', 'min'));
    const how = el('div', 'how');
    how.append(el('i'), el('span', 'cut', howLong(v)));
    const arrive = this.#context?.format
      ? el('div', 'sub cut', `Leave now, there at ${this.#context.format.time(v.arriveAt)}`)
      : null;
    time.append(where, big, how, ...(arrive ? [arrive] : []));
    const main = el('div', 'main');
    main.append(time, ...(d.gas ? [gauge(d.gas)] : []));

    const foot = el('div', 'foot');
    const way = el('span', 'cut', amount(v.distance));
    if (v.via) way.append(el('span', 'via', ` via ${v.via}`));
    foot.append(way);
    if (d.gas) foot.append(el('span', 'cut gasline', this.#gasLine(d.gas)));
    // TomTom asks to be named.
    foot.append(el('span', 'cut', 'TomTom'));

    const out: Node[] = [main, this.#road(d, v)];
    if (v.slow.length) out.push(this.#slow(v));
    if (d.gas?.short) out.push(note('Not enough gas to get there and back'));
    if (d.note) out.push(note(`${d.note} From ${this.#ago(v.at)}.`));
    out.push(foot);
    this.#in.replaceChildren(...out);
  }

  #ago = (at: string) => this.#context?.format?.relative(at) ?? 'earlier';
  #gasLine = (g: Gas) => (g.percent === null ? `Gas ${amount(g.range!)}` : `Gas ${g.percent}%`);

  /** The way as a line, with its slow spots where they are. */
  #road(d: DriveData, v: Drive) {
    const way = el('div', 'way');
    const placed = v.slow.filter((s) => s.from !== null && s.to !== null);
    const road = el('div', `road${v.level !== 'ok' && !placed.length ? ' unplaced' : ''}`);
    road.setAttribute('role', 'img');
    road.setAttribute(
      'aria-label',
      v.slow.length
        ? `Slow spots: ${v.slow.map((s) => `${slowWords(s)}, ${s.minutes} min`).join('; ')}`
        : 'No slow spots',
    );
    for (const s of placed) {
      const mark = el('i', isBad(s) ? 'bad' : '');
      mark.style.insetInlineStart = `${Math.min(97, s.from! * 100)}%`;
      mark.style.width = `${Math.max(0, s.to! - s.from!) * 100}%`;
      mark.title = `${slowWords(s)}: ${s.minutes} min`;
      road.append(mark);
    }
    way.append(icon(d.back ? ICON.work : ICON.home), road, icon(d.back ? ICON.home : ICON.work));
    return way;
  }

  /** The worst few, in the order they are met. */
  #slow(v: Drive) {
    const ul = el('ul', 'spots');
    const worst = [...v.slow]
      .sort(
        (a, b) =>
          Number(b.kind === 'closure') - Number(a.kind === 'closure') || b.minutes - a.minutes,
      )
      .slice(0, 3);
    for (const s of v.slow.filter((x) => worst.includes(x))) {
      const li = el('li');
      li.append(el('i', isBad(s) ? 'bad' : ''), el('span', 'cut', slowWords(s)));
      if (s.minutes) li.append(el('b', '', `+${s.minutes} min`));
      ul.append(li);
    }
    return ul;
  }

  #welcome(d: DriveData) {
    const admin = !!this.#context?.runAction && !this.#context.readOnly;
    const box = el('div', 'welcome');
    const disc = el('span', 'disc');
    disc.append(icon(ICON.route));
    const [title, text] =
      d.state === 'key'
        ? [
            'Add a TomTom key',
            admin
              ? "It's free and tells Colony about the traffic."
              : 'An admin can do this in the module settings.',
          ]
        : d.state === 'places'
          ? [
              'Where do you drive?',
              admin
                ? "Pick both addresses from the list in this widget's settings."
                : "An admin can add the addresses in this widget's settings.",
            ]
          : ['No drive time yet', d.note ?? 'Waiting for TomTom.'];
    box.append(disc, el('strong', '', title), el('p', '', text));
    if (admin && d.state === 'key') {
      const b = document.createElement('colony-button');
      b.setAttribute('variant', 'primary');
      b.setAttribute('size', 'sm');
      b.textContent = 'Open settings';
      b.addEventListener('click', () => this.#context?.navigate('/admin/modules/commute'));
      box.append(b);
    }
    return box;
  }
}

export function register() {
  if (!customElements.get('colony-commute-drive'))
    customElements.define('colony-commute-drive', DriveWidget);
}
