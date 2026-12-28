import type { LookupResult, Sdk } from '@colony/sdk';
import { getJson, list, MarketsError, num, obj, str } from './web.ts';

/**
 * Stock prices from Finnhub: https://finnhub.io/docs/api. The free plan allows 60 requests a
 * minute and asks for one stock at a time, so quotes are shared by all widgets and kept for a
 * minute (longer with many of them, or while the market is closed). Its price history isn't free.
 */

const HOST = 'https://finnhub.io/api/v1';
const PER_MINUTE = 50;
const MINUTE = 60_000;
const NAME_TTL_SEC = 30 * 86_400;
/** Boards wait 15 s for a widget: show what there is by then. */
const WAIT_MS = 8_000;
/** For what is nice to have next to the prices: names, and whether the market is open. */
const EXTRA_MS = 3_000;

export interface Quote {
  symbol: string;
  price: number;
  change: number;
  /** In percent: 1.5 is 1.5%. */
  percent: number;
  low: number | null;
  high: number | null;
}
export interface Company {
  name: string;
  logo: string | null;
}
export interface Market {
  open: boolean;
  session: 'pre-market' | 'regular' | 'post-market' | null;
  holiday: string | null;
}

/** `quote: null`: Finnhub doesn't know the symbol, or doesn't offer it for free. */
const quotes = new Map<string, { at: number; quote: Quote | null }>();
const companies = new Map<string, Company>();
const wanted = new Map<string, number>();
const running = new Map<string, Promise<void>>();
let calls: number[] = [];
let market: { at: number; value: Market | null } | null = null;
let trouble: { until: number; error: MarketsError } | null = null;
/** Answers to requests made before a new key are dropped. */
let era = 0;

export function forgetStocks() {
  era++;
  for (const m of [quotes, companies, wanted, running, naming]) m.clear();
  calls = [];
  market = null;
  trouble = null;
}

function mayCall(): boolean {
  const now = Date.now();
  calls = calls.filter((t) => now - t < MINUTE);
  if (calls.length >= PER_MINUTE) return false;
  calls.push(now);
  return true;
}

async function call(sdk: Sdk, key: string, path: string, params: Record<string, string>) {
  if (trouble && trouble.until > Date.now()) throw trouble.error;
  const mine = era;
  const stop = (error: MarketsError, ms: number) => {
    if (mine === era) trouble = { until: Date.now() + ms, error };
    return error;
  };
  const r = await getJson(sdk, 'Finnhub', `${HOST}${path}?${new URLSearchParams(params)}`, {
    'X-Finnhub-Token': key,
  });
  if (r.ok) return r.body;
  if (r.status === 401) {
    const error = new MarketsError(
      "Finnhub doesn't accept the API key. Copy it again from finnhub.io into Admin › Modules › Stocks and crypto.",
      'key',
    );
    // Only prices say whether the key is any good: a search it may not do mustn't stop them.
    throw path === '/quote' ? stop(error, 5 * MINUTE) : error;
  }
  if (r.status === 429)
    throw stop(
      new MarketsError("Finnhub's free limit is used up for now. Colony tries again.", 'limit'),
      MINUTE,
    );
  // A stock the free plan doesn't cover, such as one from another country.
  if (r.status === 403) return null;
  throw new MarketsError(`Finnhub has a problem (HTTP ${r.status}).`);
}

async function readQuote(sdk: Sdk, key: string, symbol: string) {
  const mine = era;
  const b = obj(await call(sdk, key, '/quote', { symbol }));
  if (mine !== era) return;
  const price = num(b.c);
  const before = num(b.pc);
  const change = num(b.d) ?? (price && before ? price - before : 0);
  quotes.set(symbol, {
    at: Date.now(),
    // An unknown symbol gets zeros.
    quote: price
      ? {
          symbol,
          price,
          change,
          percent: num(b.dp) ?? (before ? (change / before) * 100 : 0),
          low: num(b.l) || null,
          high: num(b.h) || null,
        }
      : null,
  });
}

const naming = new Map<string, Promise<void>>();
/** Two widgets may want the same name at once. */
function nameOf(sdk: Sdk, key: string, symbol: string): Promise<void> {
  const busy = naming.get(symbol);
  if (busy) return busy;
  const job: Promise<void> = readCompany(sdk, key, symbol).finally(() => {
    if (naming.get(symbol) === job) naming.delete(symbol);
  });
  naming.set(symbol, job);
  return job;
}

async function readCompany(sdk: Sdk, key: string, symbol: string) {
  const mine = era;
  const kept = await sdk.kv.get<Company>(`company:${symbol}`);
  if (kept) {
    companies.set(symbol, kept);
    return;
  }
  if (!mayCall()) return;
  const b = obj(await call(sdk, key, '/stock/profile2', { symbol }));
  let company: Company = {
    name: str(b.name),
    logo: str(b.logo).startsWith('https://') ? str(b.logo) : null,
  };
  // Funds have no profile, only a name in the search.
  if (!company.name && mayCall()) {
    const hit = list(obj(await call(sdk, key, '/search', { q: symbol, exchange: 'US' })).result);
    const name = str(hit.find((h) => str(h.symbol) === symbol)?.description);
    company = { ...company, name: tidy(name) };
  }
  if (mine !== era) return;
  companies.set(symbol, company);
  if (company.name) await sdk.kv.set(`company:${symbol}`, { ...company }, { ttlSec: NAME_TTL_SEC });
}

