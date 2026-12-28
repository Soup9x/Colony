import { defineModule, type LookupResult, type Sdk, type WidgetContext } from '@colony/sdk';
import { COIN, findCoins, forgetCoins, readCoins, type Coins } from './coins.ts';
import {
  connect,
  disconnect,
  forgetRobinhood,
  makeKey,
  readHoldings,
  setup,
  type Held,
} from './robinhood.ts';
import { findStocks, forgetStocks, readStocks, STOCK, type Market, type Stocks } from './stocks.ts';
import { MarketsError, resetPace, str } from './web.ts';

/**
 * Stocks and crypto: a watchlist, and the crypto in the owner's Robinhood account. Services are
 * only asked while a board shows a widget.
 */

const MOST = 25;

export interface Row {
  kind: 'stock' | 'crypto';
  symbol: string;
  name: string;
  logo: string | null;
  url: string;
  price: number;
  change: number;
  percent: number;
  low: number | null;
  high: number | null;
}
export interface Watchlist {
  rows: Row[];
  market: Market | null;
  /** The service has no price for these. */
  unknown: string[];
  waiting: string[];
  /** Without a price because of one of the problems. */
  stuck: string[];
  problems: string[];
  /** Nothing was chosen yet. */
  empty: boolean;
}

export interface Part {
  symbol: string;
  name: string;
  logo: string | null;
  url: string | null;
  units: number | null;
  value: number | null;
  /** Of everything with a price, in percent. */
  share: number | null;
  percent: number | null;
}
export interface Holdings {
  view: 'holdings';
  total: number | null;
  /** Over the last 24 hours, with what is held now. */
  change: number | null;
  percent: number | null;
  parts: Part[];
  /** Coins CoinGecko has no price for: not in the total. */
  priceless: number;
  problem: string | null;
}
/** What everyone who opens the board gets, and people who may not see the account; or nothing is connected. */
export interface Closed {
  view: 'closed';
  reason: 'signed-out' | 'not-admin' | 'not-connected';
}

function symbolsOf(text: unknown, ok: RegExp): { good: string[]; bad: string[] } {
  const all = [
    ...new Set(
      str(text)
        .split(/[,;\s]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean),
    ),
  ];
  return {
    good: all.filter((s) => ok.test(s)).slice(0, MOST),
    bad: all.filter((s) => !ok.test(s)),
  };
}

async function keys(sdk: Sdk) {
  const s = await sdk.settings.get<{ finnhubKey?: string; coingeckoKey?: string }>();
  return { stocks: s.finnhubKey?.trim() ?? '', coins: s.coingeckoKey?.trim() ?? '' };
}

const NO_KEY =
  'Stock prices need a free Finnhub key: add it under Admin › Modules › Stocks and crypto.';
const stockUrl = (s: string) =>
  `https://finance.yahoo.com/quote/${encodeURIComponent(s.replace('.', '-'))}`;
const coinUrl = (id: string) => `https://www.coingecko.com/en/coins/${encodeURIComponent(id)}`;

const NO_STOCKS: Stocks = {
  quotes: new Map(),
  companies: new Map(),
  market: null,
  unknown: [],
  waiting: [],
  problem: null,
};
const NO_COINS: Coins = { coins: new Map(), unknown: [], problem: null };

async function prices(sdk: Sdk, stocks: string[], coins: string[]) {
  const key = await keys(sdk);
  return Promise.all([
    !stocks.length
      ? NO_STOCKS
      : key.stocks
        ? readStocks(sdk, key.stocks, stocks)
        : { ...NO_STOCKS, problem: NO_KEY },
    coins.length ? readCoins(sdk, key.coins, coins) : NO_COINS,
  ]);
}

function stockRow(symbol: string, from: Stocks): Row | null {
  const q = from.quotes.get(symbol);
  if (!q) return null;
  const c = from.companies.get(symbol);
  return { ...q, kind: 'stock', name: c?.name ?? '', logo: c?.logo ?? null, url: stockUrl(symbol) };
}
function coinRow(symbol: string, from: Coins): Row | null {
  const c = from.coins.get(symbol);
  if (!c) return null;
  const { id, ...rest } = c;
  return { ...rest, kind: 'crypto', url: coinUrl(id) };
}
const without = (all: string[], priced: Map<string, unknown>, unknown: string[]) =>
  all.filter((s) => !priced.has(s) && !unknown.includes(s));
const known = <T>(v: T | null): v is T => v !== null;

