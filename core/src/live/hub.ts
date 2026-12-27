/**
 * Live hub (ARCHITECTURE §5.8): one WebSocket per browser tab, topics instead of polling.
 *
 * Topics
 *  - `widget:<boardId>:<itemId>`: a widget's data. The hub resolves the item to its module
 *    and stored options, asks the module's data provider on the widget's interval **only while
 *    someone is subscribed**, and sends the same payload to every subscriber. It refreshes at
 *    once when the module did something (published an event, ran an action) and when the
 *    board changes.
 *  - `board:<id>`: `{ revision }` when the board is saved, so other tabs can reload it.
 *
 * Every socket may only follow boards for which its `canSee` says yes (public boards for
 * guests, signed out on a kiosk; the boards shared with them for users), checked on
 * subscription (the answer is remembered per socket for a few seconds) and again whenever the
 * board, or who may see it, changes. Guest sockets are capped in total and per address, and every
 * socket may only send so many messages per window.
 *  - `modules` is sent to every socket without subscribing: a module was installed, upgraded,
 *    enabled… The browser reloads widget types and, if it already ran that module's
 *    frontend.js, the page.
 *  - `screen` is sent to one screen (screens.ts): something to do. `screens` is sent to every
 *    signed-in socket when a screen comes, goes or shows something else.
 */
import { z } from 'zod';
import type { ColonyEvent } from '@colony/sdk';
import type { EventBus } from '../hub/events.js';
import { ScreenReport, type Screen, type ScreenCommand } from './screens.js';

export const LIVE_LIMITS = {
  topicsPerSocket: 500,
  maxMessageBytes: 64 * 1024,
  /** Data intervals are clamped to this range (seconds). */
  minIntervalSec: 5,
  maxIntervalSec: 3600,
  defaultIntervalSec: 60,
  /** A module that does something refreshes its widgets at most this often. */
  refreshGapMs: 1000,
  refreshDebounceMs: 150,
  pingMs: 30_000,
  revalidateMs: 60_000,
  /** Signed-out (kiosk) sockets at once. */
  guestSockets: 50,
  /** ...and from one address, so one client can't take every slot. */
  guestSocketsPerIp: 10,
  /**
   * Messages a socket may send per window. The page sends one message per widget when a board
   * opens, so the burst allowed is as large as the topic limit; beyond it the socket is closed.
   */
  messagesPerWindow: 600,
  messageWindowMs: 10_000,
  /** How long a socket remembers whether it may follow a board. */
  boardCacheMs: 5000,
} as const;

export type LiveStatus = 'ok' | 'loading' | 'error' | 'unavailable';

export interface LivePayload {
  topic: string;
  data?: unknown;
  status?: LiveStatus;
  /** ISO time the data was produced. */
  updatedAt?: string | null;
  /** After this many seconds without new data, the browser shows it as stale. */
  staleAfterSec?: number;
  error?: string;
}

/** What the hub needs to know about a widget item. */
export type ResolvedWidget =
  | {
      ok: true;
      key: string;
      moduleId: string;
      options: Record<string, unknown>;
      /** The widget type has a data provider. */
      hasData: boolean;
      /** Bound integration, if any. */
      integrationId?: number | null;
      /** No integration chosen, and the widget shows all it accepts (combinesIntegrations). */
      combines?: boolean;
      intervalSec?: number;
      staleAfterSec?: number;
    }
  | { ok: false; error: string };

export interface LiveDeps {
  bus: Pick<EventBus, 'subscribe'>;
  resolveWidget(boardId: number, itemId: string): Promise<ResolvedWidget>;
  widgetData(
    key: string,
    options: Record<string, unknown>,
    widgetId: string,
    integrationId?: number | null,
  ): Promise<unknown>;
  log?: { warn(obj: unknown, msg?: string): void };
  now?: () => number;
}

/** The part of a `ws` WebSocket the hub uses (also easy to fake in tests). */
export interface LiveSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  ping?(): void;
  terminate?(): void;
  on(event: 'message', fn: (data: unknown) => void): unknown;
  on(event: 'close' | 'pong', fn: () => void): unknown;
}

const OPEN = 1;
const ClientMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.enum(['sub', 'unsub']),
    topics: z.array(z.string().min(1).max(200)).max(LIVE_LIMITS.topicsPerSocket),
  }),
  /** This tab is a screen, showing this; null: no longer. */
  z.object({ type: z.literal('screen'), screen: ScreenReport.nullable() }),
]);
const WIDGET_TOPIC = /^widget:(\d{1,10}):([A-Za-z0-9_-]{1,64})$/;
const BOARD_TOPIC = /^board:(\d{1,10})$/;

