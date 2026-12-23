import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ColonyEvent } from '@colony/sdk';
import {
  LiveHub,
  LIVE_LIMITS,
  type LivePayload,
  type LiveSocket,
  type ResolvedWidget,
} from './hub.js';

class FakeSocket implements LiveSocket {
  readyState = 1;
  sent: LivePayload[] = [];
  closed: number | null = null;
  private handlers: Record<string, ((d?: unknown) => void)[]> = {};
  send(d: string) {
    this.sent.push(JSON.parse(d) as LivePayload);
  }
  close(code = 1000) {
    this.closed = code;
    this.readyState = 3;
    this.emit('close');
  }
  on(ev: string, fn: (d?: unknown) => void) {
    (this.handlers[ev] ??= []).push(fn);
  }
  emit(ev: string, d?: unknown) {
    for (const fn of this.handlers[ev] ?? []) fn(d);
  }
  msg(type: 'sub' | 'unsub', ...topics: string[]) {
    this.emit('message', Buffer.from(JSON.stringify({ type, topics })));
  }
  last(topic: string) {
    return this.sent.filter((p) => p.topic === topic).at(-1);
  }
}

function fakeBus() {
  const subs: ((e: ColonyEvent) => void)[] = [];
  return {
    subscribe: (_p: string, fn: (e: ColonyEvent) => void) => {
      subs.push(fn);
      return () => void subs.splice(subs.indexOf(fn), 1);
    },
    emit: (e: Partial<ColonyEvent> & { type: string }) =>
      subs.forEach((fn) =>
        fn({ id: 'x', source: 'core', time: '', payload: null, ...e } as ColonyEvent),
      ),
  };
}

const widget = (over: Partial<Extract<ResolvedWidget, { ok: true }>> = {}): ResolvedWidget => ({
  ok: true,
  key: 'hello.greeting',
  moduleId: 'hello',
  options: { name: 'world' },
  hasData: true,
  intervalSec: 30,
  ...over,
});

let bus: ReturnType<typeof fakeBus>;
let resolved: ResolvedWidget;
let calls: number;
let fail: boolean;
let hub: LiveHub;

beforeEach(() => {
  vi.useFakeTimers();
  bus = fakeBus();
  resolved = widget();
  calls = 0;
  fail = false;
  hub = new LiveHub({
    bus,
    resolveWidget: async () => resolved,
    widgetData: async (_k, options) => {
      calls++;
      if (fail) throw new Error('provider broke');
      return { n: calls, options };
    },
  });
});
afterEach(() => {
  hub.stop();
  vi.useRealTimers();
});

const T = 'widget:1:abc';

