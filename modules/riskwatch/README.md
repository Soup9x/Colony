# Riskwatch

Live games, RedZone and server health from a [Riskwatch](https://github.com/Soup9x/Riskwatch)
server (a self-hosted, sports-first IPTV manager), with Watch links that open Riskwatch's own
player.

## Set up

1. In Riskwatch, create an API key: your name → **Profile and apps** → **API keys**. An
   admin's key shows server health and allows the admin actions; any user's key shows games and
   RedZone (spoiler-free mode and followed teams are that user's).
2. In Colony, **Admin → Integrations → Add integration → Riskwatch server**: Riskwatch's address
   where Colony reaches it (e.g. `http://192.168.1.20:9191`) and the key. If your browser
   opens Riskwatch at another address (a domain, a reverse proxy), put that in **Public
   address (for links)**: every link in the widgets and in search uses it. **Test connection**.
3. Add the widgets to a board and choose the server in each widget's settings.

## What it adds

- **Widget "Riskwatch games"**: a strip per game in its teams' colors, with their logos: games
  on now (with the score, unless the key's user is spoiler-free) and coming up within a number of hours, optionally only your teams and leagues
  or only games a channel or feed carries. **Watch** opens Riskwatch's player for the game's
  main channel in a new tab; the rest of the strip opens the game's details (all ways to watch). From 48
  hours on, the list has a heading per day.
- **Widget "Riskwatch scoreboard"**: the same games as cards in their teams' colors, with
  logos, the score (unless spoiler-free), the clock and **Watch**. Logos load in your browser
  from ESPN or TheSportsDB (never from another address, which could be your provider's); an
  option turns them off, and teams without one show their initials. The other two widgets with
  logos work the same way.
- **Widget "Riskwatch now watching"** (admin key): the channels people watch, the game on each
  with its score (unless spoiler-free),
  the picture's quality when Riskwatch has measured it, and per viewer the device and how long.
  Everyone who can open the board sees the names; an option hides them. IP addresses are never
  passed to Colony's pages.
- **Widget "Riskwatch player"**: pick a live game (or one of its feeds, or one starting within
  half an hour) or find any channel, and watch it on the board with sound. See
  [Watching on a board](#watching-on-a-board).
- **Widget "Riskwatch server"** (admin key): people watching, event channels on air, Fix
  issues, provider connections in use against each limit, and an update badge.
- **Widget "Riskwatch RedZone"**: each RedZone channel's game on screen and the closest games
  with their clock and why they're rated (score-revealing reasons are hidden when
  spoiler-free).
- **Health**: the integration's status is Riskwatch's: down when it can't be reached or refuses
  the key, degraded when a provider refresh failed, an account expires within a week or a
  guide runs out within a day (admin key).
- **Metrics** (admin key, every minute): `riskwatch.viewers`, `riskwatch.event_channels`,
  `riskwatch.open_issues` and `riskwatch.provider.in_use` (tag `provider`), all tagged
  `server`.
- **Actions** (Ctrl+K, admins): _Refresh Riskwatch providers_, _Run Riskwatch automatic
  channels_, _Check for Riskwatch updates_.
- **Search**: a team, league or race name finds its live or next games (from a schedule cached
  every 10 minutes); a live game links straight to the player.

## Watching on a board

The player widget shows Riskwatch's own player page in a frame. The video goes straight from
Riskwatch to your browser, never through Colony.

1. Use a Riskwatch that has `RISKWATCH_EMBED_ORIGINS`, and set it to the address you open Colony
   at, e.g. `RISKWATCH_EMBED_ORIGINS=https://colony.example.com` in the `.env` in Riskwatch's
   folder. Separate several addresses with commas. Then run `docker compose up -d` there.
2. Sign in to Riskwatch in the same browser. Everyone watches as themselves, within their own
   stream limit: seeing the board is not enough to watch.

Browsers pass that sign-in on only when both addresses belong together: `colony.example.com`
with `tv.example.com`, or one IP address with two ports. If Colony is on `https`, Riskwatch has
to be too (**Public address (for links)**). Behind Cloudflare Access, sign in to Riskwatch there
first: its sign-in page can't be shown in a frame.

The widget never starts by itself, as a stream takes one of your provider's connections; it offers
what you watched last. Moving or resizing it can start the stream over.

Channel logos aren't shown: Riskwatch serves them only to signed-in
browsers or through output-token URLs, which shouldn't end up in Colony's pages.

Permissions it asks for: reach the addresses of your Riskwatch integrations, and keep their
API keys in its encrypted secrets (actions, search and metrics run outside a widget, where
Colony doesn't hand the module its integrations; a server is forgotten once its integration is
deleted).

```sh
pnpm test         # unit tests against the fake core
pnpm run pack     # riskwatch-<version>.zip, then Admin → Modules → Upload a module
```