/** The board a widget or board topic belongs to, else null. */
function boardOf(topic: string): number | null {
  const m = WIDGET_TOPIC.exec(topic) ?? BOARD_TOPIC.exec(topic);
  return m ? Number(m[1]) : null;
}

class Client {
  readonly topics = new Set<string>();
  /** Topics asked for whose board is still being checked. */
  readonly checking = new Set<string>();
  alive = true;
  /** Set while this tab is a screen that can be controlled from elsewhere. */
  screen: ScreenReport | null = null;
  /** Start of the current message window and the messages received in it. */
  private windowStart = 0;
  private received = 0;
  /** What `canSee` said lately, per board (also shared by lookups still running). */
  private readonly seen = new Map<number, { at: number; ok: Promise<boolean> }>();
  constructor(
    readonly socket: LiveSocket,
    /** May this socket follow that board? */
    readonly canSee?: (boardId: number) => Promise<boolean>,
    /** Signed out, on a kiosk board. */
    readonly guest = false,
    /** Set for guests: the address they connected from. */
    readonly ip?: string,
    /** Whose session it is; not for guests. */
    readonly userId?: string,
  ) {}
  /** Count one message; false when the socket sent too many in this window. */
  allow(now: number): boolean {
    if (now - this.windowStart >= LIVE_LIMITS.messageWindowMs) {
      this.windowStart = now;
      this.received = 0;
    }
    return ++this.received <= LIVE_LIMITS.messagesPerWindow;
  }
  /** The board changed: what was remembered about it no longer counts. */
  forget(boardId: number) {
    this.seen.delete(boardId);
  }
  forgetAll() {
    this.seen.clear();
  }
  /**
   * `canSee`, asked at most once per board every few seconds: a board's widgets are subscribed
   * to one by one, and each would otherwise be a database query. `fresh` skips what is
   * remembered (the board just changed).
   */
  mayFollow(boardId: number, now: number, fresh = false): Promise<boolean> {
    const hit = this.seen.get(boardId);
    if (!fresh && hit && now - hit.at < LIVE_LIMITS.boardCacheMs) return hit.ok;
    const ok = this.canSee!(boardId);
    const entry = { at: now, ok };
    this.seen.set(boardId, entry);
    // A failed lookup isn't remembered. Nor do boards pile up: the map is emptied when large.
    ok.catch(() => this.seen.get(boardId) === entry && this.seen.delete(boardId));
    if (this.seen.size > 100) {
      this.seen.clear();
      this.seen.set(boardId, entry);
    }
    return ok;
  }
  send(p: LivePayload) {
    if (this.socket.readyState === OPEN) this.socket.send(JSON.stringify(p));
  }
}

interface Feed {
  topic: string;
  boardId: number;
  itemId: string;
  clients: Set<Client>;
  widget?: Extract<ResolvedWidget, { ok: true }>;
  last?: LivePayload;
  timer?: ReturnType<typeof setInterval>;
  running?: Promise<void>;
  /** Another refresh was asked for while one was running. */
  again?: boolean;
  lastRun: number;
  pending?: ReturnType<typeof setTimeout>;
}

export class LiveHub {
  private readonly clients = new Set<Client>();
  private readonly feeds = new Map<string, Feed>();
  private readonly unsubscribe: () => void;
  private readonly now: () => number;
  private stopped = false;

  constructor(private readonly deps: LiveDeps) {
    this.now = deps.now ?? Date.now;
    this.unsubscribe = deps.bus.subscribe('*', (e) => this.onEvent(e));
  }

  get stats() {
    return { sockets: this.clients.size, feeds: this.feeds.size };
  }

  /**
   * Serve one socket. `revalidate` is called every minute; when it returns false (signed out,
   * session expired) the socket is closed with 4401. `canSee`: the boards this user may follow.
   * `userId`: whose it is; without it the tab can't be a screen.
   */
  attach(
    socket: LiveSocket,
    revalidate?: () => Promise<boolean>,
    canSee?: (boardId: number) => Promise<boolean>,
    userId?: string,
  ): void {
    this.serve(new Client(socket, canSee, false, undefined, userId), revalidate);
  }

  /** The screens there are now, in the order they connected. */
  screens(): Screen[] {
    return [...this.clients].flatMap((c) =>
      c.screen && c.userId !== undefined ? [{ ...c.screen, userId: c.userId }] : [],
    );
  }

