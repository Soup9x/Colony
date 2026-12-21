import { beforeAll, describe, expect, it } from 'vitest';
import { registerDesignSystem, setStrings, strings } from './index.js';

function mount<T extends HTMLElement>(html: string): T {
  document.body.innerHTML = html;
  return document.body.firstElementChild as T;
}
const shadow = (el: Element) => el.shadowRoot!;

describe('design system elements', () => {
  beforeAll(() => {
    // jsdom has no uPlot canvas/ResizeObserver; the chart isn't exercised here.
    globalThis.ResizeObserver ??= class {
      observe() {}
      disconnect() {}
      unobserve() {}
    } as unknown as typeof ResizeObserver;
    registerDesignSystem();
    registerDesignSystem(); // idempotent
  });

  it('status falls back to unknown and exposes an accessible label', () => {
    const el = mount('<colony-status state="nope" reason="no data"></colony-status>');
    expect(el.getAttribute('aria-label')).toBe('unknown — no data');
    el.setAttribute('state', 'down');
    expect(el.getAttribute('aria-label')).toBe('down — no data');
    expect(el.style.getPropertyValue('--c')).toBe('var(--colony-color-down)');
  });

  it('card renders its heading escaped and hides an empty footer', () => {
    const el = mount('<colony-card heading="<b>x</b>">body</colony-card>');
    expect(shadow(el).querySelector('h2')!.textContent).toBe('<b>x</b>');
    expect(shadow(el).querySelector('h2')!.innerHTML).not.toContain('<b>');
    expect((shadow(el).querySelector('footer') as HTMLElement).hidden).toBe(true);
  });

  it('tile links out safely for new tabs', () => {
    const el = mount(
      '<colony-tile label="Sonarr" href="http://s" target="_blank" status="up"></colony-tile>',
    );
    const a = shadow(el).querySelector('a')!;
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(shadow(el).querySelector('colony-status')!.getAttribute('state')).toBe('up');
  });

  it('meter picks colors from thresholds and sets ARIA', () => {
    const el = mount('<colony-meter label="CPU" value="95" warn="75" crit="90"></colony-meter>');
    expect(el.style.getPropertyValue('--c')).toBe('var(--colony-color-down)');
    expect(el.getAttribute('aria-valuenow')).toBe('95');
    el.setAttribute('value', '80');
    expect(el.style.getPropertyValue('--c')).toBe('var(--colony-color-degraded)');
    el.setAttribute('value', '10');
    expect(el.style.getPropertyValue('--c')).toBe(
      'var(--colony-color-meter, var(--colony-color-accent))',
    );
  });

  it('stat formats numbers and shows a stale marker', () => {
    const el = mount('<colony-stat label="Running" value="1234" stale></colony-stat>');
    expect(shadow(el).querySelector('.num')!.textContent).toMatch(/1.?234/);
    expect(shadow(el).querySelector('.stale')).not.toBeNull();
  });

  it('table escapes cell content and shows an empty state', () => {
    const el = mount('<colony-table></colony-table>') as HTMLElement & {
      columns: unknown;
      rows: unknown;
      empty: string;
    };
    el.empty = 'No containers';
    expect(shadow(el).textContent).toContain('No containers');
    el.columns = [{ key: 'name', label: 'Name' }];
    el.rows = [{ name: '<img src=x onerror=alert(1)>' }];
    expect(shadow(el).querySelector('td')!.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(shadow(el).querySelector('img')).toBeNull();
  });

  it('submit buttons submit their form', () => {
    const form = mount<HTMLFormElement>(
      '<form><colony-button type="submit">Go</colony-button></form>',
    );
    let submitted = 0;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      submitted++;
    });
    (
      shadow(form.querySelector('colony-button')!).querySelector('button') as HTMLButtonElement
    ).click();
    expect(submitted).toBe(1);
  });

  it('disabled buttons do nothing', () => {
    const form = mount<HTMLFormElement>(
      '<form><colony-button type="submit" disabled>Go</colony-button></form>',
    );
    let submitted = 0;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      submitted++;
    });
    (
      shadow(form.querySelector('colony-button')!).querySelector('button') as HTMLButtonElement
    ).click();
    expect(submitted).toBe(0);
  });

  it('busy and disabled buttons ignore clicks on the element itself and Enter in the form', () => {
    for (const attr of ['loading', 'disabled']) {
      const form = mount<HTMLFormElement>(
        `<form><colony-button type="submit" ${attr}>Go</colony-button></form>`,
      );
      const button = form.querySelector<HTMLElement>('colony-button')!;
      let clicks = 0;
      // Where page code listens (React's onClick ends up on an ancestor).
      form.addEventListener('click', () => clicks++);
      button.click();
      expect(clicks, attr).toBe(0);
      // No hidden native submit button: Enter doesn't submit.
      expect(button.querySelector('button[data-colony-submit]'), attr).toBeNull();
      button.removeAttribute(attr);
      button.click();
      expect(clicks, attr).toBe(1);
      expect(button.querySelector('button[data-colony-submit]'), attr).not.toBeNull();
    }
  });

  it('icons fall back to a default glyph and are hidden from screen readers unless labelled', () => {
    const el = mount('<colony-icon name="does-not-exist"></colony-icon>');
    expect(shadow(el).querySelector('svg')).not.toBeNull();
    expect(el.getAttribute('aria-hidden')).toBe('true');
  });

  it("takes its own words from setStrings and re-renders what's on the page", () => {
    const before = strings();
    document.body.innerHTML = `<colony-modal heading="x"></colony-modal>
      <colony-status state="down" stale></colony-status>
      <colony-stat label="n" value="1" stale></colony-stat>
      <colony-table></colony-table>`;
    const [modal, status, stat, table] = [...document.body.children] as HTMLElement[];
    expect(shadow(modal!).querySelector('.close')!.getAttribute('aria-label')).toBe('Close');
    expect(status!.getAttribute('aria-label')).toBe('down — stale');
    try {
      setStrings({
        close: 'Sluiten',
        stale: 'verouderd',
        empty: 'Nog niets',
        status: { ...before.status, down: 'Uit' },
      });
      expect(shadow(modal!).querySelector('.close')!.getAttribute('aria-label')).toBe('Sluiten');
      expect(status!.getAttribute('aria-label')).toBe('Uit — verouderd');
      expect(shadow(stat!).querySelector('.stale')!.textContent).toBe('verouderd');
      expect(shadow(table!).querySelector('.empty')!.textContent).toBe('Nog niets');
      // A label or an `empty` given by the page wins.
      status!.setAttribute('label', 'Offline');
      expect(status!.getAttribute('aria-label')).toBe('Offline — verouderd');
      (table as HTMLElement & { empty: string }).empty = 'No containers';
      expect(shadow(table!).querySelector('.empty')!.textContent).toBe('No containers');
      // Status names not given keep their value.
      expect(strings().status.up).toBe('up');
    } finally {
      setStrings(before);
    }
  });
});
