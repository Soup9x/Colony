import { createPublicKey, verify } from 'node:crypto';
import { createFakeCore } from '@colony/sdk/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Manifest } from '@colony/sdk';
import manifestJson from '../manifest.json' with { type: 'json' };
import type { Holdings, Watchlist } from './backend.ts';
import mod from './backend.ts';
import { keyOf, publicOf, signature } from './robinhood.ts';
import { tidy } from './stocks.ts';

const manifest = manifestJson as unknown as Manifest;
const START = new Date('2026-12-28T15:00:00Z');
beforeEach(() => vi.useFakeTimers({ now: START, toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

const QUOTES: Record<string, object> = {
  AAPL: { c: 210, d: 10, dp: 5, h: 212, l: 199, o: 200, pc: 200, t: 1 },
  VOO: { c: 495, d: -5, dp: -1, h: 501, l: 494, o: 500, pc: 500, t: 1 },
  NOPE: { c: 0, d: null, dp: null, h: 0, l: 0, o: 0, pc: 0, t: 0 },
};
const coin = (symbol: string, price: number, change: number, cap = 1e9, id = symbol) => ({
  id,
  symbol,
  name: symbol.toUpperCase(),
  image: `https://coin-images.coingecko.com/${id}.png`,
  current_price: price,
  market_cap: cap,
  high_24h: price * 1.1,
  low_24h: price * 0.9,
  price_change_24h: change,
  price_change_percentage_24h: (change / (price - change)) * 100,
});
type Reply = { status: number; body: string };
const json = (v: unknown, status = 200): Reply => ({ status, body: JSON.stringify(v) });

interface Setup {
  settings?: Record<string, string>;
  finnhub?: (path: string, q: URLSearchParams) => Reply | undefined;
  gecko?: (path: string, q: URLSearchParams) => Reply | undefined;
  robinhood?: (url: URL, headers: Record<string, string>) => Reply;
}
async function setup(o: Setup = {}) {
  const calls: { method: string; url: URL; headers: Record<string, string> }[] = [];
  const core = createFakeCore(mod, {
    manifest,
    settings: o.settings ?? { finnhubKey: 'fh-key' },
    http(req) {
      const url = new URL(req.url);
      const headers = (req.headers ?? {}) as Record<string, string>;
      calls.push({ method: req.method ?? 'GET', url, headers });
      const q = url.searchParams;
      if (url.host === 'finnhub.io') {
        const path = url.pathname.replace('/api/v1', '');
        const own = o.finnhub?.(path, q);
        if (own) return own;
        if (path === '/quote') return json(QUOTES[q.get('symbol')!] ?? QUOTES.NOPE);
        if (path === '/stock/market-status')
          return json({ exchange: 'US', holiday: null, isOpen: true, session: 'regular' });
        if (path === '/stock/profile2')
          return json(
            q.get('symbol') === 'AAPL'
              ? { name: 'Apple Inc', logo: 'https://static2.finnhub.io/a.png' }
              : {},
          );
        return json({
          result: [
            { symbol: 'VOO', description: 'VANGUARD S&P 500 ETF', type: 'ETP' },
            { symbol: 'VOO.MX', description: 'VANGUARD', type: 'ETP' },
          ],
        });
      }
      if (url.host === 'api.coingecko.com') {
        const path = url.pathname.replace('/api/v3', '');
        const own = o.gecko?.(path, q);
        if (own) return own;
        if (path === '/search')
          return json({
            coins: [
              { id: 'solana', symbol: 'SOL', name: 'Solana' },
              { id: 'other', symbol: 'SOL', name: 'Not Solana' },
            ],
          });
        return json(
          [
            coin('btc', 100_000, 2_000),
            coin('eth', 4_000, -100),
            coin('eth', 1, 0, 5, 'fake'),
          ].filter((c) => q.get('symbols')!.split(',').includes(c.symbol)),
        );
      }
      return o.robinhood!(url, headers);
    },
  });
  await core.start();
  const count = (path: string) => calls.filter((c) => c.url.pathname.endsWith(path)).length;
  return { core, calls, count };
}
const watch = (core: { widget: (p: string, o: never) => Promise<unknown> }, o: object) =>
  core.widget('watchlist', o as never) as Promise<Watchlist>;

describe('the watchlist', () => {
  it('shows stocks and coins in the order they were typed', async () => {
    const { core, calls } = await setup();
    const w = await watch(core, { stocks: 'voo, AAPL', coins: 'eth;BTC' });
    expect(w.rows.map((r) => r.symbol)).toEqual(['VOO', 'AAPL', 'ETH', 'BTC']);
    expect(w.rows[1]).toMatchObject({
      name: 'Apple Inc',
      logo: 'https://static2.finnhub.io/a.png',
      price: 210,
      percent: 5,
      low: 199,
      high: 212,
    });
    // A fund has no profile: its name comes from the search.
    expect(w.rows[0]!.name).toBe('Vanguard S&P 500 ETF');
    // The largest coin with that symbol.
    expect(w.rows[2]).toMatchObject({ kind: 'crypto', price: 4_000, change: -100 });
    expect(w.market).toEqual({ open: true, session: 'regular', holiday: null });
    expect(w.problems).toEqual([]);
    // The key goes in a header, never in an address.
    const quote = calls.find((c) => c.url.pathname.endsWith('/quote'))!;
    expect(quote.headers['X-Finnhub-Token']).toBe('fh-key');
    expect(calls.some((c) => c.url.href.includes('fh-key'))).toBe(false);
  });

  it('can put the biggest move first', async () => {
    const { core } = await setup();
    const w = await watch(core, { stocks: 'VOO, AAPL', coins: 'BTC', sort: 'move' });
    expect(w.rows.map((r) => r.symbol)).toEqual(['AAPL', 'BTC', 'VOO']);
  });

  it('starts with two coins, and stays empty when asked to', async () => {
    const { core } = await setup();
    expect((await watch(core, {})).rows.map((r) => r.symbol)).toEqual(['BTC', 'ETH']);
    expect(await watch(core, { stocks: '', coins: '' })).toMatchObject({ empty: true, rows: [] });
  });

  it('names what has no price', async () => {
    const { core } = await setup();
    const w = await watch(core, { stocks: 'AAPL, NOPE, <b>', coins: 'BTC, WAT' });
    expect(w.unknown).toEqual(['NOPE', 'WAT', '<B>']);
  });

  it('shares prices between widgets and keeps them for a while', async () => {
    const { core, count } = await setup();
    await Promise.all([
      watch(core, { stocks: 'AAPL', coins: 'BTC' }),
      watch(core, { stocks: 'AAPL', coins: 'BTC' }),
    ]);
    expect([count('/quote'), count('/coins/markets')]).toEqual([1, 1]);
    later(60_000);
    await watch(core, { stocks: 'AAPL', coins: 'BTC' });
    expect([count('/quote'), count('/coins/markets')]).toEqual([2, 1]);
    later(5 * 60_000);
    await watch(core, { stocks: 'AAPL', coins: 'BTC' });
    expect([count('/quote'), count('/coins/markets')]).toEqual([3, 2]);
  });

  it('asks for the coins of every board in one request', async () => {
    const { core, calls } = await setup();
    await watch(core, { coins: 'BTC' });
    await watch(core, { coins: 'ETH' });
    const last = calls.filter((c) => c.url.pathname.endsWith('/coins/markets')).at(-1)!;
    expect(last.url.searchParams.get('symbols')).toBe('btc,eth');
  });

  it('leaves stocks alone for longer while the market is closed', async () => {
    const { core, count } = await setup({
      finnhub: (path) =>
        path === '/stock/market-status'
          ? json({ isOpen: false, session: null, holiday: 'Christmas' })
          : undefined,
    });
    expect((await watch(core, { stocks: 'AAPL', coins: '' })).market?.holiday).toBe('Christmas');
    later(5 * 60_000);
    await watch(core, { stocks: 'AAPL', coins: '' });
    expect(count('/quote')).toBe(1);
  });

  it('stays below the free limit', async () => {
    vi.useFakeTimers({ now: START, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    const { core, calls } = await setup({ finnhub: () => json(QUOTES.AAPL) });
    const many = (from: number) => Array.from({ length: 25 }, (_, i) => `S${from + i}`).join(',');
    const work = Promise.all([0, 25, 50].map((n) => watch(core, { stocks: many(n), coins: '' })));
    await vi.advanceTimersByTimeAsync(20_000);
    const all = await work;
    expect(calls.length).toBeLessThanOrEqual(50);
    expect(all.flatMap((w) => w.waiting).length).toBeGreaterThan(0);
  });

  it('still shows crypto without a Finnhub key', async () => {
    const { core, calls } = await setup({ settings: {} });
    const w = await watch(core, { stocks: 'AAPL', coins: 'BTC' });
    expect(w.rows.map((r) => r.symbol)).toEqual(['BTC']);
    expect(w.problems[0]).toContain('free Finnhub key');
    expect(w.stuck).toEqual(['AAPL']);
    expect(calls.every((c) => c.url.host === 'api.coingecko.com')).toBe(true);
    await expect(watch(core, { stocks: 'AAPL', coins: '' })).rejects.toThrow('free Finnhub key');
  });

  it('keeps the last prices when a service fails, and says so', async () => {
    let status = 200;
    const { core, count } = await setup({
      gecko: () => (status === 200 ? undefined : json({}, status)),
      finnhub: () => (status === 200 ? undefined : json({}, status)),
    });
    await watch(core, { stocks: 'AAPL', coins: 'BTC' });
    status = 429;
    later(6 * 60_000);
    const w = await watch(core, { stocks: 'AAPL', coins: 'BTC' });
    expect(w.rows).toHaveLength(2);
    expect(w.problems).toHaveLength(2);
    // And leaves them alone for a moment.
    const before = count('/coins/markets');
    await watch(core, { stocks: 'AAPL', coins: 'BTC' });
    expect(count('/coins/markets')).toBe(before);
  });

  it('says when a key is wrong, and tries a new one at once', async () => {
    const { core } = await setup({
      finnhub: (path) => (path === '/quote' && bad ? json({}, 401) : undefined),
    });
    let bad = true;
    await expect(watch(core, { stocks: 'AAPL', coins: '' })).rejects.toThrow("doesn't accept");
    bad = false;
    await core.setSettings({ finnhubKey: 'new' });
    expect((await watch(core, { stocks: 'AAPL', coins: '' })).rows).toHaveLength(1);
  });
});

describe('when Finnhub refuses something else than prices', () => {
  const extras = (status: number) => (path: string) =>
    path === '/quote' ? undefined : json({ error: 'x' }, status);
  it.each([401, 403, 500])('still shows prices (HTTP %i)', async (status) => {
    const { core } = await setup({ finnhub: extras(status) });
    await core.lookup('stocks', 'aapl').catch(() => {});
    for (let i = 0; i < 2; i++) {
      const w = await watch(core, { stocks: 'AAPL', coins: '' });
      expect(w).toMatchObject({ rows: [{ symbol: 'AAPL', price: 210 }], problems: [], stuck: [] });
      later(6 * 60_000);
    }
  });

  it('searches everywhere when it may not search one country', async () => {
    const { core } = await setup({
      finnhub: (path, q) => (path === '/search' && q.has('exchange') ? json({}, 403) : undefined),
    });
    expect((await core.lookup('stocks', 'vanguard')).map((r) => r.value)).toEqual([
      { stocks: 'VOO' },
    ]);
  });
});

describe('the search boxes', () => {
  it('offer what was typed when the search has nothing', async () => {
    const { core } = await setup({ finnhub: () => json({ count: 0, result: [] }) });
    expect(await core.lookup('stocks', 'voo, aapl')).toEqual([
      { label: 'AAPL', detail: 'As typed', value: { stocks: 'VOO, AAPL' } },
    ]);
    expect(await core.lookup('stocks', 'no such company')).toEqual([]);
  });

  it('search for the last name and keep the rest', async () => {
    const { core, calls } = await setup();
    const [voo] = await core.lookup('stocks', 'aapl, vanguard');
    expect(voo).toEqual({
      label: 'Vanguard S&P 500 ETF',
      detail: 'VOO · ETP',
      value: { stocks: 'AAPL, VOO' },
    });
    expect(calls.at(-1)!.url.searchParams.get('q')).toBe('vanguard');
    expect(await core.lookup('coins', 'BTC, solana')).toEqual([
      { label: 'Solana', detail: 'SOL', value: { coins: 'BTC, SOL' } },
    ]);
    expect(await core.lookup('coins', 'BTC, ')).toEqual([
      { label: 'BTC', detail: 'As typed', value: { coins: 'BTC' } },
    ]);
  });
});

describe('Robinhood', () => {
  const HELD = {
    next: null,
    previous: null,
    results: [
      {
        account_number: 'x',
        asset_code: 'ETH',
        total_quantity: '2',
        quantity_available_for_trading: '2',
      },
      {
        account_number: 'x',
        asset_code: 'BTC',
        total_quantity: 0.1,
        quantity_available_for_trading: 0,
      },
      {
        account_number: 'x',
        asset_code: 'ODD',
        total_quantity: 5,
        quantity_available_for_trading: 5,
      },
      {
        account_number: 'x',
        asset_code: 'DOGE',
        total_quantity: '0.0',
        quantity_available_for_trading: 0,
      },
    ],
  };
  const mine = (core: Awaited<ReturnType<typeof setup>>['core'], o: object = {}) =>
    core.widget('holdings', o as never, undefined, { view: 'mine' }) as Promise<Holdings>;
  async function connected(robinhood: Setup['robinhood'] = () => json(HELD)) {
    const s = await setup({ robinhood });
    const made = (await s.core.action('make-key')) as { data: { publicKey: string } };
    const result = await s.core.action('connect', null, { apiKey: ' rh-api-1234 ' });
    return { ...s, publicKey: made.data.publicKey, result };
  }

  it('signs as in Robinhood’s documentation', () => {
    // The example keys of docs.robinhood.com/crypto/trading.
    const seed = 'xQnTJVeQLmw1/Mg2YimEViSpw/SdJcgNXZ5kQkAXNPU=';
    expect(publicOf(seed)).toBe('jPItx4TLjcnSUnmnXQQyAKL4eJj3+oWNNMmmm2vATqk=');
    const s = signature(seed, 'hello');
    expect(
      verify(null, Buffer.from('hello'), createPublicKey(keyOf(seed)), Buffer.from(s, 'base64')),
    ).toBe(true);
  });

  it('connects with a key pair of its own and only reads holdings', async () => {
    const { core, calls, publicKey, result } = await connected();
    expect(result).toMatchObject({ ok: true, message: expect.stringContaining('3 coins') });
    const r = calls.at(-1)!;
    expect(r.method).toBe('GET');
    expect(r.url.href).toBe('https://trading.robinhood.com/api/v1/crypto/trading/holdings/');
    expect(r.headers['x-api-key']).toBe('rh-api-1234');
    const der = Buffer.concat([
      Buffer.from('302a300506032b6570032100', 'hex'),
      Buffer.from(publicKey, 'base64'),
    ]);
    const message = `rh-api-1234${r.headers['x-timestamp']}/api/v1/crypto/trading/holdings/GET`;
    expect(
      verify(
        null,
        Buffer.from(message),
        createPublicKey({ key: der, format: 'der', type: 'spki' }),
        Buffer.from(r.headers['x-signature']!, 'base64'),
      ),
    ).toBe(true);
    expect(await core.page('robinhood')).toEqual({ connected: true, publicKey: null });
  });

  it('adds up what the coins are worth', async () => {
    const { core } = await connected();
    const h = await mine(core);
    expect(h.total).toBe(18_000);
    expect(h.change).toBe(0);
    expect(h.parts.map((p) => [p.symbol, p.value])).toEqual([
      ['BTC', 10_000],
      ['ETH', 8_000],
      ['ODD', null],
    ]);
    expect(h.priceless).toBe(1);
  });

  it('keeps amounts out of the data when they are off', async () => {
    const { core } = await connected();
    const h = await mine(core, { amounts: false });
    expect(h).toMatchObject({ total: null, change: null, percent: 0 });
    expect(h.parts.every((p) => p.units === null && p.value === null)).toBe(true);
    expect(h.parts[0]!.share).toBeCloseTo(55.56, 1);
  });

  it('shows nobody else the account', async () => {
    const { core } = await connected();
    // What the board shares with everyone, public visitors included.
    expect(await core.widget('holdings', { who: 'everyone' })).toEqual({
      view: 'closed',
      reason: 'signed-out',
    });
    core.as({ role: 'viewer' });
    expect(await mine(core)).toEqual({ view: 'closed', reason: 'not-admin' });
    expect(await mine(core, { who: 'everyone' })).toMatchObject({ view: 'holdings' });
    core.as({ type: 'apiKey' });
    expect(await mine(core)).toEqual({ view: 'closed', reason: 'signed-out' });
  });

  it('says when nothing is connected', async () => {
    const { core } = await setup();
    expect(await mine(core)).toEqual({ view: 'closed', reason: 'not-connected' });
    expect(await core.action('connect', null, { apiKey: 'rh-api-1234' })).toMatchObject({
      ok: false,
    });
  });

  it('keeps the old key until a new one works', async () => {
    let status = 200;
    const { core } = await connected(() => (status === 200 ? json(HELD) : json({}, status)));
    await core.action('make-key');
    status = 401;
    expect(await core.action('connect', null, { apiKey: 'rh-api-wrong' })).toMatchObject({
      ok: false,
      message: expect.stringContaining("doesn't accept"),
    });
    status = 200;
    later(2 * 60_000);
    expect((await mine(core)).parts).toHaveLength(3);
  });

  it('follows pages, but only at Robinhood', async () => {
    const next = 'https://trading.robinhood.com/api/v1/crypto/trading/holdings?cursor=abc';
    const { core, calls } = await connected((url) =>
      json(
        url.searchParams.has('cursor')
          ? { next: 'https://evil.example/x', results: [{ asset_code: 'BTC', total_quantity: 1 }] }
          : { next, results: [{ asset_code: 'ETH', total_quantity: 1 }] },
      ),
    );
    expect((await mine(core)).parts).toHaveLength(2);
    expect(calls.some((c) => c.url.host === 'evil.example')).toBe(false);
    expect(calls.some((c) => c.url.search === '?cursor=abc')).toBe(true);
  });

  it('forgets the account when disconnected', async () => {
    const { core } = await connected();
    await core.action('disconnect');
    expect(await mine(core)).toEqual({ view: 'closed', reason: 'not-connected' });
    expect(Object.keys(Object.fromEntries(core.secrets))).toEqual([]);
    expect(await core.page('robinhood')).toEqual({ connected: false, publicKey: null });
  });
});

it('has sample data that adds up', async () => {
  const core = createFakeCore(mod, { manifest, mock: true });
  await core.start();
  expect(((await core.widget('watchlist')) as Watchlist).rows).toHaveLength(8);
  expect((await core.widget('holdings')) as Holdings).toMatchObject({ view: 'holdings' });
});

it('writes shouted names normally', () => {
  expect(tidy('ISHARES CORE S&P 500 ETF')).toBe('Ishares Core S&P 500 ETF');
  expect(tidy('Apple Inc')).toBe('Apple Inc');
});
