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

/**
 * The few words the components show on their own (a modal's close button, "stale", empty
 * states, status names when no label is given). The design system knows nothing about the
 * app's i18n: the host sets these with setStrings() (the shell does, from its translations)
 * and elements on the page re-render. The defaults are English.
 */
export interface DesignSystemStrings {
  /** Accessible name of a modal's close button. */
  close: string;
  /** Marks a value that is older than it should be. */
  stale: string;
  /** A chart without series. */
  noData: string;
  /** A table without rows (unless its `empty` property says otherwise). */
  empty: string;
  /** Status names, used where a <colony-status> has no label. */
  status: Record<StatusState, string>;
}
const DEFAULT_STRINGS: DesignSystemStrings = {
  close: 'Close',
  stale: 'stale',
  noData: 'No data yet',
  empty: 'Nothing here yet',
  status: { up: 'up', degraded: 'degraded', down: 'down', unknown: 'unknown' },
};
let current: DesignSystemStrings = DEFAULT_STRINGS;
/** Connected elements, re-rendered when the strings change. */
const connected = new Set<{ refreshStrings(): void }>();
export const trackStrings = (el: { refreshStrings(): void }) => void connected.add(el);
export const untrackStrings = (el: { refreshStrings(): void }) => void connected.delete(el);

export const strings = (): DesignSystemStrings => current;
/** Replace some or all of the components' own words (e.g. after a language change). */
export function setStrings(next: Partial<DesignSystemStrings>) {
  current = { ...current, ...next, status: { ...current.status, ...next.status } };
  for (const el of connected) el.refreshStrings();
}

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
    trackStrings(this);
    this.render();
  }

  disconnectedCallback() {
    untrackStrings(this);
  }

  refreshStrings() {
    if (this.isConnected) this.render();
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
