import { ColonyElement, esc } from './base.js';

/**
 * <colony-meter label="CPU" value="42" max="100" unit="%" warn="75" crit="90">
 * Turns amber/red past the thresholds; the neutral meter color otherwise.
 */
export class ColonyMeter extends ColonyElement {
  static observedAttributes = ['label', 'value', 'max', 'unit', 'warn', 'crit', 'stale'];
  static override styles = `
    :host { display: block; }
    .row { display: flex; justify-content: space-between; gap: var(--colony-space-2); font-size: var(--colony-text-sm); margin-bottom: var(--colony-space-1); }
    .label { color: var(--colony-color-text-muted); }
    .val { font-variant-numeric: tabular-nums; }
    .track { height: 6px; border-radius: var(--colony-radius-pill); background: var(--colony-color-surface-raised); overflow: hidden; }
    .fill { height: 100%; border-radius: inherit; background: var(--c);
      transition: width var(--colony-motion-slow) var(--colony-ease), background var(--colony-motion-normal) var(--colony-ease); }
    :host([stale]) .fill { opacity: 0.45; }
  `;
  protected template() {
    const value = Number(this.getAttribute('value') ?? 0);
    const max = Number(this.getAttribute('max') ?? 100) || 100;
    const pct = Math.max(0, Math.min(100, (value / max) * 100));
    const warn = this.getAttribute('warn');
    const crit = this.getAttribute('crit');
    const c =
      crit !== null && value >= Number(crit)
        ? 'var(--colony-color-down)'
        : warn !== null && value >= Number(warn)
          ? 'var(--colony-color-degraded)'
          : 'var(--colony-color-meter, var(--colony-color-accent))';
    this.style.setProperty('--c', c);
    this.setAttribute('role', 'meter');
    this.setAttribute('aria-valuenow', String(value));
    this.setAttribute('aria-valuemin', '0');
    this.setAttribute('aria-valuemax', String(max));
    const label = this.getAttribute('label');
    if (label) this.setAttribute('aria-label', label);
    return `<div class="row"><span class="label">${esc(label ?? '')}</span>
      <span class="val">${esc(this.getAttribute('value') ?? '—')}${esc(this.getAttribute('unit') ?? '')}</span></div>
      <div class="track" part="track"><div class="fill" part="fill" style="width:${pct}%"></div></div>`;
  }
}
