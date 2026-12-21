import { ColonyElement } from './base.js';

/** <colony-badge tone="neutral|accent|up|degraded|down|unknown">text</colony-badge> */
export class ColonyBadge extends ColonyElement {
  static observedAttributes = ['tone'];
  static override styles = `
    :host { display: inline-flex; align-items: center; gap: var(--colony-space-1);
      padding: 1px var(--colony-space-2); border-radius: var(--colony-radius-pill);
      font-size: var(--colony-text-xs); font-weight: var(--colony-weight-medium); line-height: 1.6;
      color: var(--c); background: color-mix(in srgb, var(--c) 14%, transparent); white-space: nowrap; }
  `;
  protected template() {
    const tone = this.getAttribute('tone') ?? 'neutral';
    const c =
      tone === 'neutral'
        ? 'var(--colony-color-text-muted)'
        : tone === 'accent'
          ? 'var(--colony-color-accent-text, var(--colony-color-accent))'
          : `var(--colony-color-${tone})`;
    this.style.setProperty('--c', c);
    return '<slot></slot>';
  }
}
