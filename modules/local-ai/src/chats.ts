import type { Sdk } from '@colony/sdk';
import { AiError, chat, type ChatMessage, type Conn } from './clients.ts';

/**
 * The conversations, one per person and widget. They live in this process's memory only:
 * nothing asked or answered is written to Colony's database, its backups or its logs. A
 * restart of the module or of Colony forgets them.
 */

export interface Question {
  role: 'user';
  text: string;
}
export interface Answer {
  role: 'assistant';
  text: string;
  model: string;
  /** `waiting`: nothing has arrived yet (the server may be loading the model). */
  state: 'waiting' | 'thinking' | 'writing' | 'done' | 'stopped' | 'error';
  error?: string;
  /** The model reached its length limit. */
  cutOff?: boolean;
  seconds?: number;
  tokensPerSec?: number;
}
export type Message = Question | Answer;

/** What the widget gets for `context.load({ view: 'chat', from: '<index>' })`. */
export interface ChatView {
  /** Changes when a new conversation is started. */
  id: number;
  total: number;
  busy: boolean;
  /** The messages from index `from` on. */
  from: number;
  messages: Message[];
}

interface Chat {
  id: number;
  messages: Message[];
  running: AbortController | null;
  usedAt: number;
}

export const LIMITS = {
  chats: 50,
  forgetAfterMs: 12 * 3600_000,
  /** Questions and answers kept per conversation. */
  messages: 100,
  /** Of the conversation, sent along with a question: the oldest is left out beyond this. */
  historyChars: 24_000,
  answerChars: 100_000,
};

const running = (m: Message | undefined): m is Answer =>
  m?.role === 'assistant' && ['waiting', 'thinking', 'writing'].includes(m.state);

/** Without the `<think>…</think>` some servers leave at the start of the text. */
export function withoutThoughts(text: string): { text: string; thinking: boolean } {
  const m = /^\s*<think>/.exec(text);
  if (!m) return { text, thinking: false };
  const end = text.indexOf('</think>');
  return end < 0
    ? { text: '', thinking: true }
    : { text: text.slice(end + '</think>'.length).trimStart(), thinking: false };
}

/** What to send: the instructions, then as much of the end of the conversation as fits. */
export function history(messages: Message[], instructions: string): ChatMessage[] {
  const out: ChatMessage[] = [];
  let chars = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    let turn: ChatMessage[];
    if (m.role === 'user') turn = [{ role: 'user', content: m.text }];
    else {
      const q = messages[--i];
      // A question that got no answer isn't part of the conversation.
      if (!m.text || q?.role !== 'user') continue;
      turn = [
        { role: 'user', content: q.text },
        { role: 'assistant', content: m.text },
      ];
    }
    chars += turn.reduce((n, t) => n + t.content.length, 0);
    if (out.length && chars > LIMITS.historyChars) break;
    out.unshift(...turn);
  }
  return instructions ? [{ role: 'system', content: instructions }, ...out] : out;
}

export class Chats {
  private readonly chats = new Map<string, Chat>();
  private lastId = Date.now();

  constructor(private readonly now: () => number = Date.now) {}

  view(key: string, from = 0): ChatView {
    const c = this.chats.get(key);
    if (!c) return { id: 0, total: 0, busy: false, from: 0, messages: [] };
    const at = Math.min(Math.max(0, from), c.messages.length);
    return {
      id: c.id,
      total: c.messages.length,
      busy: c.running !== null,
      from: at,
      messages: c.messages.slice(at),
    };
  }

  /** Ask in this conversation. Returns at once; the answer grows in the background. */
  ask(
    sdk: Sdk,
    key: string,
    conn: Conn,
    q: { text: string; model: string; instructions: string },
  ): void {
    this.forgetOld();
    let c = this.chats.get(key);
    if (c?.running) throw new AiError('The last question is still being answered.');
    if (!c) {
      c = { id: ++this.lastId, messages: [], running: null, usedAt: 0 };
      this.chats.set(key, c);
    }
    if (c.messages.length >= LIMITS.messages)
      throw new AiError('This chat is full. Start a new one.');
    c.usedAt = this.now();
    c.messages.push({ role: 'user', text: q.text });
    const messages = history(c.messages, q.instructions);
    const answer: Answer = { role: 'assistant', text: '', model: q.model, state: 'waiting' };
    c.messages.push(answer);
    c.running = new AbortController();
    void this.answer(sdk, c, conn, answer, { model: q.model, messages });
  }

  private async answer(
    sdk: Sdk,
    c: Chat,
    conn: Conn,
    answer: Answer,
    q: { model: string; messages: ChatMessage[] },
  ): Promise<void> {
    const abort = c.running!;
    const started = this.now();
    let raw = '';
    try {
      await chat(sdk, conn, { ...q, signal: abort.signal }, (p) => {
        if (abort.signal.aborted) return;
        raw += p.text ?? '';
        const shown = withoutThoughts(raw);
        answer.text = shown.text;
        if (shown.text.trim()) answer.state = 'writing';
        else if (p.thinking || shown.thinking) answer.state = 'thinking';
        if (p.cutOff) answer.cutOff = true;
        if (p.tokensPerSec) answer.tokensPerSec = Math.round(p.tokensPerSec * 10) / 10;
        if (raw.length > LIMITS.answerChars) {
          answer.cutOff = true;
          abort.abort();
        }
      });
      answer.state = 'done';
      if (!answer.text.trim()) {
        answer.state = 'error';
        answer.error = answer.cutOff
          ? 'The model used up its length limit before it got to an answer.'
          : 'The model gave an empty answer.';
      }
    } catch (err) {
      if (abort.signal.aborted) answer.state = answer.cutOff ? 'done' : 'stopped';
      else {
        answer.state = 'error';
        answer.error = (err as Error).message;
      }
    } finally {
      answer.seconds = Math.round((this.now() - started) / 100) / 10;
      c.usedAt = this.now();
      if (c.running === abort) c.running = null;
    }
  }

  stop(key: string): void {
    const c = this.chats.get(key);
    if (!c?.running) return;
    c.running.abort();
    // Done with at once: the next question needn't wait for the server to hang up.
    c.running = null;
    const last = c.messages.at(-1);
    if (running(last)) last.state = 'stopped';
  }

  clear(key: string): void {
    this.stop(key);
    this.chats.delete(key);
  }

  stopAll(): void {
    for (const key of this.chats.keys()) this.stop(key);
  }

  private forgetOld() {
    const old = this.now() - LIMITS.forgetAfterMs;
    const idle = [...this.chats].filter(([, c]) => !c.running);
    idle.sort(([, a], [, b]) => a.usedAt - b.usedAt);
    let over = this.chats.size - LIMITS.chats + 1;
    for (const [key, c] of idle) if (over-- > 0 || c.usedAt < old) this.chats.delete(key);
  }
}
