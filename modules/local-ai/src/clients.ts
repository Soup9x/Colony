import type { Json, Sdk, WidgetIntegration } from '@colony/sdk';

/**
 * Two ways to talk to a model server: Ollama's own API, and the OpenAI chat API that most
 * other self-hosted servers offer. Answers are read defensively, as these are other people's
 * APIs.
 */

export type Kind = 'ollama' | 'openai';

export interface Conn {
  kind: Kind;
  /** What it's called in messages. */
  name: string;
  /** Without a trailing slash, and without the `/v1` of an OpenAI base address. */
  base: string;
  key: string;
  /** PEM: a CA or self-signed certificate to trust besides the public ones. */
  caCert?: string;
}

/** A problem worth showing as it is. */
export class AiError extends Error {}

export function connOf(
  kind: Kind,
  config: Record<string, Json>,
  secrets: Record<string, string>,
): Conn {
  const url = typeof config.url === 'string' ? config.url.trim() : '';
  if (!/^https?:\/\//i.test(url)) throw new AiError('The address must start with http(s)://.');
  const caCert = typeof config.caCert === 'string' ? config.caCert.trim() : '';
  return {
    kind,
    name: kind === 'ollama' ? 'Ollama' : 'The AI server',
    base: url.replace(/\/+$/, '').replace(/\/v1$/, ''),
    key: secrets.apiKey ?? '',
    ...(caCert ? { caCert } : {}),
  };
}

export function connFor(integration: WidgetIntegration | undefined): Conn {
  if (!integration)
    throw new AiError(
      'Choose your AI server in the widget settings. Add it first under Admin → Integrations.',
    );
  const kind = integration.type.split('.').pop();
  if (kind !== 'ollama' && kind !== 'openai') throw new AiError('That is not an AI server.');
  return connOf(kind, integration.config, integration.secrets);
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clip = (s: string, n = 300) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const parse = (s: string): Obj => {
  try {
    return obj(JSON.parse(s));
  } catch {
    return {};
  }
};

const init = (c: Conn) => ({
  headers: {
    accept: 'application/json',
    ...(c.key ? { authorization: `Bearer ${c.key}` } : {}),
  } as Record<string, string>,
  ...(c.caCert ? { caCert: c.caCert } : {}),
});

/** What went wrong between Colony and the server, and what to do about it. */
function connectionProblem(c: Conn, err: unknown): Error {
  const e = err as Error & { code?: string };
  if (e.code === 'ERR_PERMISSION' || e.code === 'ERR_ABORTED') return e;
  const m = e.message;
  if (e.code === 'ERR_TIMEOUT') return new AiError(`${c.name} did not answer in time.`);
  if (/ECONNREFUSED/.test(m)) {
    return new AiError(
      c.kind === 'ollama'
        ? `Nothing answers at ${c.base}. Is Ollama running there, with OLLAMA_HOST=0.0.0.0 so other machines can reach it?`
        : `Nothing answers at ${c.base}. Is the server running, and listening on more than its own machine?`,
    );
  }
  if (/SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|CERT_UNTRUSTED/.test(m)) {
    return new AiError(
      c.caCert
        ? `${c.name}'s certificate isn't the one you gave, or isn't signed by it. Paste it again under Certificate to trust.`
        : `Colony doesn't trust the certificate of ${c.base}. Edit the integration and paste the certificate under Certificate to trust.`,
    );
  }
  if (/ALTNAME/.test(m)) {
    return new AiError(
      `The certificate of ${c.base} is for another name. Use the address it was made for.`,
    );
  }
  return new AiError(`${c.name} can't be reached: ${clip(m, 160)}`);
}

/** A status that isn't 2xx, with the server's own explanation when it gives one. */
function refusal(c: Conn, status: number, body: string): AiError {
  if (status === 401 || status === 403) return new AiError(`${c.name} refused the API key.`);
  const said = errorIn(parse(body));
  return new AiError(said ? `${c.name}: ${said}` : `${c.name} answered HTTP ${status}.`);
}

/** `{error: "…"}` (Ollama) or `{error: {message: "…"}}` (OpenAI). */
function errorIn(o: Obj): string {
  return clip(str(o.error) || str(obj(o.error).message));
}

async function get(sdk: Sdk, c: Conn, path: string): Promise<Obj> {
  let res;
  try {
    res = await sdk.http.fetch(`${c.base}${path}`, { ...init(c), timeoutMs: 8_000 });
  } catch (err) {
    throw connectionProblem(c, err);
  }
  if (!res.ok) throw refusal(c, res.status, res.body);
  try {
    return obj(JSON.parse(res.body));
  } catch {
    throw new AiError(`${c.base} did not answer with JSON. Is the address right?`);
  }
}

/** The models that can be asked, in the server's order. Embedding models can't. */
export async function models(sdk: Sdk, c: Conn): Promise<string[]> {
  const path = c.kind === 'ollama' ? '/api/tags' : '/v1/models';
  const o = await get(sdk, c, path);
  const list = c.kind === 'ollama' ? o.models : o.data;
  if (!Array.isArray(list)) {
    // Ollama with no models may say null.
    if (c.kind === 'ollama' && 'models' in o) return [];
    throw new AiError(
      `${c.base} is not ${c.kind === 'ollama' ? 'an Ollama server' : 'an OpenAI-compatible server'}.`,
    );
  }
  return arr(list)
    .map((m) => ({ name: str(m.name) || str(m.id), can: m.capabilities }))
    .filter(({ name, can }) =>
      // Newer Ollamas say what a model can do; otherwise its name has to tell.
      Array.isArray(can) ? can.includes('completion') : !/embed|minilm|(^|\/)bge-/i.test(name),
    )
    .map((m) => m.name)
    .filter(Boolean)
    .slice(0, 200);
}

/** Ollama's version; null when it doesn't say. */
export async function version(sdk: Sdk, c: Conn): Promise<string | null> {
  if (c.kind !== 'ollama') return null;
  return get(sdk, c, '/api/version').then(
    (o) => str(o.version) || null,
    () => null,
  );
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** A piece of an answer. */
export interface Piece {
  text?: string;
  /** The model is reasoning (its thoughts aren't shown). */
  thinking?: boolean;
  /** Stopped at its length limit, not because it was finished. */
  cutOff?: boolean;
  tokensPerSec?: number;
}

/**
 * How long a server may stay silent. Before the first word it loads the model from disk and
 * reads the whole question, which takes minutes on a machine without a GPU.
 */
const SILENCE_MS = 5 * 60_000;

/** Ask, and pass on the answer piece by piece. Resolves when it is complete. */
export async function chat(
  sdk: Sdk,
  c: Conn,
  q: { model: string; messages: ChatMessage[]; signal: AbortSignal },
  onPiece: (p: Piece) => void,
): Promise<void> {
  const read = c.kind === 'ollama' ? ollamaLine : openaiLine;
  let rest = '';
  let finished = false;
  const line = (raw: string) => {
    const r = raw.trim() ? read(raw.trim()) : null;
    if (!r) return;
    if (r.error) throw new AiError(`${c.name}: ${r.error}`);
    if (r.finished) finished = true;
    onPiece(r.piece);
  };
  const base = init(c);
  let res;
  try {
    res = await sdk.http.stream(
      `${c.base}${c.kind === 'ollama' ? '/api/chat' : '/v1/chat/completions'}`,
      {
        ...base,
        method: 'POST',
        headers: { ...base.headers, 'content-type': 'application/json' },
        body: JSON.stringify({ model: q.model, messages: q.messages, stream: true }),
        idleTimeoutMs: SILENCE_MS,
        signal: q.signal,
      },
      (text) => {
        const lines = (rest + text).split('\n');
        rest = lines.pop()!;
        lines.forEach(line);
      },
    );
    line(rest);
  } catch (err) {
    throw err instanceof AiError ? err : connectionProblem(c, err);
  }
  if (!res.ok) throw refusal(c, res.status, res.body);
  if (!finished) throw new AiError(`${c.name} broke off before the answer was complete.`);
}

interface Line {
  piece: Piece;
  finished?: boolean;
  error?: string;
}

/** `{"message":{"content":"The","thinking":""},"done":false}`, one per line. */
function ollamaLine(raw: string): Line | null {
  const o = parse(raw);
  if (o.error) return { piece: {}, error: errorIn(o) || 'unknown error' };
  const m = obj(o.message);
  const count = num(o.eval_count);
  const ns = num(o.eval_duration);
  return {
    finished: o.done === true,
    piece: {
      ...(str(m.content) ? { text: str(m.content) } : {}),
      ...(str(m.thinking) ? { thinking: true } : {}),
      ...(o.done_reason === 'length' ? { cutOff: true } : {}),
      ...(count && ns ? { tokensPerSec: count / (ns / 1e9) } : {}),
    },
  };
}

/** Server-sent events: `data: {"choices":[{"delta":{"content":"The"}}]}` … `data: [DONE]`. */
function openaiLine(raw: string): Line | null {
  // An error may also come as a bare JSON line. Comments and event names are skipped.
  const data = raw.startsWith('data:') ? raw.slice(5).trim() : raw.startsWith('{') ? raw : '';
  if (!data) return null;
  if (data === '[DONE]') return { piece: {}, finished: true };
  const o = parse(data);
  if (o.error) return { piece: {}, error: errorIn(o) || 'unknown error' };
  const choice = arr(o.choices)[0] ?? {};
  const delta = obj(choice.delta);
  const speed = num(obj(o.timings).predicted_per_second); // llama.cpp
  return {
    finished: Boolean(choice.finish_reason),
    piece: {
      ...(str(delta.content) ? { text: str(delta.content) } : {}),
      ...(str(delta.reasoning_content) || str(delta.reasoning) ? { thinking: true } : {}),
      ...(choice.finish_reason === 'length' ? { cutOff: true } : {}),
      ...(speed ? { tokensPerSec: speed } : {}),
    },
  };
}
