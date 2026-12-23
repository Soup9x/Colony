/**
 * What Claude Code sends, read into the few facts Colony keeps. Three things arrive:
 *  - its events (OpenTelemetry logs as OTLP/JSON, below `v1/logs`): every request and tool call;
 *  - its hooks (`hook`): a prompt was sent, it needs someone, it finished;
 *  - its status line (`status`): the session's name and the plan's limits.
 * Hooks carry prompts, answers and paths, and events an email address: only the fields named here
 * are ever read, and nothing else is stored or logged.
 */

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, max = 100): string =>
  typeof v === 'string'
    ? v
        .replace(/\p{Cc}+/gu, ' ')
        .trim()
        .slice(0, max)
    : '';
const num = (v: unknown): number => {
  const n = typeof v === 'string' && v ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
};
const count = (v: unknown) => Math.min(Math.round(num(v)), 1e12);

export interface Request {
  id: string;
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Millionths of a US dollar, as Claude Code estimates it. */
  cost: number;
}

/** One of Claude Code's own events. */
export interface Logged {
  /** The session: a cloud session's own id, which stays the same when it is resumed. */
  key: string;
  cloud: boolean;
  /** Epoch ms, by Colony's clock: the newest event of a batch has only just happened. */
  at: number;
  /** Epoch ms, by the clock of the computer that sent it. */
  sentAt: number;
  project: string;
  prompt: string;
  /** A helper agent's; absent for the main conversation. */
  agent?: string;
  what:
    | { is: 'prompt' }
    | { is: 'reply'; main: boolean; request: Request }
    | { is: 'tool-start'; id: string; tool: string }
    | { is: 'tool-refused'; id: string }
    | { is: 'tool-end'; id: string }
    | { is: 'agent-end' };
}

/** OTLP's `{key, value: {stringValue | intValue | …}}` list, as an object. */
function attributes(raw: unknown): Obj {
  const out: Obj = {};
  for (const a of list(raw)) {
    const { key, value } = obj(a);
    if (typeof key === 'string') out[key] = Object.values(obj(value))[0];
  }
  return out;
}

/** Turns of the conversation itself, not Claude Code naming the session or tidying up. */
const MAIN = /^(repl_main_thread|sdk)/;

export function readLogs(body: unknown, now: number): Logged[] {
  const out: Logged[] = [];
  for (const r of list(obj(body).resourceLogs)) {
    const shared = attributes(obj(obj(r).resource).attributes);
    for (const s of list(obj(r).scopeLogs)) {
      for (const l of list(obj(s).logRecords)) {
        const a = { ...shared, ...attributes(obj(l).attributes) };
        const cloud = str(a['ccr.session.id']);
        const key = cloud || str(a['session.id']);
        const what = key ? readEvent(a, key) : null;
        if (!what) continue;
        const sent = Date.parse(str(a['event.timestamp']));
        const agent = str(a.agent_id);
        out.push({
          key,
          cloud: cloud !== '',
          at: now,
          sentAt: Number.isNaN(sent) ? now : Math.min(sent, now),
          project: str(a['vcs.repository.name']),
          prompt: str(a['prompt.id']),
          ...(agent ? { agent } : {}),
          what,
        });
      }
    }
  }
  const newest = Math.max(...out.map((e) => e.sentAt));
  for (const e of out) e.at = now - (newest - e.sentAt);
  return out.sort((a, b) => a.at - b.at);
}

function readEvent(a: Obj, key: string): Logged['what'] | null {
  const tool = str(a.tool_use_id);
  switch (a['event.name']) {
    case 'user_prompt':
      return { is: 'prompt' };
    case 'api_request':
      return {
        is: 'reply',
        main: MAIN.test(str(a.query_source)),
        request: {
          id:
            str(a.request_id) ||
            str(a.client_request_id) ||
            `${key}:${str(a['event.timestamp'])}:${num(a['event.sequence'])}`,
          model: str(a.model, 60),
          input: count(a.input_tokens),
          output: count(a.output_tokens),
          cacheRead: count(a.cache_read_tokens),
          cacheWrite: count(a.cache_creation_tokens),
          cost: count(a.cost_usd_micros) || count(num(a.cost_usd) * 1e6),
        },
      };
    case 'tool_decision':
      if (!tool) return null;
      return a.decision === 'reject'
        ? { is: 'tool-refused', id: tool }
        : { is: 'tool-start', id: tool, tool: str(a.tool_name, 60) };
    case 'tool_result':
      return tool ? { is: 'tool-end', id: tool } : null;
    case 'subagent_completed':
      return { is: 'agent-end' };
    default:
      return null;
  }
}

