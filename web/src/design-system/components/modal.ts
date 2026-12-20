import { ColonyElement, esc, strings } from './base.js';

/**
 * <colony-modal heading="Restart sonarr?" open>
 *   body… <div slot="footer"><colony-button>…</colony-button></div>
 * </colony-modal>
 * Uses a native <dialog> (focus trap, Esc, top layer). Fires "colony-close" when dismissed.
 */
export class ColonyModal extends ColonyElement {
  static observedAttributes = ['open', 'heading', 'width'];
  static override styles = `
    dialog { border: var(--colony-card-border); border-radius: var(--colony-radius-lg); padding: 0;
      background: var(--colony-color-surface); color: var(--colony-color-text);
      width: min(var(--w, 480px), calc(100vw - 2 * var(--colony-space-4))); max-height: calc(100vh - 2 * var(--colony-space-6));
      box-shadow: 0 20px 50px color-mix(in srgb, var(--colony-overlay) 60%, transparent); }
    dialog[open] { animation: in var(--colony-motion-normal) var(--colony-ease); }
    dialog::backdrop { background: var(--colony-overlay); }
    @keyframes in { from { opacity: 0; transform: translateY(6px) scale(0.98); } }
    header { display: flex; align-items: center; gap: var(--colony-space-2); padding: var(--colony-space-4) var(--colony-space-5) 0; }
    h2 { flex: 1; margin: 0; font-size: var(--colony-text-lg); font-weight: var(--colony-weight-bold); }
    .close { border: 0; background: transparent; color: var(--colony-color-text-muted); cursor: pointer;
      width: 32px; height: 32px; border-radius: var(--colony-radius); font-size: 20px; line-height: 1; }
    .close:hover { background: var(--colony-color-surface-raised); color: var(--colony-color-text); }
    .body { padding: var(--colony-space-4) var(--colony-space-5); overflow: auto; }
    footer { display: flex; justify-content: flex-end; gap: var(--colony-space-2); padding: 0 var(--colony-space-5) var(--colony-space-4); }
  `;

  protected template() {
    const width = this.getAttribute('width');
    if (width) this.style.setProperty('--w', width);
    return `<dialog part="dialog" aria-labelledby="h">
      <header><h2 id="h">${esc(this.getAttribute('heading') ?? '')}</h2>
        <button class="close" type="button" aria-label="${esc(strings().close)}">×</button></header>
      <div class="body" part="body"><slot></slot></div>
      <footer part="footer"><slot name="footer"></slot></footer>
    </dialog>`;
  }

  protected override render() {
    super.render();
    const dialog = this.root.querySelector('dialog')!;
    this.root.querySelector('.close')!.addEventListener('click', () => this.close());
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.close();
    });
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) this.close(); // click on the backdrop
    });
    if (this.hasAttribute('open') && typeof dialog.showModal === 'function') dialog.showModal();
  }

  show() {
    this.setAttribute('open', '');
  }

  close() {
    if (!this.hasAttribute('open')) return;
    this.removeAttribute('open');
    // Doesn't bubble: a dialog opened from inside another one (the icon picker in a widget's
    // settings) must not close the one around it.
    this.dispatchEvent(new CustomEvent('colony-close'));
  }
}
