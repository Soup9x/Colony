/**
 * Hello's elements. The shell creates them and sets properties: `data` (what the provider
 * returned), `status`, `stale`, `options`, `size` and `context` ({ format, t, runAction,
 * navigate }). Everything renders in shadow DOM with design-system tokens, so it follows the
 * active theme. Text goes in with textContent, never innerHTML.
 */
import type { DeviceData, GreetingData } from './backend.ts';

interface ShellContext {
  runAction?(key: string, target: string | null, params: Record<string, unknown>): Promise<unknown>;
}

const STYLE = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-family: var(--colony-font-sans); }
  .wrap { display: flex; flex-direction: column; gap: var(--colony-space-2); padding: var(--colony-space-3); height: 100%; box-sizing: border-box; }
  .text { margin: 0; font-size: var(--colony-text-xl); }
  .meta { color: var(--colony-color-text-muted); font-size: var(--colony-text-sm); }
  :host([stale]) .wrap { opacity: 0.6; }
  input { font: inherit; color: inherit; background: var(--colony-color-bg); border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius); padding: var(--colony-space-2) var(--colony-space-3); }
`;

function el(tag: string, cls: string, text = ''): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  e.textContent = text;
  return e;
}

class HelloGreeting extends HTMLElement {
  #data: GreetingData | null = null;
  #stale = false;
  context: ShellContext = {};
  readonly #root = this.attachShadow({ mode: 'open' });

  set data(value: GreetingData | null) {
    this.#data = value;
    this.render();
  }
  get data() {
    return this.#data;
  }
  set stale(value: boolean) {
    this.#stale = value;
    this.toggleAttribute('stale', value);
  }
  get stale() {
    return this.#stale;
  }

  connectedCallback() {
    this.render();
  }

  render() {
    const style = document.createElement('style');
    style.textContent = STYLE;
    const wrap = el('div', 'wrap');
    const d = this.#data;
    wrap.append(el('p', 'text', d?.text ?? '…'));
    if (d) {
      const count = el('colony-stat', '');
      count.setAttribute('label', 'Greetings');
      count.setAttribute('value', String(d.count));
      wrap.append(count);
      if (d.lastName) wrap.append(el('span', 'meta', `Last: ${d.lastName}, ${d.lastAt ?? ''}`));
      if (d.endpoint) wrap.append(el('span', 'meta', `Endpoint: ${d.endpoint}`));
    }
    this.#root.replaceChildren(style, wrap);
  }
}

class HelloPage extends HTMLElement {
  context: ShellContext = {};
  readonly #root = this.attachShadow({ mode: 'open' });

  connectedCallback() {
    const style = document.createElement('style');
    style.textContent = STYLE;
    const wrap = el('div', 'wrap');
    wrap.append(el('h1', 'text', 'Hello'));
    wrap.append(el('p', 'meta', 'The reference module. Say hello to someone:'));
    // Shadow DOM doesn't inherit the shell's .colony-input class, so the input is styled
    // here with the same tokens.
    const input = document.createElement('input');
    input.placeholder = 'Name';
    input.setAttribute('aria-label', 'Name');
    const button = el('colony-button', '', 'Say hello');
    const result = el('p', 'meta');
    button.addEventListener('click', () => {
      void this.context.runAction?.('hello.greet', null, { name: input.value || 'world' }).then(
        (r) => (result.textContent = (r as { message?: string }).message ?? 'Done.'),
        (e: Error) => (result.textContent = e.message),
      );
    });
    wrap.append(input, button, result);
    this.#root.replaceChildren(style, wrap);
  }
}

/** A device page section (manifest.deviceSections): gets `deviceId` and `context.device`. */
class HelloDevice extends HTMLElement {
  readonly #root = this.attachShadow({ mode: 'open' });
  #context: { device?: { name: string; agentId: string | null } } = {};
  #data: DeviceData | null = null;

  /** From the backend's `deviceSections.device` provider (manifest deviceSections[].provider). */
  set data(d: DeviceData | null) {
    this.#data = d;
    this.#render();
  }

  get context() {
    return this.#context;
  }
  set context(c: { device?: { name: string; agentId: string | null } }) {
    this.#context = c;
    this.#render();
  }

  connectedCallback() {
    this.#render();
  }

  #render() {
    const style = document.createElement('style');
    style.textContent = STYLE;
    const d = this.#context.device;
    const wrap = el('div', 'wrap');
    const greeting = this.#data?.greeting ?? 'Hello';
    wrap.append(el('p', 'text', d ? `${greeting}, ${d.name}!` : `${greeting}!`));
    if (d)
      wrap.append(
        el('span', 'meta', d.agentId ? 'This device has an agent.' : 'No agent on this device.'),
      );
    if (this.#data)
      wrap.append(el('span', 'meta', `Greeted ${this.#data.greetings} times in total.`));
    this.#root.replaceChildren(style, wrap);
  }
}

export function register() {
  customElements.define('colony-hello-greeting', HelloGreeting);
  customElements.define('colony-hello-page', HelloPage);
  customElements.define('colony-hello-device', HelloDevice);
}