  /** Tell a screen to do something. False: it's gone. */
  tellScreen(screen: Pick<Screen, 'id' | 'userId'>, command: ScreenCommand): boolean {
    for (const c of this.clients) {
      if (c.screen?.id !== screen.id || c.userId !== screen.userId) continue;
      c.send({ topic: 'screen', status: 'ok', data: command });
      return true;
    }
    return false;
  }

  private setScreen(client: Client, screen: ScreenReport | null) {
    if (client.guest || client.userId === undefined) return;
    if (screen) {
      // The same id twice: a tab that reconnected before its old socket was given up, or a
      // duplicated tab. The newest keeps the id; the other, if it's there, picks another.
      for (const c of this.clients) {
        if (c === client || c.userId !== client.userId || c.screen?.id !== screen.id) continue;
        c.screen = null;
        c.send({ topic: 'screen', status: 'ok', data: { type: 'new-id' } });
      }
    }
    if (JSON.stringify(client.screen) === JSON.stringify(screen)) return;
    client.screen = screen;
    this.screensChanged();
  }

  private screensChanged() {
    const msg: LivePayload = { topic: 'screens', status: 'ok', data: {} };
    for (const c of this.clients) if (!c.guest) c.send(msg);
  }

  /** Serve a signed-out socket that may only follow boards `canSee` allows (kiosks). */
  attachGuest(
    socket: LiveSocket,
    canSee: (boardId: number) => Promise<boolean>,
    ip?: string,
  ): void {
    const guests = [...this.clients].filter((c) => c.guest);
    if (guests.length >= LIVE_LIMITS.guestSockets) return socket.close(1013, 'too many kiosks');
    if (
      ip !== undefined &&
      guests.filter((c) => c.ip === ip).length >= LIVE_LIMITS.guestSocketsPerIp
    ) {
      return socket.close(1013, 'too many kiosks');
    }
    this.serve(new Client(socket, canSee, true, ip));
  }

  private serve(client: Client, revalidate?: () => Promise<boolean>): void {
    const socket = client.socket;
    this.clients.add(client);
    socket.on('message', (raw) => this.onMessage(client, raw));
    socket.on('pong', () => (client.alive = true));
    const ping = setInterval(() => {
      if (!client.alive) return socket.terminate?.();
      client.alive = false;
      socket.ping?.();
    }, LIVE_LIMITS.pingMs);
    const check = revalidate
      ? setInterval(() => {
          void revalidate().then(
            (ok) => ok || socket.close(4401, 'signed out'),
            () => {},
          );
        }, LIVE_LIMITS.revalidateMs)
      : undefined;
    socket.on('close', () => {
      clearInterval(ping);
      if (check) clearInterval(check);
      this.clients.delete(client);
      for (const t of client.topics) this.leave(client, t);
      if (client.screen && !this.stopped) this.screensChanged();
    });
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe();
    for (const f of this.feeds.values()) this.stopFeed(f);
    this.feeds.clear();
    for (const c of this.clients) c.socket.close(1001, 'server stopping');
    this.clients.clear();
  }

  // ---- client messages -------------------------------------------------------------------

  private onMessage(client: Client, raw: unknown) {
    if (!client.allow(this.now())) return client.socket.close(1008, 'too many messages');
    const text = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : '';
    if (text.length > LIVE_LIMITS.maxMessageBytes) return client.socket.close(1009, 'too big');
    let msg: z.infer<typeof ClientMessage>;
    try {
      msg = ClientMessage.parse(JSON.parse(text));
    } catch {
      return client.socket.close(1003, 'bad message');
    }
    if (msg.type === 'screen') return this.setScreen(client, msg.screen);
    for (const topic of msg.topics) {
      if (msg.type === 'unsub') {
        client.checking.delete(topic);
        this.leave(client, topic);
      } else if (client.canSee && boardOf(topic) !== null) {
        const boardId = boardOf(topic)!;
        client.checking.add(topic);
        client.mayFollow(boardId, this.now()).then(
          (ok) => {
            // Left meanwhile, or already following.
            if (!client.checking.delete(topic) || !this.clients.has(client)) return;
            if (client.topics.has(topic)) return;
            if (!ok) return client.send({ topic, status: 'error', error: 'forbidden' });
            if (client.topics.size >= LIVE_LIMITS.topicsPerSocket) {
              return client.send({ topic, status: 'error', error: 'too_many_topics' });
            }
            this.join(client, topic);
          },
          () => {
            if (client.checking.delete(topic))
              client.send({ topic, status: 'error', error: 'forbidden' });
          },
        );
      } else if (!client.topics.has(topic)) {
        if (client.topics.size >= LIVE_LIMITS.topicsPerSocket) {
          client.send({ topic, status: 'error', error: 'too_many_topics' });
          continue;
        }
        this.join(client, topic);
      }
    }
  }

