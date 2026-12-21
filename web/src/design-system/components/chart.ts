import uPlot from 'uplot';
import uplotCss from 'uplot/dist/uPlot.min.css?inline';
import { BASE_CSS, esc, strings, trackStrings, untrackStrings } from './base.js';

export type ChartSeries = {
  label: string;
  values: (number | null)[];
  color?: string;
  unit?: string;
};
export type ChartData = { x: number[]; series: ChartSeries[] };

/**
 * <colony-chart height="160"> with property `data = { x: unixSeconds[], series: [...] }`.
 * Time-series line chart (uPlot). Colors come from tokens and re-read on theme changes.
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
    this.#plot = new uPlot(
      {
        ...this.#size(),
        cursor: { drag: { x: false, y: false } },
        legend: { show: this.#data.series.length > 1 },
        axes: [axis, { ...axis, size: 44 }],
        series: [
          {},
          ...this.#data.series.map((s, i) => ({
            label: s.label,
            stroke: s.color ?? this.#token(palette[i % palette.length]!),
            width: 1.5,
            points: { show: false },
            value: (_u: uPlot, v: number | null) => (v === null ? '—' : `${v}${s.unit ?? ''}`),
          })),
        ],
      },
      [this.#data.x, ...this.#data.series.map((s) => s.values)],
      wrap as HTMLElement,
    );
  }
}