describe('live hub', () => {
  it('fetches once for many subscribers, then on the interval, and stops when they leave', async () => {
    const a = new FakeSocket();
    const b = new FakeSocket();
    hub.attach(a);
    hub.attach(b);
    a.msg('sub', T);
    expect(a.last(T)?.status).toBe('loading');
    await vi.advanceTimersByTimeAsync(0);
    b.msg('sub', T);
    expect(calls).toBe(1);
    expect(a.last(T)).toMatchObject({ status: 'ok', data: { n: 1 }, staleAfterSec: 90 });
    expect(b.last(T)).toMatchObject({ status: 'ok', data: { n: 1 } }); // cached, no new call

    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toBe(2);
    expect(b.last(T)?.data).toMatchObject({ n: 2 });

    a.msg('unsub', T);
    b.close();
    expect(hub.stats.feeds).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toBe(2);
  });

  it('refreshes right away when the module acts, at most once per gap', async () => {
    const s = new FakeSocket();
    hub.attach(s);
    s.msg('sub', T);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(LIVE_LIMITS.refreshGapMs);
    bus.emit({ type: 'action.ran', payload: { action: 'hello.greet' } });
    bus.emit({ type: 'hello.greeted', source: 'module:hello' });
    await vi.advanceTimersByTimeAsync(LIVE_LIMITS.refreshDebounceMs);
    expect(calls).toBe(2);
    expect(s.last(T)?.data).toMatchObject({ n: 2 });
    // Other modules' events don't matter.
    bus.emit({ type: 'other.thing', source: 'module:other' });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toBe(2);
  });

  it('keeps the last data on errors and reports items that are gone', async () => {
    const s = new FakeSocket();
    hub.attach(s);
    s.msg('sub', T);
    await vi.advanceTimersByTimeAsync(0);
    fail = true;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(s.last(T)).toMatchObject({ status: 'error', error: 'provider broke', data: { n: 1 } });

    resolved = { ok: false, error: 'not_found' };
    bus.emit({ type: 'board.updated', payload: { id: 1, revision: 7 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(s.last(T)).toMatchObject({ status: 'unavailable', error: 'not_found' });
  });

  it('picks up new options when the board is saved, and tells board subscribers', async () => {
    const s = new FakeSocket();
    hub.attach(s);
    s.msg('sub', T, 'board:1');
    await vi.advanceTimersByTimeAsync(0);
    resolved = widget({ options: { name: 'Ada' } });
    bus.emit({ type: 'board.updated', payload: { id: 1, revision: 8 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(s.last('board:1')).toMatchObject({ data: { revision: 8 } });
    expect(s.last(T)?.data).toMatchObject({ options: { name: 'Ada' } });
    // Unchanged options: no extra fetch.
    const before = calls;
    bus.emit({ type: 'board.updated', payload: { id: 1, revision: 9 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(before);
  });

  it('widgets without a data provider get one empty payload', async () => {
    resolved = widget({ hasData: false });
    const s = new FakeSocket();
    hub.attach(s);
    s.msg('sub', T);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toBe(0);
    expect(s.last(T)).toMatchObject({ status: 'ok', data: null });
  });

  it('tells every socket about module changes', async () => {
    const s = new FakeSocket();
    hub.attach(s);
    bus.emit({ type: 'module.upgraded', payload: { id: 'hello' } });
    expect(s.last('modules')).toMatchObject({ data: { id: 'hello', event: 'module.upgraded' } });
  });

  it('closes on bad messages and unknown topics get an error', () => {
    const s = new FakeSocket();
    hub.attach(s);
    s.msg('sub', 'secrets:all');
    expect(s.last('secrets:all')).toMatchObject({ status: 'error', error: 'unknown_topic' });
    s.emit('message', Buffer.from('{"type":"exec"}'));
    expect(s.closed).toBe(1003);
    expect(hub.stats.sockets).toBe(0);
  });

  it('closes the socket when the session is no longer valid', async () => {
    const s = new FakeSocket();
    let valid = true;
    hub.attach(s, async () => valid);
    await vi.advanceTimersByTimeAsync(LIVE_LIMITS.revalidateMs);
    expect(s.closed).toBeNull();
    valid = false;
    await vi.advanceTimersByTimeAsync(LIVE_LIMITS.revalidateMs);
    expect(s.closed).toBe(4401);
  });

  it('lets guests follow only boards they may see, and drops them when that changes', async () => {
    let publicBoards = new Set([1]);
    const g = new FakeSocket();
    hub.attachGuest(g, async (id) => publicBoards.has(id));
    g.msg('sub', T, 'widget:2:abc', 'board:1');
    await vi.advanceTimersByTimeAsync(0);
    expect(g.last(T)?.status).toBe('ok');
    expect(g.last('widget:2:abc')).toMatchObject({ status: 'error', error: 'forbidden' });

    // Board 1 stops being public: the guest loses it.
    publicBoards = new Set();
    bus.emit({ type: 'board.updated', payload: { id: 1, revision: 2 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(g.last('board:1')).toMatchObject({ status: 'error', error: 'forbidden' });
    expect(hub.stats.feeds).toBe(0);
  });

  it('drops a subscription that was withdrawn while its board was being checked', async () => {
    const u = new FakeSocket();
    hub.attach(u, undefined, async () => true);
    u.msg('sub', T);
    u.msg('unsub', T);
    await vi.advanceTimersByTimeAsync(0);
    expect(hub.stats.feeds).toBe(0);
    u.msg('sub', T);
    await vi.advanceTimersByTimeAsync(0);
    expect(u.last(T)?.status).toBe('ok');
  });

  it('caps guest sockets', () => {
    for (let i = 0; i < LIVE_LIMITS.guestSockets; i++)
      hub.attachGuest(new FakeSocket(), async () => true);
    const extra = new FakeSocket();
    hub.attachGuest(extra, async () => true);
    expect(extra.closed).toBe(1013);
    // Signed-in sockets don't count against it.
    const user = new FakeSocket();
    hub.attach(user);
    expect(user.closed).toBeNull();
  });

  it('caps guest sockets per address', () => {
    for (let i = 0; i < LIVE_LIMITS.guestSocketsPerIp; i++)
      hub.attachGuest(new FakeSocket(), async () => true, '10.0.0.1');
    const extra = new FakeSocket();
    hub.attachGuest(extra, async () => true, '10.0.0.1');
    expect(extra.closed).toBe(1013);
    const other = new FakeSocket();
    hub.attachGuest(other, async () => true, '10.0.0.2');
    expect(other.closed).toBeNull();
  });

  it('asks once per board whether a guest may see it, until the board changes', async () => {
    let asked = 0;
    let open = true;
    const g = new FakeSocket();
    hub.attachGuest(g, async () => (asked++, open));
    g.msg('sub', T, 'widget:1:other', 'board:1');
    g.msg('sub', 'widget:1:third');
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toBe(1);
    expect(g.last(T)?.status).toBe('ok');

    // Remembered only briefly.
    await vi.advanceTimersByTimeAsync(LIVE_LIMITS.boardCacheMs);
    g.msg('sub', 'widget:1:fourth');
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toBe(2);

    // A change to the board is never answered from memory, also for a guest not yet on it.
    const late = new FakeSocket();
    hub.attachGuest(late, async () => open);
    late.msg('sub', 'board:2');
    await vi.advanceTimersByTimeAsync(0);
    late.msg('unsub', 'board:2');
    open = false;
    bus.emit({ type: 'board.updated', payload: { id: 2, revision: 2 } });
    late.msg('sub', 'board:2');
    await vi.advanceTimersByTimeAsync(0);
    expect(late.last('board:2')).toMatchObject({ status: 'error', error: 'forbidden' });
  });

  it('closes a socket that sends too many messages', async () => {
    const s = new FakeSocket();
    hub.attach(s);
    for (let i = 0; i < LIVE_LIMITS.messagesPerWindow; i++) s.msg('unsub', 'board:1');
    expect(s.closed).toBeNull();
    s.msg('unsub', 'board:1');
    expect(s.closed).toBe(1008);

    // A new window starts the count again.
    const t = new FakeSocket();
    hub.attach(t);
    for (let i = 0; i < LIVE_LIMITS.messagesPerWindow; i++) t.msg('unsub', 'board:1');
    await vi.advanceTimersByTimeAsync(LIVE_LIMITS.messageWindowMs);
    t.msg('unsub', 'board:1');
    expect(t.closed).toBeNull();
  });
});
