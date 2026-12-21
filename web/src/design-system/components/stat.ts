import { ColonyElement, esc, prefersReducedMotion, strings } from './base.js';

/**
 * <colony-stat label="Containers" value="42" unit="running" hint="3 stopped" status="up" stale>
 * Numeric values animate smoothly between updates (unless reduced motion is on).
 */
export class ColonyStat extends ColonyElement {
  static observedAttributes = ['label', 'value', 'unit', 'hint', 'status', 'stale', 'decimals'];
  static override styles = `
    :host { display: block; }
    .stat { display: grid; gap: var(--colony-space-1); }
    .label { font-size: var(--colony-text-sm); color: var(--colony-color-text-muted); display: flex; align-items: center; gap: var(--colony-space-2); }
    .value { font-family: var(--colony-font-display); font-size: var(--colony-text-2xl); font-weight: var(--colony-weight-bold); line-height: 1.1;
      font-variant-numeric: tabular-nums; transition: opacity var(--colony-motion-normal) var(--colony-ease); }
    .unit { font-size: var(--colony-text-md); font-weight: var(--colony-weight-normal); color: var(--colony-color-text-muted); margin-left: var(--colony-space-1); }
    .hint { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
    :host([stale]) .value { opacity: 0.5; }
    .stale { font-size: var(--colony-text-xs); color: var(--colony-color-degraded); }
  `;

  #shown: number | null = null;
  #frame = 0;

  protected template() {
    const status = this.getAttribute('status');
    return `<div class="stat" part="stat">
      <span class="label">${status ? `<colony-status state="${esc(status)}"></colony-status>` : ''}${esc(this.getAttribute('label') ?? '')}</span>
      <span class="value"><span class="num"></span><span class="unit">${esc(this.getAttribute('unit') ?? '')}</span></span>
      ${this.getAttribute('hint') ? `<span class="hint">${esc(this.getAttribute('hint'))}</span>` : ''}
      ${this.hasAttribute('stale') ? `<span class="stale" part="stale">${esc(strings().stale)}</span>` : ''}
    </div>`;
  }

  protected override render() {
    super.render();
    this.#animateTo(this.getAttribute('value') ?? '');
  }

  #animateTo(raw: string) {
    const el = this.root.querySelector('.num')!;
    const target = Number(raw);
    const decimals = Number(this.getAttribute('decimals') ?? raw.split('.')[1]?.length ?? 0);
    cancelAnimationFrame(this.#frame);
    if (raw === '' || Number.isNaN(target)) {
      el.textContent = raw || '—';
      this.#shown = null;
      return;
    }
    const from = this.#shown;
    const fmt = (n: number) =>
      n.toLocaleString(undefined, {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      });
    if (
      from === null ||
      from === target ||
      prefersReducedMotion() ||
      typeof requestAnimationFrame !== 'function'
    ) {
      el.textContent = fmt(target);
      this.#shown = target;
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 320);
      const eased = 1 - (1 - t) ** 3;
      const v = from + (target - from) * eased;
      el.textContent = fmt(v);
      this.#shown = v;
      if (t < 1) this.#frame = requestAnimationFrame(step);
    };
    this.#frame = requestAnimationFrame(step);
  }
}
