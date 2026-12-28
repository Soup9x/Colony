/**
 * The live hub client (ARCHITECTURE §5.8): one WebSocket per tab, shared by every widget.
 * Components read topics with useLive(); the socket subscribes to a topic while at least one
 * component uses it, reconnects with backoff and re-subscribes after a reconnect. While
 * Colony restarts (an update, a restore) the socket can't open: it keeps trying for as long
 * as that takes, at once when the tab comes back to the front or the network returns, and
 * tells the app when it is connected again (onReconnect), since events were missed.
 */
import { useCallback, useSyncExternalStore } from 'react';

export type LiveStatus = 'ok' | 'loading' | 'error' | 'unavailable';

export interface LiveMessage<T = unknown> {
  topic: string;
  data?: T;
  status?: LiveStatus;
  updatedAt?: string | null;
  staleAfterSec?: number;
  error?: string;
}

type Listener = () => void;

interface Entry {
  refs: number;
  listeners: Set<Listener>;
  last?: LiveMessage;
}

/** Topics the server sends to everyone, without a subscription. */
const BROADCAST = new Set(['modules', 'appearance', 'agents', 'screen', 'screens']);
const MAX_BACKOFF_MS = 30_000;

export class LiveClient {
  private socket: WebSocket | null = null;
  private readonly entries = new Map<string, Entry>();
  private readonly broadcast = new Map<string, Set<(m: LiveMessage) => void>>();
  private backoff = 1000;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  /** What this tab shows as a screen (screen.tsx); null: it isn't one. */
  private screen: object | null = null;
  /** The socket was open before: the next open is a reconnect. */
  private wasOpen = false;
  /** Called when the server closes the socket because the session ended. */
  onSignedOut: () => void = () => {};
  /** Called when the socket is open again after it was lost (e.g. Colony restarted). */
  onReconnect: () => void = () => {};

  constructor(private readonly url: () => string) {}

  /** Start using a topic; returns the function that stops using it. */
  use(topic: string, listener: Listener): () => void {
    let e = this.entries.get(topic);
    if (!e) this.entries.set(topic, (e = { refs: 0, listeners: new Set() }));
    e.refs++;
    e.listeners.add(listener);
    if (e.refs === 1) this.send({ type: 'sub', topics: [topic] });
    this.ensure();
    return () => {
      const cur = this.entries.get(topic);
      if (!cur) return;
      cur.listeners.delete(listener);
      if (--cur.refs > 0) return;
      // Keep the last value briefly so a remount (e.g. a layout change) is instant.
      setTimeout(() => {
        const again = this.entries.get(topic);
        if (again && again.refs === 0) {
          this.entries.delete(topic);
          this.send({ type: 'unsub', topics: [topic] });
        }
      }, 2000);
    };
  }

  get(topic: string): LiveMessage | undefined {
    return this.entries.get(topic)?.last;
  }

  /** Listen to a broadcast topic (e.g. `modules`). */
  on(topic: string, fn: (m: LiveMessage) => void): () => void {
    let set = this.broadcast.get(topic);
    if (!set) this.broadcast.set(topic, (set = new Set()));
    set.add(fn);
    this.ensure();
    return () => void set.delete(fn);
  }

  /** Tell Colony what this tab shows as a screen, now and after every reconnect. */
  setScreen(screen: object | null) {
    const was = this.screen;
    this.screen = screen;
    if (screen || was) this.send({ type: 'screen', screen });
    if (screen) this.ensure();
  }

  close() {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.socket?.close();
    this.socket = null;
  }

  /** Don't sit out the rest of a backoff wait: try to connect now (if anyone is listening). */
  wake() {
    if (!this.timer || this.closed) return;
    clearTimeout(this.timer);
    this.timer = null;
    if (this.entries.size || this.broadcast.size) this.ensure();
  }

  /** After the session ended: connect again, now signed out (public boards go on). */
  resume() {
    if (this.entries.size || this.broadcast.size) this.ensure();
  }

  private send(
    msg: { type: 'sub' | 'unsub'; topics: string[] } | { type: 'screen'; screen: object | null },
  ) {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    if (msg.type !== 'screen' && !msg.topics.length) return;
    this.socket.send(JSON.stringify(msg));
  }

  private ensure() {
    if (this.socket || this.timer || this.closed) return;
    const ws = new WebSocket(this.url());
    this.socket = ws;
    ws.onopen = () => {
      this.backoff = 1000;
      if (this.wasOpen) this.onReconnect();
      this.wasOpen = true;
      const topics = [...this.entries.entries()].filter(([, e]) => e.refs > 0).map(([t]) => t);
      for (let i = 0; i < topics.length; i += 200) {
        this.send({ type: 'sub', topics: topics.slice(i, i + 200) });
      }
      if (this.screen) this.send({ type: 'screen', screen: this.screen });
    };
    ws.onmessage = (ev) => {
      let msg: LiveMessage;
      try {
        msg = JSON.parse(String(ev.data)) as LiveMessage;
      } catch {
        return;
      }
      if (BROADCAST.has(msg.topic)) {
        for (const fn of this.broadcast.get(msg.topic) ?? []) fn(msg);
        return;
      }
      const e = this.entries.get(msg.topic);
      if (!e) return;
      e.last = msg;
      for (const l of e.listeners) l();
    };
    ws.onclose = (ev) => {
      if (this.socket === ws) this.socket = null;
      if (this.closed) return;
      if (ev.code === 4401) {
        this.onSignedOut();
        return;
      }
      const wait = this.backoff * (0.75 + Math.random() / 2);
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF_MS);
      this.timer = setTimeout(() => {
        this.timer = null;
        if (this.entries.size || this.broadcast.size) this.ensure();
      }, wait);
    };
  }
}

export const live = new LiveClient(() => {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/api/v1/live`;
});
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => live.wake());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') live.wake();
  });
}

/** The latest message on a topic (undefined until the first one); null topic = nothing. */
export function useLive<T = unknown>(topic: string | null): LiveMessage<T> | undefined {
  const subscribe = useCallback(
    (onChange: Listener) => (topic ? live.use(topic, onChange) : () => {}),
    [topic],
  );
  const snapshot = useCallback(() => (topic ? live.get(topic) : undefined), [topic]);
  return useSyncExternalStore(subscribe, snapshot) as LiveMessage<T> | undefined;
}