export type Need = 'permission' | 'question' | 'input';

export interface Hook {
  key: string;
  project: string;
  prompt: string;
  model: string;
  what:
    | { is: 'prompt' }
    | { is: 'waiting'; for: Need }
    | { is: 'done'; interrupted: boolean; background: boolean }
    | { is: 'failed'; error: string }
    | { is: 'ended' };
}

const NEEDS: Record<string, Need> = {
  permission_prompt: 'permission',
  elicitation_dialog: 'question',
  elicitation_url_dialog: 'question',
  agent_needs_input: 'input',
};
/** Background work that Claude goes on with once it is ready; a dev server isn't. */
const WAKES = new Set(['subagent', 'workflow', 'teammate', 'cloud session']);

export function readHook(body: unknown): Hook | null {
  const b = obj(body);
  const key = str(b.session_id);
  if (!key) return null;
  const what = ((): Hook['what'] | null => {
    switch (b.hook_event_name) {
      case 'UserPromptSubmit':
        return { is: 'prompt' };
      case 'Notification': {
        const need = NEEDS[str(b.notification_type)];
        return need ? { is: 'waiting', for: need } : null;
      }
      case 'Stop':
        return {
          is: 'done',
          interrupted: false,
          background: list(b.background_tasks).some((t) => WAKES.has(str(obj(t).type))),
        };
      case 'Interrupt':
        return { is: 'done', interrupted: true, background: false };
      case 'StopFailure':
        return { is: 'failed', error: str(b.error, 40) };
      case 'SessionEnd':
        return { is: 'ended' };
      default:
        return null;
    }
  })();
  return (
    what && {
      key,
      project: folder(b.cwd),
      prompt: str(b.prompt_id),
      model: str(b.model, 60),
      what,
    }
  );
}

/** The last part of a path, Windows ones too. */
const folder = (path: unknown) => str(str(path, 1000).split(/[\\/]/).filter(Boolean).at(-1));

export const WINDOWS = ['five_hour', 'seven_day', 'spend_limit'] as const;
export type LimitId = (typeof WINDOWS)[number];
export interface Limit {
  /** 0 to 100, or more. */
  used: number;
  /** Epoch ms. */
  resetsAt: number;
}

export interface StatusLine {
  key: string;
  project: string;
  title: string;
  model: string;
  modelName: string;
  /** How full its context is, in percent. */
  context: number | null;
  limits: Partial<Record<LimitId, Limit>>;
}

export function readStatus(body: unknown): StatusLine | null {
  const b = obj(body);
  const key = str(b.session_id);
  if (!key) return null;
  const workspace = obj(b.workspace);
  const used = obj(b.context_window).used_percentage;
  const limits: StatusLine['limits'] = {};
  for (const id of WINDOWS) {
    const l = obj(obj(b.rate_limits)[id]);
    if (typeof l.used_percentage !== 'number' || !num(l.resets_at)) continue;
    limits[id] = {
      used: Math.min(num(l.used_percentage), 1000),
      resetsAt: num(l.resets_at) * 1000,
    };
  }
  return {
    key,
    project: str(obj(workspace.repo).name) || folder(workspace.project_dir ?? b.cwd),
    title: str(b.session_name, 120),
    model: str(obj(b.model).id, 60),
    modelName: str(obj(b.model).display_name, 60),
    context: typeof used === 'number' ? Math.min(Math.max(used, 0), 100) : null,
    limits,
  };
}
