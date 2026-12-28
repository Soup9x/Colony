# Stocks and crypto

A watchlist with the day's moves, and the crypto in your Robinhood account. Colony only looks: this
module has no way to buy, sell or move anything.

## Widgets

- **Watchlist**: a card per stock, fund or coin with its price, the day's move, and a bar that shows
  where the price stands between the day's low and high. A card opens the stock on Yahoo Finance or
  the coin on CoinGecko.
- **Robinhood crypto**: what the coins in your account are worth together and one by one, and how
  they moved in the last 24 hours.

## Setting it up

1. Crypto prices work right away. For stocks, make a free account at
   [finnhub.io](https://finnhub.io/) (no credit card), copy the API key from its dashboard, and paste
   it into this module's settings.
2. Add **Watchlist** to a board and type symbols, such as `AAPL, VOO` and `BTC, ETH`. To find one by
   name, type the name and pick it from the list.
3. For your Robinhood crypto, open **Admin → Robinhood** and follow the three steps. At Robinhood,
   tick only the permission to read your holdings.

## Good to know

- **Stocks you own aren't shown.** Robinhood has no view-only connection for them. Its connection for
  AI agents reads every account but can also place trades, so Colony doesn't use it.
- **Who sees your holdings:** admins, unless you let everyone who is signed in see them in the
  widget's settings. Visitors of a public board never do. You can also show percentages only.
- The private key is made by Colony, stored encrypted, and never shown. If a Robinhood key ever leaks,
  delete it in Robinhood's crypto settings.
- Colony can't see which permissions a key has. If you tick more than reading holdings, Colony still
  only reads, but the key itself could do more.
- The value of your holdings uses CoinGecko's prices, so it can differ a little from Robinhood's app.
- Stock prices refresh every minute while the market is open, and every ten minutes when it's closed.
  With more than 40 stocks on all boards together it takes longer, as Finnhub's free plan allows 60
  requests a minute. Crypto refreshes every five minutes. Nothing is asked while no board shows it.
- Finnhub's free plan covers US stocks and funds; some symbols have no price there.
- A symbol stands for the largest coin that uses it.
- Prices can be late or wrong. Don't trade on them.

Crypto prices by [CoinGecko](https://www.coingecko.com/). This module isn't made or endorsed by
Robinhood, Finnhub, CoinGecko or Yahoo.