  private join(client: Client, topic: string) {
    const w = WIDGET_TOPIC.exec(topic);
    if (w) {
      client.topics.add(topic);
      let feed = this.feeds.get(topic);
      if (!feed) {
        feed = { topic, boardId: Number(w[1]), itemId: w[2]!, clients: new Set(), lastRun: 0 };
        this.feeds.set(topic, feed);
        feed.clients.add(client);
        client.send({ topic, status: 'loading' });
        void this.resolve(feed, true);
      } else {
        feed.clients.add(client);
        client.send(feed.last ?? { topic, status: 'loading' });
      }
      return;
    }
    if (BOARD_TOPIC.test(topic)) {
      client.topics.add(topic);
      return;
    }
    client.send({ topic, status: 'error', error: 'unknown_topic' });
  }

  private leave(client: Client, topic: string) {
    client.topics.delete(topic);
    const feed = this.feeds.get(topic);
    if (!feed) return;
    feed.clients.delete(client);
    if (feed.clients.size === 0) {
      this.stopFeed(feed);
      this.feeds.delete(topic);
    }
  }

  // ---- widget feeds ----------------------------------------------------------------------

  private broadcast(feed: Feed, p: LivePayload) {
    feed.last = p;
    for (const c of feed.clients) c.send(p);
  }

  private stopFeed(feed: Feed) {
    if (feed.timer) clearInterval(feed.timer);
    if (feed.pending) clearTimeout(feed.pending);
    feed.timer = feed.pending = undefined;
  }

  /** (Re)read the item: module, options, interval. Fetches if anything relevant changed. */
  private async resolve(feed: Feed, first = false): Promise<void> {
    let r: ResolvedWidget;
    try {
      r = await this.deps.resolveWidget(feed.boardId, feed.itemId);
    } catch (err) {
      r = { ok: false, error: (err as Error).message };
    }
    if (this.feeds.get(feed.topic) !== feed) return; // everyone left meanwhile
    if (!r.ok) {
      this.stopFeed(feed);
      feed.widget = undefined;
      this.broadcast(feed, { topic: feed.topic, status: 'unavailable', error: r.error });
      return;
    }
    const before = feed.widget;
    feed.widget = r;
    const changed =
      first ||
      !before ||
      before.key !== r.key ||
      before.integrationId !== r.integrationId ||
      before.combines !== r.combines ||
      JSON.stringify(before.options) !== JSON.stringify(r.options);
    if (!r.hasData) {
      this.stopFeed(feed);
      if (changed) {
        this.broadcast(feed, { topic: feed.topic, status: 'ok', data: null, updatedAt: null });
      }
      return;
    }
    const interval = Math.min(
      LIVE_LIMITS.maxIntervalSec,
      Math.max(LIVE_LIMITS.minIntervalSec, r.intervalSec ?? LIVE_LIMITS.defaultIntervalSec),
    );
    if (changed || !feed.timer || before?.intervalSec !== r.intervalSec) {
      this.stopFeed(feed);
      feed.timer = setInterval(() => void this.refresh(feed), interval * 1000);
      feed.timer.unref?.();
      await this.refresh(feed);
    }
  }

  private staleAfter(w: Extract<ResolvedWidget, { ok: true }>) {
    const interval = w.intervalSec ?? LIVE_LIMITS.defaultIntervalSec;
    return w.staleAfterSec ?? interval * 3;
  }

  /** Ask the provider once. One run at a time per feed; asks made meanwhile run once after. */
  private refresh(feed: Feed): Promise<void> {
    if (feed.running) {
      feed.again = true;
      return feed.running;
    }
    const w = feed.widget;
    if (!w?.hasData || this.stopped) return Promise.resolve();
    feed.lastRun = this.now();
    feed.running = (async () => {
      try {
        const data = await this.deps.widgetData(w.key, w.options, feed.itemId, w.integrationId);
        if (this.feeds.get(feed.topic) !== feed || feed.widget !== w) return;
        this.broadcast(feed, {
          topic: feed.topic,
          status: 'ok',
          data,
          updatedAt: new Date(this.now()).toISOString(),
          staleAfterSec: this.staleAfter(w),
        });
      } catch (err) {
        if (this.feeds.get(feed.topic) !== feed) return;
        // Keep the last good data: the widget shows it, marked with the error.
        this.broadcast(feed, {
          topic: feed.topic,
          status: 'error',
          error: (err as Error).message.slice(0, 500),
          data: feed.last?.data ?? null,
          updatedAt: feed.last?.updatedAt ?? null,
          staleAfterSec: this.staleAfter(w),
        });
      }
    })().finally(() => {
      feed.running = undefined;
      if (feed.again) {
        feed.again = false;
        this.soon(feed);
      }
    });
    return feed.running;
  }

