import { ColonyElement, esc } from './base.js';

/**
 * <colony-card heading="…" status="up" variant="solid|transparent" borderless padding="none">
 *   <span slot="actions">…</span> body <div slot="footer">…</div>
 * </colony-card>
 */
export class ColonyCard extends ColonyElement {
  static observedAttributes = [
    'heading',
    'status',
    'status-reason',
    'variant',
    'borderless',
    'padding',
  ];
  static override styles = `
    :host { display: block; min-width: 0; }
    .card { height: 100%; display: flex; flex-direction: column; border-radius: var(--colony-radius-lg);
      background: var(--colony-card-bg); border: var(--colony-card-border); box-shadow: var(--colony-shadow);
      transition: border-color var(--colony-motion-fast) var(--colony-ease); overflow: hidden; }
    :host([variant='transparent']) .card { background: transparent; box-shadow: none; }
    :host([borderless]) .card { border-color: transparent; }
    header { display: flex; align-items: center; gap: var(--colony-space-2);
      padding: var(--colony-space-3) var(--colony-space-4) 0; min-height: 0; }
    header[hidden] { display: none; }
    h2 { margin: 0; font-family: var(--colony-font-display); font-size: var(--colony-text-sm); font-weight: var(--colony-weight-bold);
      color: var(--colony-color-text-muted); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .body { padding: var(--colony-space-4); flex: 1; min-height: 0; }
    :host([padding='none']) .body { padding: 0; }
    footer { padding: 0 var(--colony-space-4) var(--colony-space-3); }
    footer[hidden], header[hidden] { display: none; }
  `;
  protected template() {
    const heading = this.getAttribute('heading');
    const status = this.getAttribute('status');
    const hasHeader = heading || status || this.querySelector(':scope > [slot="actions"]');
    const hasFooter = this.querySelector(':scope > [slot="footer"]');
    return `<section class="card" part="card">
      <header part="header" ${hasHeader ? '' : 'hidden'}>
        ${status ? `<colony-status state="${esc(status)}" reason="${esc(this.getAttribute('status-reason') ?? '')}"></colony-status>` : ''}
        <h2>${esc(heading ?? '')}</h2>
        <slot name="actions"></slot>
      </header>
      <div class="body" part="body"><slot></slot></div>
      <footer part="footer" ${hasFooter ? '' : 'hidden'}><slot name="footer"></slot></footer>
    </section>`;
  }

  protected override render() {
    super.render();
    // Show header/footer when content is slotted in later (e.g. by a framework).
    for (const [name, part] of [
      ['footer', 'footer'],
      ['actions', 'header'],
    ] as const) {
      const slot = this.root.querySelector<HTMLSlotElement>(`slot[name="${name}"]`);
      slot?.addEventListener('slotchange', () => {
        const el = this.root.querySelector<HTMLElement>(part);
        if (el && slot.assignedElements().length > 0) el.hidden = false;
      });
    }
  }
}
