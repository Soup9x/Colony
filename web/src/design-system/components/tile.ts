import { ColonyElement, esc } from './base.js';

/**
 * <colony-tile label="Sonarr" icon="/icons/sonarr.svg" href="http://…" target="_blank"
 *              status="up" description="…"></colony-tile>
 * The 1x1 app tile.
 */
export class ColonyTile extends ColonyElement {
  static observedAttributes = [
    'label',
    'icon',
    'href',
    'target',
    'status',
    'status-reason',
    'description',
  ];
  static override styles = `
    :host { display: block; height: 100%; }
    .tile { position: relative; height: 100%; min-height: 96px; display: flex; flex-direction: column;
      align-items: center; justify-content: center; gap: var(--colony-space-2); padding: var(--colony-space-3);
      border-radius: var(--colony-radius-lg); background: var(--colony-card-bg); border: var(--colony-card-border);
      color: inherit; text-decoration: none; text-align: center;
      transition: transform var(--colony-motion-fast) var(--colony-ease), border-color var(--colony-motion-fast) var(--colony-ease); }
    a.tile:hover { border-color: var(--colony-color-text-faint); transform: translateY(-1px); }
    a.tile:active { transform: translateY(0); }
    .icon { width: var(--colony-tile-icon-size, 40px); height: var(--colony-tile-icon-size, 40px); object-fit: contain; }
    ::slotted([slot='icon']) { width: var(--colony-tile-icon-size, 40px); height: var(--colony-tile-icon-size, 40px); }
    .label { font-size: var(--colony-text-sm); font-weight: var(--colony-weight-medium); max-width: 100%;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .desc { font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
    colony-status { position: absolute; top: var(--colony-space-2); right: var(--colony-space-2); }
  `;
  protected template() {
    const href = this.getAttribute('href');
    const icon = this.getAttribute('icon');
    const status = this.getAttribute('status');
    const desc = this.getAttribute('description');
    const tag = href ? 'a' : 'div';
    const target = this.getAttribute('target');
    const attrs = href
      ? `href="${esc(href)}"${target ? ` target="${esc(target)}"` : ''}${target === '_blank' ? ' rel="noopener noreferrer"' : ''}`
      : '';
    return `<${tag} class="tile" part="tile" ${attrs}>
      ${status ? `<colony-status state="${esc(status)}" reason="${esc(this.getAttribute('status-reason') ?? '')}"></colony-status>` : ''}
      <slot name="icon">${icon ? `<img class="icon" src="${esc(icon)}" alt="" loading="lazy">` : ''}</slot>
      <span class="label">${esc(this.getAttribute('label') ?? '')}</span>
      ${desc ? `<span class="desc">${esc(desc)}</span>` : ''}
    </${tag}>`;
  }
}
