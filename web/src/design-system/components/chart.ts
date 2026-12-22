import uPlot from 'uplot';
import uplotCss from 'uplot/dist/uPlot.min.css?inline';
import { BASE_CSS, esc, strings, trackStrings, untrackStrings } from './base.js';

export type ChartSeries = {
  label: string;
  values: (number | null)[];
  color?: string;
  unit?: string;
  /** Tint the area under the line (for a chart with one series). */
  fill?: boolean;
};
export type ChartData = {
  x: number[];
  series: ChartSeries[];
  /** The most the value can be (100%, a disk's size): the axis then runs from 0 to this. */
  max?: number;
  /** Without `max`: start the axis at 0 instead of at the lowest value. */
  zero?: boolean;
  /** Values as text, on the axis and in the legend (bytes, say), instead of `unit`. */
  format?: (v: number) => string;
  /** Axis steps in powers of two, so sizes in KiB/MiB/GiB get round labels. */
  binary?: boolean;
};

/** 1, 2, 4 … 2^50: axis steps for sizes in bytes. */
const BINARY_STEPS = Array.from({ length: 51 }, (_, i) => 2 ** i);

/**
 * <colony-chart height="160"> with property `data = { x: unixSeconds[], series: [...] }`.
 * Time-series line chart (uPlot). `max` fixes the axis to 0..max, so a line's height says how
 * much of the total is used; without it the axis follows the data. Colors come from tokens and re-read on theme changes.
 */
export class ColonyChart extends HTMLElement {
  static observedAttributes = ['height'];
  readonly #root = this.attachShadow({ mode: 'open' });
  #plot: uPlot | null = null;
  #data: ChartData = { x: [], series: [] };
  #resize: ResizeObserver | null = null;

  set data(v: ChartData) {
    const shapeChanged =
      !this.#plot ||
      v.series.length !== this.#data.series.length ||
      v.max !== this.#data.max ||
      v.zero !== this.#data.zero ||
      v.binary !== this.#data.binary ||
      Boolean(v.format) !== Boolean(this.#data.format) ||
      v.series.some((s, i) => s.label !== this.#data.series[i]?.label);
    this.#data = v;
    if (shapeChanged) this.#build();
    else this.#plot!.setData([v.x, ...v.series.map((s) => s.values)]);
  }
  get data() {
    return this.#data;
  }

  connectedCallback() {
    this.#root.innerHTML = `<style>${BASE_CSS}${uplotCss}
      :host { display: block; min-width: 0; }
      .u-legend { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
      .u-legend .u-marker { border-radius: 50%; }
      .empty { height: var(--h); display: grid; place-items: center; color: var(--colony-color-text-muted); font-size: var(--colony-text-sm); }
    </style><div class="wrap"></div>`;
    this.#resize = new ResizeObserver(() => this.#plot?.setSize(this.#size()));
    this.#resize.observe(this);
    trackStrings(this);
    this.#build();
  }

  disconnectedCallback() {
    untrackStrings(this);
    this.#resize?.disconnect();
    this.#plot?.destroy();
    this.#plot = null;
  }

  attributeChangedCallback() {
    this.#plot?.setSize(this.#size());
  }

  refreshStrings() {
    if (this.#data.series.length === 0) this.#build();
  }

  /** Call after a theme change to pick up new token colors. */
  refreshTheme() {
    this.#build();
  }

  #size() {
    return {
      width: Math.max(100, this.clientWidth),
      height: Number(this.getAttribute('height') ?? 160),
    };
  }

  #token(name: string) {
    // Without the token (not styled yet), the element's own text color.
    const style = getComputedStyle(this);
    return style.getPropertyValue(name).trim() || style.color;
  }

  #build() {
    const wrap = this.#root.querySelector('.wrap');
    if (!wrap) return;
    this.#plot?.destroy();
    this.#plot = null;
    wrap.innerHTML = '';
    if (this.#data.series.length === 0) {
      this.style.setProperty('--h', `${this.#size().height}px`);
      wrap.innerHTML = `<div class="empty">${esc(strings().noData)}</div>`;
      return;
    }
    const grid = this.#token('--colony-color-border');
    const text = this.#token('--colony-color-text-muted');
    // Orange, then the brand's neutrals: status colors stay for status (amber isn't a series).
    const palette = [
      '--colony-color-accent',
      '--colony-color-text',
      '--colony-color-text-muted',
      '--colony-color-text-faint',
    ];
    const axis = {
      stroke: text,
      grid: { stroke: grid, width: 1 },
      ticks: { stroke: grid, width: 1 },
    };
    const { max, zero, binary, format } = this.#data;
    const y: uPlot.Axis = {
      ...axis,
      size: format ? 72 : 44,
      ...(format
        ? { values: (_u, splits) => splits.map((v) => this.#data.format?.(v) ?? String(v)) }
        : {}),
      ...(binary ? { incrs: BINARY_STEPS } : {}),
      // Quarters of the total: a line's place reads as a share of it.
      ...(max !== undefined ? { splits: [0, max / 4, max / 2, (max * 3) / 4, max] } : {}),
    };
    const scale: uPlot.Scale =
      max !== undefined
        ? { range: [0, max] }
        : zero
          ? { range: (_u, _lo, hi) => [0, hi > 0 ? hi * 1.1 : 1] }
          : {};
    this.#plot = new uPlot(
      {
        ...this.#size(),
        cursor: { drag: { x: false, y: false } },
        legend: { show: this.#data.series.length > 1 || Boolean(format) },
        scales: { y: scale },
        axes: [axis, y],
        series: [
          {},
          ...this.#data.series.map((s, i) => {
            const stroke = s.color ?? this.#token(palette[i % palette.length]!);
            return {
              label: s.label,
              stroke,
              width: 1.5,
              ...(s.fill ? { fill: `color-mix(in srgb, ${stroke} 14%, transparent)` } : {}),
              points: { show: false },
              value: (_u: uPlot, v: number | null) =>
                v === null ? '—' : (this.#data.format?.(v) ?? `${v}${s.unit ?? ''}`),
            };
          }),
        ],
      },
      [this.#data.x, ...this.#data.series.map((s) => s.values)],
      wrap as HTMLElement,
    );
  }
}
