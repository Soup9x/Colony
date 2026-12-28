import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveClient } from './live.js';

class FakeSocket {
  static all: FakeSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.drop(1000);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  drop(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}
const last = () => FakeSocket.all.at(-1)!;

describe('LiveClient', () => {
  beforeEach(() => {
    FakeSocket.all = [];
    vi.useFakeTimers();
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // no jitter: wait = backoff
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps reconnecting while Colony restarts, then subscribes again and says so', () => {
    const client = new LiveClient(() => 'ws://colony/api/v1/live');
    const reconnected = vi.fn();
    client.onReconnect = reconnected;
    client.use('widget:1', () => {});
    last().open();
    expect(reconnected).not.toHaveBeenCalled();

    // The server goes away; every attempt fails (a 503 during startup closes the socket too).
    last().drop();
    for (let i = 0; i < 12; i++) {
      const before = FakeSocket.all.length;
      vi.advanceTimersByTime(30_000);
      expect(FakeSocket.all.length).toBe(before + 1);
      last().drop();
    }

    vi.advanceTimersByTime(30_000);
    last().open();
    expect(reconnected).toHaveBeenCalledTimes(1);
    expect(JSON.parse(last().sent[0]!)).toEqual({ type: 'sub', topics: ['widget:1'] });
    client.close();
  });

  it('wake() reconnects at once instead of waiting out the backoff', () => {
    const client = new LiveClient(() => 'ws://colony/api/v1/live');
    client.on('modules', () => {});
    last().open();
    last().drop();
    expect(FakeSocket.all.length).toBe(1);
    client.wake();
    expect(FakeSocket.all.length).toBe(2);
    // Connected or connecting: nothing to do.
    client.wake();
    expect(FakeSocket.all.length).toBe(2);
    client.close();
  });

  it('does not reconnect after the session ended', () => {
    const client = new LiveClient(() => 'ws://colony/api/v1/live');
    const signedOut = vi.fn();
    client.onSignedOut = signedOut;
    client.on('modules', () => {});
    last().open();
    last().drop(4401);
    vi.advanceTimersByTime(120_000);
    client.wake();
    expect(signedOut).toHaveBeenCalledTimes(1);
    expect(FakeSocket.all.length).toBe(1);
    client.close();
  });

  it('says again what this tab shows as a screen after a reconnect, until it stops being one', () => {
    const client = new LiveClient(() => 'ws://colony/api/v1/live');
    const told = vi.fn();
    client.on('screen', told);
    client.setScreen({ boardId: 1 });
    last().open();
    const one = { type: 'screen', screen: { boardId: 1 } };
    expect(last().sent.map((m) => JSON.parse(m) as unknown)).toEqual([one]);
    last().onmessage?.({ data: '{"topic":"screen","data":{"type":"pause"}}' });
    expect(told).toHaveBeenCalledWith({ topic: 'screen', data: { type: 'pause' } });

    last().drop();
    client.wake();
    last().open();
    expect(last().sent.map((m) => JSON.parse(m) as unknown)).toEqual([one]);
    client.setScreen(null);
    expect(JSON.parse(last().sent.at(-1)!)).toEqual({ type: 'screen', screen: null });
    last().drop();
    client.wake();
    last().open();
    expect(last().sent).toEqual([]);
    client.close();
  });
});
