/**
 * Widget elements. The shell creates <colony-{{id}}-greeting> and sets `data` (what the
 * backend's provider returned), plus `status`, `stale`, `options`, `size` and `context`.
 * Design-system elements (<colony-stat>, <colony-badge>, ...) and tokens (var(--colony-*))
 * make the widget match every theme.
 */
interface GreetingData {
  text: string;
  updated: string;
}

class Greeting extends HTMLElement {
  #data: GreetingData | null = null;
  readonly #root = this.attachShadow({ mode: 'open' });

  set data(value: GreetingData | null) {
    this.#data = value;
    this.render();
  }

  connectedCallback() {
    this.render();
  }

  render() {
    const p = document.createElement('p');
    p.className = 'text';
    p.textContent = this.#data?.text ?? '…';
    const small = document.createElement('small');
    small.textContent = this.#data ? `Updated ${this.#data.updated}` : '';
    const style = document.createElement('style');
    style.textContent = `
      :host { display: block; padding: var(--colony-space-3); }
      .text { margin: 0; font-size: var(--colony-text-lg); color: var(--colony-color-text); }
      small { color: var(--colony-color-text-muted); }
    `;
    this.#root.replaceChildren(style, p, small);
  }
}

export function register() {
  customElements.define('colony-{{id}}-greeting', Greeting);
}