function watchlistOf(
  wantStocks: string[],
  wantCoins: string[],
  stocks: Stocks,
  coins: Coins,
  bad: string[],
  sort: unknown,
): Watchlist {
  const rows = [
    ...wantStocks.map((s) => stockRow(s, stocks)),
    ...wantCoins.map((s) => coinRow(s, coins)),
  ].filter(known);
  if (sort === 'move') rows.sort((a, b) => Math.abs(b.percent) - Math.abs(a.percent));
  return {
    rows,
    market: wantStocks.length ? stocks.market : null,
    unknown: [...stocks.unknown, ...coins.unknown, ...bad],
    waiting: stocks.problem ? [] : stocks.waiting,
    stuck: [
      ...(stocks.problem ? without(wantStocks, stocks.quotes, stocks.unknown) : []),
      ...(coins.problem ? without(wantCoins, coins.coins, coins.unknown) : []),
    ],
    problems: [stocks.problem, coins.problem].filter(known),
    empty: !wantStocks.length && !wantCoins.length && !bad.length,
  };
}

async function watchlist(sdk: Sdk, options: Record<string, unknown>): Promise<Watchlist> {
  const s = symbolsOf(options.stocks, STOCK);
  // The default of the form, for a widget added without opening it.
  const c = symbolsOf(options.coins ?? (options.stocks === undefined ? 'BTC, ETH' : ''), COIN);
  const [stocks, coins] = await prices(sdk, s.good, c.good);
  const w = watchlistOf(s.good, c.good, stocks, coins, [...s.bad, ...c.bad], options.sort);
  // Nothing to show at all: the shell then keeps the last prices, and says what is wrong.
  if (!w.rows.length && w.problems.length) throw new MarketsError(w.problems[0]!);
  return w;
}

function holdingsOf(held: Held[], from: Coins, amounts: boolean): Holdings {
  const rows = held.map(({ symbol, units }) => {
    const coin = from.coins.get(symbol);
    return { symbol, units, coin, value: coin ? coin.price * units : null };
  });
  const total = rows.reduce((sum, r) => sum + (r.value ?? 0), 0);
  const change = rows.reduce((sum, r) => sum + (r.coin ? r.coin.change * r.units : 0), 0);
  const priced = rows.some((r) => r.coin);
  return {
    view: 'holdings',
    // Left out of the data too, not only of the drawing.
    total: amounts && (priced || !rows.length) ? total : null,
    change: amounts && priced ? change : null,
    percent: priced && total - change > 0 ? (change / (total - change)) * 100 : null,
    parts: rows
      .sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || a.symbol.localeCompare(b.symbol))
      .map(({ symbol, units, coin, value }) => ({
        symbol,
        name: coin?.name ?? '',
        logo: coin?.logo ?? null,
        url: coin ? coinUrl(coin.id) : null,
        units: amounts ? units : null,
        value: amounts ? value : null,
        share: value !== null && total > 0 ? (value / total) * 100 : null,
        percent: coin?.percent ?? null,
      })),
    priceless: rows.filter((r) => !r.coin).length,
    problem: from.problem,
  };
}

async function holdings(
  options: Record<string, unknown>,
  { sdk, actor, params }: WidgetContext,
): Promise<Holdings | Closed> {
  // Everyone who opens the board shares the regular data, visitors of a public one included.
  if (params.view !== 'mine' || actor?.type !== 'user' || !actor.id)
    return { view: 'closed', reason: 'signed-out' };
  if (options.who !== 'everyone' && actor.role !== 'admin')
    return { view: 'closed', reason: 'not-admin' };
  const held = await readHoldings(sdk);
  if (!held) return { view: 'closed', reason: 'not-connected' };
  const symbols = held.map((h) => h.symbol).filter((s) => COIN.test(s));
  const [, coins] = await prices(sdk, [], symbols);
  return holdingsOf(held, coins, options.amounts !== false);
}

/**
 * The field holds a whole list: search for what was typed last, and add the pick to the rest.
 * Symbols work without a pick, so what was typed is offered when the search has nothing.
 */
async function pick(
  field: 'stocks' | 'coins',
  ok: RegExp,
  text: string,
  find: (q: string) => Promise<(Omit<LookupResult, 'value'> & { symbol: string })[]>,
): Promise<LookupResult[]> {
  const parts = text.split(/[,;]/);
  const q = parts.pop()!.trim();
  const rest = parts.map((s) => s.trim().toUpperCase()).filter(Boolean);
  const all = (...more: string[]) => [...new Set([...rest, ...more])].join(', ');
  if (!q)
    return rest.length ? [{ label: all(), detail: 'As typed', value: { [field]: all() } }] : [];
  const found = await find(q);
  const typed = q.toUpperCase();
  if (!found.length && ok.test(typed))
    return [{ label: typed, detail: 'As typed', value: { [field]: all(typed) } }];
  return found.map(({ symbol, ...r }) => ({ ...r, value: { [field]: all(symbol) } }));
}

