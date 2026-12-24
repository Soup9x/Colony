import type { Hook, Logged, Need, StatusLine } from './reports.ts';

/**
 * What a session is doing, from what it reported. Hooks say it outright (needs someone,
 * finished). Without them, as in cloud sessions, it is worked out from its events: Claude replied
 * and used no tool since, so it finished, or it waits for an answer; those can't be told apart.
 *
 * All times are Colony's own clock, except where events are put in order.
 */

export interface Session {
  key: string;
  /** The inbox address it reports to, and the name that had. */
  box: string;
  machine: string;
  cloud: boolean;
  project: string;
  title: string;
  model: string;
  /** Percent, when known. */
  context: number | null;
  state: 'working' | 'waiting' | 'done' | 'failed';
  need?: Need;
  error?: string;
  interrupted?: boolean;
  /** In this state since. */
  since: number;
  startedAt: number;
  /** Something was last heard then. */
  activeAt: number;
  /** What was heard last: Claude is thinking after a prompt or a tool's result. */
  last: 'think' | 'reply';
  /** It was given something to do: opening Claude Code isn't that yet. */
  used: boolean;
  /** Its hooks reach Colony. */
  hooked: boolean;
  /** The prompt it was working on when it stopped: later news of that one is old. */
  closed: string;
  tools: Record<string, { tool: string; at: number }>;
  /** Helper agents and when each was last heard. */
  agents: Record<string, number>;
  /** The `since` a notification was sent for. */
  notified?: number;
}

export interface Seen {
  state: Session['state'];
  since: number;
  /** Finished, or waiting for someone: there is no telling. */
  unsure: boolean;
  /** The tool it is running. */
  tool: string | null;
  agents: number;
}

const MIN = 60_000;
export const TIMING = {
  /** No tool followed Claude's reply for this long: it is done. Events come every 5 s. */
  settleMs: 45_000,
  /** One reply can take this long, with nothing heard. */
  thinkMs: 15 * MIN,
  toolMs: 60 * MIN,
  agentMs: 3 * MIN,
};
const MAX_TOOLS = 50;

export const newSession = (key: string, now: number): Session => ({
  key,
  box: '',
  machine: '',
  cloud: false,
  project: '',
  title: '',
  model: '',
  context: null,
  state: 'done',
  since: now,
  startedAt: now,
  activeAt: now,
  last: 'reply',
  used: false,
  hooked: false,
  closed: '',
  tools: {},
  agents: {},
});

function become(s: Session, state: Session['state'], now: number) {
  if (s.state !== state) s.since = now;
  s.state = state;
  delete s.need;
  delete s.error;
  delete s.interrupted;
}

export function applyLog(s: Session, e: Logged, now: number): void {
  s.cloud = e.cloud;
  if (e.project) s.project = e.project;
  const { what } = e;
  // It named the session, say: no sign of work.
  if (what.is === 'reply' && !what.main && !e.agent) return;
  s.used = true;
  if (e.agent) {
    if (what.is === 'agent-end') delete s.agents[e.agent];
    else if (now - e.at < TIMING.agentMs) s.agents[e.agent] = e.at;
    s.activeAt = Math.max(s.activeAt, e.at);
    return;
  }
  if (what.is === 'agent-end') return;
  if (what.is === 'reply') s.model = what.request.model || s.model;
  // Sent before it stopped, and here after: events come in batches.
  if (s.closed && e.prompt === s.closed) return;

  s.activeAt = Math.max(s.activeAt, e.at);
  // Only what can't happen while it waits ends the waiting.
  if (s.state !== 'waiting' || what.is !== 'reply') become(s, 'working', e.at);
  switch (what.is) {
    case 'prompt':
      s.tools = {};
      s.last = 'think';
      s.since = e.at;
      break;
    case 'reply':
      s.tools = {};
      s.last = 'reply';
      break;
    case 'tool-start':
      if (Object.keys(s.tools).length < MAX_TOOLS) s.tools[what.id] = { tool: what.tool, at: e.at };
      s.last = 'think';
      break;
    default:
      delete s.tools[what.id];
      s.last = 'think';
  }
}

export function applyHook(s: Session, h: Hook, now: number): void {
  s.hooked = true;
  if (h.what.is !== 'ended') s.used = true;
  s.project ||= h.project;
  if (h.model) s.model = h.model;
  s.activeAt = now;
  const { what } = h;
  const stop = () => {
    s.closed = h.prompt;
    s.tools = {};
    s.last = 'reply';
  };
  switch (what.is) {
    case 'prompt':
      become(s, 'working', now);
      s.since = now;
      s.closed = '';
      s.tools = {};
      s.last = 'think';
      break;
    case 'waiting':
      become(s, 'waiting', now);
      s.need = what.for;
      break;
    case 'done':
      stop();
      if (what.background) {
        // Claude goes on by itself when the background work is ready.
        become(s, 'working', now);
        s.last = 'think';
        break;
      }
      become(s, 'done', now);
      if (what.interrupted) s.interrupted = true;
      break;
    case 'failed':
      stop();
      become(s, 'failed', now);
      s.error = what.error;
      break;
    case 'ended':
      stop();
      // Closing the window after an error is having seen it.
      become(s, 'done', now);
      s.agents = {};
  }
}

export function applyStatus(s: Session, l: StatusLine): void {
  if (l.project) s.project = l.project;
  if (l.title) s.title = l.title;
  if (l.model) s.model = l.model;
  if (l.context !== null) s.context = l.context;
}

/** What it is doing now, going by how long ago what was heard. */
export function see(s: Session, now: number): Seen {
  const agents = Object.values(s.agents).filter((at) => now - at < TIMING.agentMs).length;
  const tool =
    Object.values(s.tools)
      .filter((t) => now - t.at < TIMING.toolMs)
      .sort((a, b) => b.at - a.at)[0]?.tool ?? null;
  const base = { state: s.state, since: s.since, unsure: false, tool: null, agents: 0 };
  if (s.state !== 'working')
    return s.state === 'done' && agents ? { ...base, state: 'working', agents } : base;
  const quiet = now - s.activeAt;
  const patience = s.last === 'reply' && !s.hooked ? TIMING.settleMs : TIMING.thinkMs;
  if (tool || agents || quiet < patience) return { ...base, tool, agents };
  return { ...base, state: 'done', since: s.activeAt, unsure: true };
}
