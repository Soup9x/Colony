import type { WidgetElementContext } from '@colony/sdk';
import type { ChatData } from './backend.ts';
import type { Answer, ChatView, Message } from './chats.ts';
import { renderMarkdown } from './markdown.ts';

/**
 * The Ask AI box. Built once and then updated in place, so a refresh of the board never takes
 * the text being typed. While an answer is written it asks the backend for it twice a second.
 */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const POLL_MS = 500;
const TRIES = 6;

const CSS = `
  :host { display: block; height: 100%; color: var(--colony-color-text); font-size: var(--colony-text-sm); }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  .box { height: 100%; display: flex; flex-direction: column; gap: var(--colony-space-2);
    padding: var(--colony-space-2) var(--colony-space-3) var(--colony-space-3); }
  .bar { display: flex; align-items: center; gap: var(--colony-space-2); flex: none; }
  .bar select { flex: 0 1 auto; min-width: 0; max-width: 100%; margin-inline-end: auto; text-overflow: ellipsis; }
  select, textarea { font: inherit; color: var(--colony-color-text); background: var(--colony-color-surface-raised);
    border: 1px solid var(--colony-color-border); border-radius: var(--colony-radius);
    transition: border-color var(--colony-motion-fast) var(--colony-ease); }
  select { font-size: var(--colony-text-xs); padding: var(--colony-space-1) var(--colony-space-2); min-height: 28px; }
  select:hover, textarea:hover { border-color: var(--colony-color-text-faint); }
  select:focus, textarea:focus { outline: none; border-color: var(--colony-color-accent); box-shadow: 0 0 0 3px var(--colony-color-focus); }
  .log { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: var(--colony-space-3);
    overflow-wrap: anywhere; line-height: 1.5; }
  .log:focus-visible { outline: 2px solid var(--colony-color-focus); outline-offset: 2px; }
  .empty { margin: auto; text-align: center; color: var(--colony-color-text-muted); max-width: 32em; }
  .q { align-self: flex-end; max-width: 88%; white-space: pre-wrap; padding: var(--colony-space-2) var(--colony-space-3);
    background: var(--colony-color-surface-raised); border-radius: var(--colony-radius-lg); flex: none; }
  .a { flex: none; min-width: 0; }
  .text > * { margin: 0 0 var(--colony-space-2); }
  .text > :last-child { margin-bottom: 0; }
  .text h4 { font-size: var(--colony-text-md); font-weight: var(--colony-weight-medium); }
  .text a { color: var(--colony-color-accent-text); }
  .text code { font-family: var(--colony-font-mono); font-size: 0.92em; background: var(--colony-color-surface-raised);
    padding: 0.1em 0.3em; border-radius: var(--colony-radius-sm); }
  .text pre { overflow-x: auto; padding: var(--colony-space-2) var(--colony-space-3); background: var(--colony-color-surface-raised);
    border-radius: var(--colony-radius); overflow-wrap: normal; }
  .text pre code { padding: 0; background: none; }
  .text blockquote { padding-inline-start: var(--colony-space-3); border-inline-start: 2px solid var(--colony-color-border); color: var(--colony-color-text-muted); }
  .text hr { border: 0; border-top: 1px solid var(--colony-color-border); }
  .text .item { display: flex; gap: var(--colony-space-2); margin-bottom: var(--colony-space-1); }
  .text .mark { flex: none; color: var(--colony-color-text-muted); font-variant-numeric: tabular-nums; }
  .text .table { overflow-x: auto; }
  .text table { border-collapse: collapse; font-size: var(--colony-text-xs); overflow-wrap: normal; }
  .text th, .text td { text-align: start; padding: var(--colony-space-1) var(--colony-space-2); border-bottom: 1px solid var(--colony-color-border); }
  .meta { margin: var(--colony-space-1) 0 0; font-size: var(--colony-text-xs); color: var(--colony-color-text-muted); }
  .meta.wait { animation: pulse 1.6s ease-in-out infinite; }
  .meta.bad, .note { color: var(--colony-color-down); }
  @keyframes pulse { 50% { opacity: 0.45; } }
  @media (prefers-reduced-motion: reduce) { .meta.wait { animation: none; } }
  .note { margin: 0; font-size: var(--colony-text-xs); flex: none; }
  .ask { display: flex; align-items: flex-end; gap: var(--colony-space-2); flex: none; }
  textarea { flex: 1; min-width: 0; resize: none; field-sizing: content; min-height: 36px; max-height: 9em; line-height: 1.4;
    padding: calc(var(--colony-space-2) - 1px) var(--colony-space-3); }
`;

