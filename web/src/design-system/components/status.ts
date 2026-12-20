import { ColonyElement, asStatus, esc, statusColor, strings } from './base.js';

/**
 * <colony-status state="up|degraded|down|unknown" reason="…" label="…" variant="dot|pill" stale>
 * The one way status is shown everywhere (SPEC: one status model).
 */
export class ColonyStatus extends ColonyElement {
  static observedAttributes = ['state', 'reason', 'label', 'variant', 'stale'];
  static override styles = `
    :host { display: inline-flex; align-items: center; gap: var(--colony-space-2); font-size: var(--colony-text-sm); }
    .dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--c);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 18%, transparent);
      transition: background var(--colony-motion-normal) var(--colony-ease); }
    :host([state='down']) .dot { animation: pulse 2s var(--colony-ease) infinite; }
    @keyframes pulse { 50% { box-shadow: 0 0 0 5px color-mix(in srgb, var(--c) 8%, transparent); } }
    @media (prefers-reduced-motion: reduce) { .dot { animation: none !important; } }
    .pill { display: inline-flex; align-items: center; gap: var(--colony-space-1);
      padding: 2px var(--colony-space-2); border-radius: var(--colony-radius-pill);
      background: color-mix(in srgb, var(--c) 14%, transparent); color: var(--c);
      font-weight: var(--colony-weight-medium); font-size: var(--colony-text-xs); }
    .pill .dot { width: 6px; height: 6px; box-shadow: none; }
    .stale { opacity: 0.55; }
  `;

  protected template() {
    const state = asStatus(this.getAttribute('state'));
    const label = this.getAttribute('label');
    const reason = this.getAttribute('reason');
    const stale = this.hasAttribute('stale');
    const words = strings();
    const name = label ?? words.status[state];
    const title = [name, reason, stale ? words.stale : ''].filter(Boolean).join(' — ');
    this.style.setProperty('--c', statusColor(state));
    this.setAttribute('role', 'img');
    this.setAttribute('aria-label', title);
    this.title = title;
    const cls = stale ? 'stale' : '';
    if (this.getAttribute('variant') === 'pill') {
      return `<span class="pill ${cls}"><span class="dot"></span>${esc(name)}</span>`;
    }
    return `<span class="dot ${cls}"></span>${label ? `<span>${esc(label)}</span>` : ''}`;
  }
}
