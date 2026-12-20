import { ColonyElement, esc } from './base.js';

/**
 * <colony-button variant="primary|secondary|ghost|danger" size="sm|md" type="submit|button"
 *                disabled loading>Save</colony-button>
 * Icon-only buttons need label="…": it becomes the inner button's accessible name.
 * Form-associated: type="submit" submits the surrounding <form>.
 */
export class ColonyButton extends ColonyElement {
  static formAssociated = true;
  static observedAttributes = ['variant', 'size', 'disabled', 'loading', 'type', 'label'];
  static override styles = `
    :host { display: inline-flex; }
    button { all: unset; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center;
      gap: var(--colony-space-2); min-height: 36px; padding: 0 var(--colony-space-4); border-radius: var(--colony-radius);
      font: inherit; font-size: var(--colony-text-sm); font-weight: var(--colony-weight-medium); cursor: pointer;
      white-space: nowrap; width: 100%; user-select: none;
      transition: background var(--colony-motion-fast) var(--colony-ease), border-color var(--colony-motion-fast) var(--colony-ease), transform var(--colony-motion-fast) var(--colony-ease);
      border: 1px solid var(--colony-color-border); background: var(--colony-color-surface-raised); color: var(--colony-color-text); }
    button:hover { border-color: var(--colony-color-text-faint); }
    button:active { transform: translateY(1px); }
    button:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; }
    :host([variant='primary']) button { background: var(--colony-color-accent); border-color: transparent; color: var(--colony-color-accent-contrast); }
    :host([variant='primary']) button:hover { background: color-mix(in srgb, var(--colony-color-accent) 88%, white); }
    :host([variant='ghost']) button { background: transparent; border-color: transparent; }
    :host([variant='ghost']) button:hover { background: var(--colony-color-surface-raised); }
    :host([variant='danger']) button { background: color-mix(in srgb, var(--colony-color-down) 14%, transparent); border-color: transparent; color: var(--colony-color-down); }
    :host([size='sm']) button { min-height: 28px; padding: 0 var(--colony-space-3); font-size: var(--colony-text-xs); }
    :host([disabled]) button, :host([loading]) button { opacity: 0.55; cursor: default; pointer-events: none; }
    .spin { width: 14px; height: 14px; border-radius: 50%; border: 2px solid currentColor; border-right-color: transparent; animation: s 0.7s linear infinite; }
    @keyframes s { to { transform: rotate(360deg); } }
  `;
  readonly #internals = this.attachInternals();

  constructor() {
    super();
    // A disabled or busy button does nothing, wherever the click lands: the inner button
    // ignores the pointer, so a click falls through to the host, where page code listens.
    this.addEventListener(
      'click',
      (e) => {
        if (!this.hasAttribute('disabled') && !this.hasAttribute('loading')) return;
        e.stopImmediatePropagation();
        e.preventDefault();
      },
      true,
    );
  }

  protected template() {
    const busy = this.hasAttribute('loading');
    const label = this.getAttribute('label');
    return `<button part="button" type="button" ${label ? `aria-label="${esc(label)}"` : ''} ${this.hasAttribute('disabled') ? 'aria-disabled="true"' : ''} ${busy ? 'aria-busy="true"' : ''}>
      ${busy ? '<span class="spin" aria-hidden="true"></span>' : ''}<slot></slot></button>`;
  }

  protected override render() {
    super.render();
    this.root.querySelector('button')!.addEventListener('click', (e) => {
      if (this.hasAttribute('disabled') || this.hasAttribute('loading')) {
        e.stopPropagation();
        return;
      }
      if (this.getAttribute('type') === 'submit') this.#form()?.requestSubmit();
    });
    this.#syncImplicitSubmit();
  }

  #form(): HTMLFormElement | null {
    return this.#internals.form ?? this.closest('form');
  }

  /**
   * Browsers only submit a form on Enter if it contains a native submit button. For
   * type="submit" we keep an invisible one in the light DOM so Enter works as expected.
   */
  #syncImplicitSubmit() {
    let proxy = this.querySelector<HTMLButtonElement>(':scope > button[data-colony-submit]');
    // Not while busy either: Enter would send the form a second time.
    const want =
      this.getAttribute('type') === 'submit' &&
      !this.hasAttribute('disabled') &&
      !this.hasAttribute('loading');
    if (want && !proxy) {
      proxy = document.createElement('button');
      proxy.type = 'submit';
      proxy.tabIndex = -1;
      proxy.dataset.colonySubmit = '';
      proxy.setAttribute('aria-hidden', 'true');
      proxy.style.cssText =
        'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);border:0;opacity:0;';
      this.append(proxy);
    } else if (!want && proxy) {
      proxy.remove();
    }
  }
}
