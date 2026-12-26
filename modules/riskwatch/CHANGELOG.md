# Changelog

## 1.4.0

- New widget "Riskwatch player": pick a live game, one of its feeds or any channel, and watch it
  on the board with sound. It shows Riskwatch's own player, so the video goes straight from
  Riskwatch to your browser. Riskwatch has to allow it first (`RISKWATCH_EMBED_ORIGINS`); the
  widget says what to set.

## 1.3.0

- "Riskwatch games" shows each game as a strip in its teams' colors, with logos and the score or
  starting time in the middle.
- "Riskwatch now watching" shows the game on each channel the same way, with its score, and gives
  every viewer a color of their own.
- Scores stay hidden for spoiler-free users in both. _Show team logos_ turns the logos off.

## 1.2.1

- "Address for links" is now called "Public address (for links)". Filling it in no longer asks
  for the API key again, as Colony itself never calls that address (needs a Colony with module
  API revision 10; an older one still asks).

## 1.2.0

- New widget "Riskwatch scoreboard": a card per game in its teams' colors, with logos, the
  score, the clock and a Watch button. Scores stay hidden for spoiler-free users.
- New widget "Riskwatch now watching" (admin key): who is watching which channel or game, on
  what device, for how long, and the picture's quality. Names can be turned off.

## 1.1.0

- "Address for links" on the Riskwatch server integration: Watch, game and search links open
  Riskwatch there, for when Colony reaches Riskwatch at an address your browser can't (a
  Docker network or LAN IP while you browse through a domain).

## 1.0.0

- Integration type "Riskwatch server" (address + API key); its health check reports
  Riskwatch's own health.
- Widgets: games on now and coming up with Watch links, server health, RedZone.
- Metrics, admin actions (refresh providers, run automatic channels, check for updates) and
  search over the cached schedule.
