/**
 * Minimal base for Colony's design-system custom elements. No framework: the same
 * elements are used by the React shell and by module widgets (any framework or none).
 * Styling comes only from --colony-* tokens, which inherit through shadow DOM.
 */
export const esc = (v: unknown): string =>
  String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export type StatusState = 'up' | 'degraded' | 'down' | 'unknown';
export const STATUS_STATES: readonly StatusState[] = ['up', 'degraded', 'down', 'unknown'];
export const asStatus = (v: string | null): StatusState =>
  STATUS_STATES.includes(v as StatusState) ? (v as StatusState) : 'unknown';
export const statusColor = (s: StatusState) => `var(--colony-color-${s})`;

export const prefersReducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Shared focus ring and font reset for every component's shadow root. */
export const BASE_CSS = `
  :host { font-family: var(--colony-font-sans); color: var(--colony-color-text); }
  :host([hidden]) { display: none !important; }
  *, *::before, *::after { box-sizing: border-box; }
  :focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; }
`;

export abstract class ColonyElement extends HTMLElement {
  static styles = '';
  protected readonly root: ShadowRoot;

  constructor() {
    super();
    this.root = this.attachShadow({ mode: 'open' });
  }

  connectedCallback() {
    this.render();
  }

  attributeChangedCallback() {
    if (this.isConnected) this.render();
  }

  protected abstract template(): string;

  protected render() {
    const styles = (this.constructor as typeof ColonyElement).styles;
    this.root.innerHTML = `<style>${BASE_CSS}${styles}</style>${this.template()}`;
  }
}

/** Define once; safe to call again (HMR, modules re-registering). */
export function define(name: string, ctor: CustomElementConstructor) {
  if (!customElements.get(name)) customElements.define(name, ctor);
}