/** "llama3.2 · 12 s · 34 tokens/s" */
function facts(a: Answer): string {
  const speed = a.tokensPerSec;
  return [
    a.model,
    a.seconds === undefined ? '' : `${a.seconds < 10 ? a.seconds : Math.round(a.seconds)} s`,
    speed ? `${speed < 10 ? speed : Math.round(speed)} tokens/s` : '',
    a.state === 'stopped' ? 'stopped' : '',
    a.cutOff ? 'cut off at the length limit' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

class Chat extends HTMLElement {
  #data: ChatData | null = null;
  #context: WidgetElementContext | null = null;
  #options: Record<string, unknown> = {};
  #error: string | null = null;
  #messages: Message[] = [];
  #chatId = 0;
  #busy = false;
  #sending = false;
  /** Counts syncs, so that only the newest one goes on. */
  #turn = 0;
  #loaded = false;
  /** What each message in the log was drawn from. */
  readonly #drawn = new WeakMap<Element, string>();

  readonly #select = el('select');
  readonly #new = document.createElement('colony-button');
  readonly #log = el('div', 'log');
  readonly #empty = el('p', 'empty');
  readonly #note = el('p', 'note');
  readonly #form = el('form', 'ask');
  readonly #input = el('textarea');
  readonly #send = document.createElement('colony-button');

  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    const style = el('style');
    style.textContent = CSS;
    const box = el('div', 'box');
    const bar = el('div', 'bar');
    this.#select.setAttribute('aria-label', 'Model');
    this.#new.setAttribute('size', 'sm');
    this.#new.setAttribute('variant', 'ghost');
    this.#new.textContent = 'New chat';
    bar.append(this.#select, this.#new);
    this.#log.setAttribute('role', 'log');
    this.#log.setAttribute('aria-label', 'Chat');
    this.#log.tabIndex = 0;
    this.#note.setAttribute('role', 'alert');
    this.#input.rows = 1;
    this.#input.maxLength = 8000;
    this.#input.placeholder = 'Ask something…';
    this.#input.setAttribute('aria-label', 'Your question');
    this.#send.setAttribute('variant', 'primary');
    this.#form.append(this.#input, this.#send);
    box.append(bar, this.#log, this.#note, this.#form);
    root.append(style, box);

    this.#select.addEventListener('change', () => this.#remember(this.#select.value));
    this.#new.addEventListener('click', () => void this.#clear());
    this.#send.addEventListener('click', () => void (this.#busy ? this.#stop() : this.#ask()));
    this.#form.addEventListener('submit', (e) => e.preventDefault());
    this.#input.addEventListener('keydown', (e) => {
      // Enter sends, Shift+Enter is a new line; not while an input method composes a word.
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      if (!this.#busy) void this.#ask();
    });
    this.#say('');
  }

  set data(v: ChatData | null) {
    this.#data = v;
    this.#models();
    this.#draw();
    // A question asked in another tab shows up with the board's own refresh.
    if (!this.#busy && !this.#sending) void this.#sync();
  }
  set context(v: WidgetElementContext | null) {
    this.#context = v;
    this.#draw();
    if (!this.#loaded) void this.#sync();
  }
  set options(v: Record<string, unknown> | null) {
    this.#options = v ?? {};
  }
  set error(v: string | null) {
    this.#error = v;
    this.#draw();
  }

  connectedCallback() {
    void this.#sync();
  }
  disconnectedCallback() {
    this.#turn++;
  }

  /** Signed out, or a viewer: actions are for admins. */
  get #locked() {
    return !this.#context?.runAction || !this.#context.load;
  }

  // ---- the model ---------------------------------------------------------------------------

  get #storageKey() {
    return `colony-local-ai:${this.#context?.widgetId ?? ''}`;
  }
  /** The choice is this browser's; the widget's settings say what to start with. */
  #remember(model: string) {
    try {
      localStorage.setItem(this.#storageKey, model);
    } catch {
      /* no storage: the choice lasts until the page is closed */
    }
  }
  #models() {
    const d = this.#data;
    if (!d) return;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(this.#storageKey);
    } catch {
      /* no storage */
    }
    const list = d.model && !d.models.includes(d.model) ? [d.model, ...d.models] : d.models;
    const pick = [this.#select.value, saved, d.model].find((m) => m && list.includes(m));
    const same =
      this.#select.options.length === list.length &&
      list.every((m, i) => this.#select.options[i]!.value === m);
    // Left alone when nothing changed: it may be open.
    if (!same) this.#select.replaceChildren(...list.map((m) => new Option(m, m)));
    if (pick) this.#select.value = pick;
  }

  // ---- talking to the backend ----------------------------------------------------------------

  async #run(action: 'ask' | 'stop' | 'clear', target: string | null, params: object = {}) {
    const c = this.#context!;
    await c.runAction!(`local-ai.${action}`, target, { widgetId: c.widgetId, ...params });
  }

  async #ask() {
    const text = this.#input.value.trim();
    if (!text || this.#sending || this.#locked || !this.#data) return;
    const model = this.#select.value;
    if (!model) return this.#say(`${this.#data.server} has no model yet.`);
    const instructions = this.#options.instructions;
    this.#sending = true;
    this.#say('');
    this.#draw();
    try {
      await this.#run('ask', `integration:${this.#data.integrationId}`, {
        text,
        model,
        ...(typeof instructions === 'string' && instructions ? { instructions } : {}),
      });
      this.#input.value = '';
    } catch (err) {
      this.#say((err as Error).message); // the question stays in the box
    } finally {
      this.#sending = false;
    }
    await this.#sync(true);
  }

  async #stop() {
    await this.#run('stop', null).catch((err: Error) => this.#say(err.message));
    await this.#sync();
  }

  async #clear() {
    try {
      await this.#run('clear', null);
      this.#say('');
    } catch (err) {
      this.#say((err as Error).message);
    }
    await this.#sync();
    this.#input.focus();
  }

  /** Get what's new in the chat, and keep asking while an answer is being written. */
  async #sync(jump = false): Promise<void> {
    if (this.#locked || !this.isConnected) return;
    const turn = ++this.#turn;
    let failures = 0;
    while (turn === this.#turn) {
      // The last message may still have been growing.
      const from = Math.max(0, this.#messages.length - 1);
      try {
        const v = await this.#context!.load!<ChatView>({ view: 'chat', from: String(from) });
        if (turn !== this.#turn) return;
        this.#loaded = true;
        if (failures) this.#say('');
        failures = 0;
        if (v.id !== this.#chatId || v.from !== from) {
          // Another conversation than the one shown (a new chat, or Colony restarted).
          this.#chatId = v.id;
          this.#messages = [];
          this.#log.replaceChildren();
          if (from > 0 && v.total > 0) continue;
        }
        this.#messages.splice(v.from, Infinity, ...v.messages);
        this.#busy = v.busy;
        this.#show(v.from, jump);
        jump = false;
        if (!v.busy) return;
      } catch (err) {
        if (turn !== this.#turn) return;
        if (++failures >= TRIES) {
          this.#busy = false;
          this.#draw();
          return this.#say(`Lost the connection to Colony: ${(err as Error).message}`);
        }
      }
      await new Promise((r) => setTimeout(r, POLL_MS * 2 ** failures));
    }
  }

  // ---- drawing -------------------------------------------------------------------------------

  #say(text: string) {
    this.#note.textContent = text;
    this.#note.hidden = !text;
  }

  /** Draw the messages from `from` on; follow the end unless the reader scrolled up. */
  #show(from: number, jump: boolean) {
    const log = this.#log;
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    this.#empty.remove();
    this.#messages.slice(from).forEach((m, i) => {
      const old = log.children[from + i];
      const key = JSON.stringify(m);
      if (old && this.#drawn.get(old) === key) return;
      const node = m.role === 'user' ? el('div', 'q', m.text) : this.#answer(m);
      this.#drawn.set(node, key);
      if (old) old.replaceWith(node);
      else log.append(node);
    });
    while (log.children.length > this.#messages.length) log.lastElementChild!.remove();
    this.#draw();
    if (atEnd || jump) log.scrollTop = log.scrollHeight;
  }

  #answer(a: Answer) {
    const box = el('div', 'a');
    if (a.text) {
      const text = el('div', 'text');
      text.append(renderMarkdown(a.text));
      box.append(text);
    }
    if (a.state === 'error') box.append(el('p', 'meta bad', a.error ?? 'That failed.'));
    else if (a.state === 'waiting')
      box.append(el('p', 'meta wait', `Waiting for ${a.model}… Loading it can take a while.`));
    else if (a.state === 'thinking') box.append(el('p', 'meta wait', `${a.model} is thinking…`));
    else if (a.state === 'writing') box.append(el('p', 'meta wait', 'Writing…'));
    else box.append(el('p', 'meta', facts(a)));
    return box;
  }

  #draw() {
    const d = this.#data;
    const locked = this.#locked;
    this.#form.hidden = locked || !d;
    this.#select.hidden = locked || !d?.models.length;
    this.#new.hidden = locked || !this.#messages.length;
    // Screen readers get the answer once it's complete, not every half second of it.
    this.#log.setAttribute('aria-busy', String(this.#busy));
    this.#send.textContent = this.#busy ? 'Stop' : 'Ask';
    this.#send.setAttribute('variant', this.#busy ? 'secondary' : 'primary');
    this.#send.toggleAttribute('loading', this.#sending);
    if (this.#messages.length) return;
    this.#empty.textContent = !d
      ? (this.#error ?? '')
      : locked
        ? 'Only admins can ask questions here.'
        : !d.models.length && !d.model
          ? `${d.server} has no model yet. Install one there first.`
          : `Ask ${d.server} anything. Questions stay between Colony and that server.`;
    if (this.#empty.parentNode !== this.#log) this.#log.replaceChildren(this.#empty);
  }
}

export function register() {
  customElements.define('colony-local-ai-chat', Chat);
}
