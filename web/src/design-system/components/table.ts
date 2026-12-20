import { ColonyElement, esc, strings } from './base.js';

export type TableColumn = { key: string; label: string; align?: 'start' | 'end' | 'center' };
export type TableRow = Record<string, unknown>;

/**
 * <colony-table dense> with properties:
 *   columns = [{ key, label, align }], rows = [{ … }], empty = 'No containers'
 * Cell values are text (escaped). Use a widget's own markup for rich cells.
 */
export class ColonyTable extends ColonyElement {
  static observedAttributes = ['dense'];
  static override styles = `
    :host { display: block; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: var(--colony-text-sm); font-variant-numeric: tabular-nums; }
    th { text-align: start; font-weight: var(--colony-weight-medium); color: var(--colony-color-text-muted);
      font-size: var(--colony-text-xs); text-transform: uppercase; letter-spacing: 0.04em; }
    th, td { padding: var(--colony-space-2) var(--colony-space-3); border-bottom: 1px solid var(--colony-color-border); }
    :host([dense]) th, :host([dense]) td { padding: var(--colony-space-1) var(--colony-space-2); }
    tbody tr { transition: background var(--colony-motion-fast) var(--colony-ease); }
    tbody tr:hover { background: var(--colony-color-surface-raised); }
    tbody tr:last-child td { border-bottom: none; }
    .end { text-align: end; } .center { text-align: center; }
    .empty { padding: var(--colony-space-5); text-align: center; color: var(--colony-color-text-muted); }
  `;
  #columns: TableColumn[] = [];
  #rows: TableRow[] = [];
  /** Unset: the design system's own words for an empty table. */
  #empty: string | null = null;

  set columns(v: TableColumn[]) {
    this.#columns = v ?? [];
    this.render();
  }
  get columns() {
    return this.#columns;
  }
  set rows(v: TableRow[]) {
    this.#rows = v ?? [];
    this.render();
  }
  get rows() {
    return this.#rows;
  }
  set empty(v: string) {
    this.#empty = v;
    this.render();
  }

  protected template() {
    if (this.#rows.length === 0)
      return `<div class="empty" part="empty">${esc(this.#empty ?? strings().empty)}</div>`;
    const cls = (c: TableColumn) => (c.align && c.align !== 'start' ? ` class="${c.align}"` : '');
    const head = this.#columns.map((c) => `<th scope="col"${cls(c)}>${esc(c.label)}</th>`).join('');
    const body = this.#rows
      .map(
        (r) =>
          `<tr>${this.#columns.map((c) => `<td${cls(c)}>${esc(r[c.key])}</td>`).join('')}</tr>`,
      )
      .join('');
    return `<table part="table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
  }
}