const forget = () => {
  forgetStocks();
  forgetCoins();
  forgetRobinhood();
};

export default defineModule({
  onEnable(sdk) {
    resetPace();
    forget();
    sdk.settings.onChange(forget);
  },
  onDisable: forget,

  pages: {
    robinhood: ({ sdk }) => setup(sdk),
  },

  actions: {
    'make-key': async (_target, _params, { sdk }) => ({
      ok: true,
      data: { publicKey: await makeKey(sdk) },
    }),
    async connect(_target, params, { sdk }) {
      try {
        const n = await connect(sdk, str(params.apiKey));
        return {
          ok: true,
          message: `Connected. Robinhood shows ${n === 1 ? '1 coin' : `${n} coins`} in the account.`,
        };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },
    async disconnect(_target, _params, { sdk }) {
      await disconnect(sdk);
      return {
        ok: true,
        message: "Disconnected. Delete the key in Robinhood's crypto settings too.",
      };
    },
  },

  lookups: {
    async stocks(query, { sdk }) {
      const key = (await keys(sdk)).stocks;
      if (!key) throw new MarketsError(NO_KEY);
      return pick('stocks', STOCK, query, (q) => findStocks(sdk, key, q));
    },
    async coins(query, { sdk }) {
      const key = (await keys(sdk)).coins;
      return pick('coins', COIN, query, (q) => findCoins(sdk, key, q));
    },
  },

  widgets: {
    watchlist: (options, { sdk }) => watchlist(sdk, options),
    holdings: (options, ctx) => holdings(options, ctx),
  },

  mock: {
    widgets: {
      watchlist: (options) => sampleWatchlist(options?.sort),
      // Drawn as it is, without asking as the person: it's nobody's account.
      holdings: (options) => holdingsOf(SAMPLE_HELD, SAMPLE_COINS, options?.amounts !== false),
    },
  },
});

// ---- made-up numbers for mock mode (module development and screenshots) -------------------------

const quote = (symbol: string, price: number, percent: number, low: number, high: number) => ({
  symbol,
  price,
  percent,
  change: price - price / (1 + percent / 100),
  low,
  high,
});
const SAMPLE_STOCKS: Stocks = {
  ...NO_STOCKS,
  market: { open: true, session: 'regular', holiday: null },
  quotes: new Map(
    [
      quote('NRTH', 212.48, 1.84, 208.1, 213.05),
      quote('OAKM', 68.02, -2.41, 67.55, 70.2),
      quote('TIDE', 431.9, 0.36, 428.7, 434.4),
      quote('FUND', 588.15, 0.52, 584.9, 588.9),
      quote('RVLT', 17.33, 6.12, 16.2, 17.6),
    ].map((q) => [q.symbol, q]),
  ),
  companies: new Map(
    Object.entries({
      NRTH: 'Northwind Robotics',
      OAKM: 'Oak & Main Stores',
      TIDE: 'Tidewater Software',
      FUND: 'Sample 500 Index ETF',
      RVLT: 'Rivulet Motors',
    }).map(([s, name]) => [s, { name, logo: null }]),
  ),
};
const SAMPLE_COINS: Coins = {
  ...NO_COINS,
  coins: new Map(
    [
      {
        id: 'sample-one',
        name: 'Samplecoin',
        ...quote('SMPL', 84210, -1.27, 83900, 86150),
        logo: null,
      },
      {
        id: 'sample-two',
        name: 'Exampleum',
        ...quote('EXM', 2914.6, 2.05, 2840, 2931),
        logo: null,
      },
      {
        id: 'sample-three',
        name: 'Demochain',
        ...quote('DEMO', 0.1834, -4.4, 0.1811, 0.1932),
        logo: null,
      },
    ].map((c) => [c.symbol, c]),
  ),
};
const SAMPLE_HELD: Held[] = [
  { symbol: 'SMPL', units: 0.021 },
  { symbol: 'EXM', units: 0.4 },
  { symbol: 'DEMO', units: 1500 },
];
const sampleWatchlist = (sort: unknown) =>
  watchlistOf(
    [...SAMPLE_STOCKS.quotes.keys()],
    [...SAMPLE_COINS.coins.keys()],
    SAMPLE_STOCKS,
    SAMPLE_COINS,
    [],
    sort,
  );