/** "VANGUARD S&P 500 ETF" → "Vanguard S&P 500 ETF". */
const KEEP = /^(ETF|ETN|ADR|REIT|US|USA|USD|S&P|SPDR|QQQ|AI|II|III|IV|PLC|NV|SA|AG|LP|LLC)$/;
export const tidy = (name: string) =>
  name === name.toUpperCase()
    ? name.replace(/[^\s]+/g, (w) => (KEEP.test(w) ? w : w.slice(0, 1) + w.slice(1).toLowerCase()))
    : name;

/** Is the US stock market open? Null when Finnhub doesn't say. */
async function readMarket(sdk: Sdk, key: string): Promise<Market | null> {
  if (market && Date.now() - market.at < 2 * MINUTE) return market.value;
  const mine = era;
  let value: Market | null = market?.value ?? null;
  try {
    if (mayCall()) {
      const b = obj(await call(sdk, key, '/stock/market-status', { exchange: 'US' }));
      const session = str(b.session);
      if (typeof b.isOpen === 'boolean')
        value = {
          open: b.isOpen,
          session:
            (['pre-market', 'regular', 'post-market'] as const).find((s) => s === session) ?? null,
          holiday: str(b.holiday) || null,
        };
    }
  } catch {
    // Prices matter more; what is wrong shows there.
  }
  if (mine === era) market = { at: Date.now(), value };
  return value;
}

export interface Stocks {
  quotes: Map<string, Quote>;
  companies: Map<string, Company>;
  market: Market | null;
  /** Finnhub has no price for these. */
  unknown: string[];
  /** Not there yet: Finnhub's limit. The next refreshes bring them. */
  waiting: string[];
  problem: string | null;
}

export async function readStocks(sdk: Sdk, key: string, symbols: string[]): Promise<Stocks> {
  let problem: string | null = null;
  await within(readMarket(sdk, key), EXTRA_MS);
  const state = market?.value ?? null;
  const now = Date.now();
  for (const s of symbols) wanted.set(s, now);
  for (const [s, at] of wanted) if (now - at > 10 * MINUTE) wanted.delete(s);
  // Room for names too: 40 stocks can be read every minute, 80 every two.
  const ttl = Math.max(state && !state.open ? 10 * MINUTE : MINUTE, (wanted.size / 40) * MINUTE);

  const jobs = symbols
    // A little early, so that a refresh every minute isn't a hair too soon each time.
    .filter((s) => now - (quotes.get(s)?.at ?? 0) > ttl - 5_000)
    // The oldest first, for when the limit doesn't allow all of them.
    .sort((a, b) => (quotes.get(a)?.at ?? 0) - (quotes.get(b)?.at ?? 0))
    .map((s) => {
      const busy = running.get(s);
      if (busy) return busy;
      if (!mayCall()) return Promise.resolve();
      const job: Promise<void> = readQuote(sdk, key, s).finally(() => {
        if (running.get(s) === job) running.delete(s);
      });
      running.set(s, job);
      return job;
    });
  const note = (err: unknown) => {
    problem = err instanceof Error ? err.message : String(err);
  };
  await within(Promise.all(jobs.map((j) => j.catch(note))));
  const nameless = symbols.filter((s) => quotes.get(s)?.quote && !companies.has(s));
  if (!problem)
    await within(
      // A name is nice to have.
      Promise.all(nameless.map((s) => nameOf(sdk, key, s).catch(() => {}))),
      EXTRA_MS,
    );

  const found = new Map<string, Quote>();
  for (const s of symbols) {
    const q = quotes.get(s)?.quote;
    if (q) found.set(s, q);
  }
  return {
    quotes: found,
    companies,
    market: state,
    unknown: symbols.filter((s) => quotes.has(s) && !found.has(s)),
    waiting: symbols.filter((s) => !quotes.has(s)),
    problem,
  };
}

async function within(work: Promise<unknown>, ms = WAIT_MS) {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work, new Promise((r) => (timer = setTimeout(r, ms)))]);
  clearTimeout(timer);
}

export async function findStocks(sdk: Sdk, key: string, q: string) {
  if (!mayCall())
    throw new MarketsError('Too many searches at once. Try again in a minute.', 'limit');
  const search = async (params: Record<string, string>) =>
    list(obj(await call(sdk, key, '/search', params)).result);
  let found = await search({ q, exchange: 'US' });
  // Not every key may narrow a search to one country: then leave the others out here.
  if (!found.length && mayCall())
    found = (await search({ q })).filter((r) => US_STOCK.test(str(r.symbol)));
  return found
    .map((r) => ({ symbol: str(r.symbol), name: tidy(str(r.description)), type: str(r.type) }))
    .filter((r) => STOCK.test(r.symbol))
    .slice(0, 12)
    .map((r): Omit<LookupResult, 'value'> & { symbol: string } => ({
      symbol: r.symbol,
      label: r.name || r.symbol,
      detail: [r.symbol, r.type].filter(Boolean).join(' · '),
    }));
}

/** Symbols from elsewhere end in their exchange, such as VOO.MX; "BRK.B" is a US one. */
const US_STOCK = /^[A-Z]{1,5}(\.[AB])?$/;
export const STOCK = /^[A-Z][A-Z0-9]{0,9}([.-][A-Z0-9]{1,4})?$/;