  /** Refresh after a short debounce, and not more than once per refreshGapMs. */
  private soon(feed: Feed) {
    if (feed.pending || !this.feeds.has(feed.topic)) return;
    const wait = Math.max(
      LIVE_LIMITS.refreshDebounceMs,
      feed.lastRun + LIVE_LIMITS.refreshGapMs - this.now(),
    );
    feed.pending = setTimeout(() => {
      feed.pending = undefined;
      void this.refresh(feed);
    }, wait);
    feed.pending.unref?.();
  }

  /** Someone's role changed or their account is gone: check every board being followed. */
  recheckAll(): void {
    const ids = new Set<number>();
    for (const c of this.clients) {
      c.forgetAll();
      for (const t of [...c.topics, ...c.checking]) {
        const id = boardOf(t);
        if (id !== null) ids.add(id);
      }
    }
    for (const id of ids) this.recheck(id);
  }

  /** A board changed, or who may see it: sockets following it lose it if they no longer may. */
  private recheck(boardId: number) {
    for (const c of this.clients) {
      if (!c.canSee) continue;
      c.forget(boardId);
      const mine = [...c.topics, ...c.checking].filter((t) => boardOf(t) === boardId);
      if (!mine.length) continue;
      void c.mayFollow(boardId, this.now(), true).then(
        (ok) => ok || this.revoke(c, boardId, mine),
        () => this.revoke(c, boardId, mine),
      );
    }
  }

  private revoke(c: Client, boardId: number, topics: string[]) {
    for (const t of topics) {
      c.checking.delete(t);
      this.leave(c, t);
    }
    c.send({ topic: `board:${boardId}`, status: 'error', error: 'forbidden' });
  }

  // ---- bus -------------------------------------------------------------------------------

  private onEvent(e: ColonyEvent) {
    if (this.stopped) return;
    const payload = (e.payload ?? {}) as Record<string, unknown>;
    // A module did something: its widgets may show something new.
    let moduleId: string | null = null;
    if (e.source.startsWith('module:')) moduleId = e.source.slice('module:'.length);
    else if (e.type === 'check.updated' && typeof payload.module === 'string') {
      moduleId = payload.module;
    } else if (e.type === 'action.ran' && typeof payload.action === 'string') {
      moduleId = payload.action.split('.')[0] ?? null;
    }
    if (moduleId) {
      for (const f of this.feeds.values()) if (f.widget?.moduleId === moduleId) this.soon(f);
    }

    if (/^integration\.(created|updated|deleted)$/.test(e.type) && e.source === 'core') {
      const id = Number(payload.id);
      for (const f of this.feeds.values())
        if (f.widget?.integrationId === id || f.widget?.combines) void this.resolve(f, true);
    }

    if (e.type === 'board.updated' || e.type === 'board.deleted') {
      const id = Number(payload.id);
      this.recheck(id);
      for (const f of this.feeds.values()) if (f.boardId === id) void this.resolve(f);
      const topic = `board:${id}`;
      const msg: LivePayload = {
        topic,
        status: 'ok',
        data: e.type === 'board.deleted' ? { deleted: true } : { revision: payload.revision },
      };
      for (const c of this.clients) if (c.topics.has(topic)) c.send(msg);
    }

    if (e.type === 'appearance.updated' && e.source === 'core') {
      const msg: LivePayload = { topic: 'appearance', status: 'ok', data: {} };
      for (const c of this.clients) c.send(msg);
    }

    // Agent list and device pages refresh (samples are too chatty and carry no UI change).
    if (e.type.startsWith('agent.') && e.type !== 'agent.sample' && e.source === 'core') {
      const msg: LivePayload = {
        topic: 'agents',
        status: 'ok',
        data: { id: String(payload.id ?? ''), event: e.type },
      };
      for (const c of this.clients) if (!c.guest) c.send(msg);
    }

    if (e.type.startsWith('module.') && e.source === 'core') {
      const id = String(payload.id ?? '');
      const msg: LivePayload = { topic: 'modules', status: 'ok', data: { id, event: e.type } };
      for (const c of this.clients) c.send(msg);
      // Enabled, disabled, upgraded: widgets of that module may appear, vanish or change.
      for (const f of this.feeds.values()) {
        if (f.widget?.moduleId === id || !f.widget) void this.resolve(f, true);
      }
    }
  }
}
