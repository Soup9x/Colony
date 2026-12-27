import type { LookupResult, Sdk } from '@colony/sdk';
import { getJson, list, MarketsError, num, obj, str } from './web.ts';

/**
 * Crypto prices from CoinGecko, by symbol (the largest coin that uses it):
 * https://docs.coingecko.com/demo/reference/coins-markets. Works without a key, at about 5
 * requests a minute; a free demo key allows 10,000 a month. One request brings every coin on
 * any board, every 5 minutes, which fits both.
 */

const HOST = 'https://api.coingecko.com/api/v3';
const TTL = 5 * 60_000;
/** CoinGecko's limit for a request by symbol. */
const AT_ONCE = 50;

export interface Coin {
  id: string;
  symbol: string;
  name: string;
  logo: string | null;
  price: number;
  /** Over the last 24 hours. */
  change: number;
  percent: number;
  low: number | null;
  high: number | null;
}

const coins = new Map<string, { at: number; coin: Coin | null }>();
const wanted = new Map<string, number>();
let running: Promise<void> | null = null;
let trouble: { until: number; error: MarketsError } | null = null;
let era = 0;

export function forgetCoins() {
  era++;
  coins.clear();
  wanted.clear();
  running = null;
  trouble = null;
}

async function call(sdk: Sdk, key: string, path: string, params: Record<string, string>) {
  if (trouble && trouble.until > Date.now()) throw trouble.error;
  const mine = era;
  const r = await getJson(
    sdk,
    'CoinGecko',
    `${HOST}${path}?${new URLSearchParams(params)}`,
    key ? { 'x-cg-demo-api-key': key } : {},
  );
  if (r.ok) return r.body;
  const error =
    r.status === 429
      ? new MarketsError(
          key
            ? "CoinGecko's free limit is used up for now. Colony tries again."
            : "CoinGecko's limit is used up for now. Colony tries again; a free demo key in the module's settings helps.",
          'limit',
        )
      : r.status === 401 || r.status === 403
        ? new MarketsError(
            key
              ? "CoinGecko doesn't accept the demo key in the Stocks and crypto module's settings. It also works without one."
              : 'CoinGecko refused the request.',
            'key',
          )
        : new MarketsError(`CoinGecko has a problem (HTTP ${r.status}).`);
  if (mine === era) trouble = { until: Date.now() + 2 * 60_000, error };
  throw error;
}

async function refresh(sdk: Sdk, key: string) {
  const mine = era;
  const symbols = [...wanted.keys()];
  for (let i = 0; i < symbols.length; i += AT_ONCE) {
    const part = symbols.slice(i, i + AT_ONCE);
    const body = await call(sdk, key, '/coins/markets', {
      vs_currency: 'usd',
      symbols: part.join(',').toLowerCase(),
      include_tokens: 'top',
      per_page: '250',
    });
    if (mine !== era) return;
    const best = new Map<string, { cap: number; coin: Coin }>();
    for (const c of list(body)) {
      const symbol = str(c.symbol).toUpperCase();
      const price = num(c.current_price);
      const cap = num(c.market_cap) ?? 0;
      if (price === null || (best.get(symbol)?.cap ?? -1) >= cap) continue;
      best.set(symbol, {
        cap,
        coin: {
          id: str(c.id),
          symbol,
          name: str(c.name),
          logo: str(c.image).startsWith('https://') ? str(c.image) : null,
          price,
          change: num(c.price_change_24h) ?? 0,
          percent: num(c.price_change_percentage_24h) ?? 0,
          low: num(c.low_24h),
          high: num(c.high_24h),
        },
      });
    }
    const at = Date.now();
    for (const s of part) coins.set(s, { at, coin: best.get(s)?.coin ?? null });
  }
}

export interface Coins {
  coins: Map<string, Coin>;
  unknown: string[];
  problem: string | null;
}

export async function readCoins(sdk: Sdk, key: string, symbols: string[]): Promise<Coins> {
  const now = Date.now();
  for (const s of symbols) wanted.set(s, now);
  for (const [s, at] of wanted) if (now - at > 3 * TTL) wanted.delete(s);
  let problem: string | null = null;
  try {
    // Another widget's request may be under way without these coins: then ask once more.
    for (let i = 0; i < 2; i++) {
      if (!symbols.some((s) => Date.now() - (coins.get(s)?.at ?? 0) > TTL - 5_000)) break;
      if (!running) {
        const job: Promise<void> = refresh(sdk, key).finally(() => {
          if (running === job) running = null;
        });
        running = job;
      }
      await running;
    }
  } catch (err) {
    problem = err instanceof Error ? err.message : String(err);
  }
  const found = new Map<string, Coin>();
  for (const s of symbols) {
    const c = coins.get(s)?.coin;
    if (c) found.set(s, c);
  }
  return {
    coins: found,
    unknown: symbols.filter((s) => coins.has(s) && !found.has(s)),
    problem,
  };
}

export async function findCoins(sdk: Sdk, key: string, query: string) {
  const b = obj(await call(sdk, key, '/search', { query }));
  const seen = new Set<string>();
  return (
    list(b.coins)
      .map((c) => ({ symbol: str(c.symbol).toUpperCase(), name: str(c.name) }))
      // A symbol stands for the largest coin that has it, which CoinGecko lists first.
      .filter((c) => COIN.test(c.symbol) && !seen.has(c.symbol) && seen.add(c.symbol))
      .slice(0, 12)
      .map((c): Omit<LookupResult, 'value'> & { symbol: string } => ({
        symbol: c.symbol,
        label: c.name || c.symbol,
        detail: c.symbol,
      }))
  );
}

export const COIN = /^[A-Z0-9][A-Z0-9.$-]{0,14}$/;
