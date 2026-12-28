# Progress log

A new session should read `docs/SPEC.md` (source of truth), this file, `docs/PLAN.md` and
`docs/ARCHITECTURE.md`, in that order.

## Current state — 2026-12-23

**v1.1.0 is the release with everything below up to 2026-12-23** (module API revision 13,
migrations up to 0024); its notes are in `docs/releases/v1.1.0.md`. v1.0.0 was published on
2026-12-22 and has module API revision 2. The steps for a release are in `docs/V1_CHECKLIST.md`
("Releasing"); what was added since v1.0.0 is under [After v1](#after-v1-2026-12-19).

**Phases 1–8 are done.** Phase 8 (hardening) went in as four PRs merged once CI passed (the
maintainer's choice, 2026-12-18): 1) notifications + alert rules (PR #16); 2) self-heartbeat,
observability, scheduled backups + restore from the UI (PR #17); 3) API keys, webhooks,
YAML export/import (PR #18); 4) passkeys, test hardening, README, v1 checklist. The v1 acceptance checklist is in `docs/V1_CHECKLIST.md`: everything that can be
automated passes; rebuilding the real Homarr board and the wall display are the
maintainer's. The agent signing key was
created on 2026-12-22 (`agent/internal/update/keys/release-2026.pem`).

### After v1 (2026-12-19)

- **Tailscale: changes, auth keys and connections** (branch `claude/project-thread-5ei1mj`, 2026-12-28):
  asked for by the owner. `tailscale` 1.1.0: two widgets (changes, auth keys), and relay, delay, tags
  and owners in the machines widget. No API revision, no migration, no new dependency.
  - **Decision: only the machines are required.** Auth keys and the log of changes need a permission
    each; a credential without them works as before and the integration says what's missing.
  - **Decision: the old and new values in Tailscale's log stay out of the widget** (they can hold all of
    the access rules), apart from a machine's old and new name. Owners are off at first: they are
    addresses people sign in with, and a board may be public.
  - Only reusable auth keys warn. **Not tried: a real Tailscale network**, and whether its list of keys
    holds more than ids (both ways are handled).
- **Pulse: shorter entries** (branch `claude/project-thread-dzdun8`, 2026-12-28): asked for by the
  owner. `pulse` 1.6.1, frontend only. Built on the branch that pauses alerts (PR 136).
  - **Decision: an entry shows the uptime of the chosen period only**, instead of all three.
- **Pulse: pause alerts, and notify again while down** (branch `claude/project-thread-qwriko`,
  2026-12-28): asked for by the owner. `pulse` 1.6.0; no new module API revision, no migration.
  - **Decision: a pause holds back notifications only.** Checks, uptime, incidents, events and the
    Needs attention list go on (the list says "alerts paused"), so alert rules and automations made
    by hand do too. Leaving a paused monitor off the list would look like "fixed" to automations.
  - **Decision: an outage held back is told when the pause ends** if it is still going on; one that
    ended meanwhile is never mentioned.
  - How often to repeat is a setting for all monitors (default: once, as before), and each monitor
    can have its own.

- **Tailscale** (branch `claude/project-thread-5ei1mj`, 2026-12-28): asked for by the owner. New module
  `tailscale` 1.0.0 with three widgets (overview, machines, routes), Needs attention and a status per
  machine. No API revision, no migration, no new dependency.
  - **Decision: Tailscale's own API with an OAuth client that may only read machines**, not an access
    token (those expire within 90 days and can do everything their owner can) and not the local
    `tailscale` command, which agents don't run.
  - **Decision: only machines that look like servers count as missing**: a tag, key expiry turned off, or
    a shared network or exit node. Phones and laptops come and go. The integration can change that.
  - Tests: unit tests, and a real core in Chromium with a stand-in that answers as Tailscale's API
    description says. **Not tried: a real Tailscale network.**
- **Pulse: check now, clearer status bars, HTTPS and HTTP** (branch `claude/project-thread-dzdun8`,
  2026-12-28): asked for by the owner. `pulse` 1.5.0, module API revision 22 (`sdk.checks.run`), no
  migration. Built on the branch with several DNS servers (PR 133), so merge that one first.
  - **Decision: a check someone asks for counts like any other**, in the uptime and towards an
    outage. The core puts it in the same queue as the rest.
  - **Decision: HTTPS and HTTP are one kind of check** to the core, as before; the form offers both
    because a check named only "HTTPS" would hide that plain HTTP works. A bare address used to
    become `http://`; in the form it now gets the scheme chosen.
  - A block of a status bar is red when an outage was going on in it, whatever its share of failed
    checks: an hour down is 4% of a day and used to look the same as one missed check.
- **Several DNS servers for Pulse** (branch `claude/project-thread-dw985k`, 2026-12-28): asked for by
  the owner. The setting takes up to four, separated by commas. `pulse` 1.4.0, module API revision 21
  (`dnsServer` may be a list, `parseDnsServers`), no migration.
  - **Decision: asked in order, like an operating system does**: the next one when one doesn't
    answer, fails or refuses; "no such name" is an answer. They share one check's time limit.
- **A DNS server for Pulse** (branch `claude/project-thread-dw985k`, 2026-12-28): asked for by the
  owner. Pulse's settings take the IP address of the DNS server that looks up the names in all
  monitors; empty is the Colony server's own, as before. `pulse` 1.3.0, module API revision 20
  (`dnsServer` on `sdk.checks.watch`, `parseDnsServer`), migration 0028 (`core.checks.dns_server`).
  - **Decision: one setting for all of Pulse**, not one per monitor. DNS monitors could already name
    a server, and still can.
  - **Decision: no falling back** to Colony's own DNS when the chosen server doesn't know a name: a
    monitor would then say "up" for a reason nobody sees. Only names without a dot (`localhost`,
    containers) stay with Colony's own.
  - App tiles' status dots don't use it.
- **Stocks that don't load** (branch `claude/project-thread-5k9rgc`, 2026-12-28): the owner typed
  tickers and saw no stocks. `markets` 1.0.1. The reason a stock was missing stood below all cards,
  out of sight in a small widget; it's now at the top, with a card for each missing symbol. A 401 on
  a search no longer stops prices for 5 minutes, and a slow market-status answer no longer uses up
  the widget's time. The cause on the owner's install isn't confirmed; a missing Finnhub key is
  likeliest. **Still not tried: the real Finnhub.**
- **Palworld** (branch `claude/project-thread-9rq40o`, 2026-12-28): asked for by the owner, who runs a
  Palworld server in AMP and wanted more than AMP tells. New module `palworld` 1.0.0 with two
  widgets, the server's health and its players, and two actions, announce and save. No API revision,
  no migration, no new dependency.
  - **Decision: a module of its own that reads Palworld's REST API**, not a part of `amp`: it works
    for a server without AMP too, and AMP doesn't pass these numbers on.
  - Readings for the last 24 hours come from boards and from the connection check every 5 minutes,
    as only those get the integration's settings.
  - People's IP addresses and account IDs are dropped in the backend.
  - Not included: kick, ban and shutdown.
  - Tests: unit tests, and a real core in Chromium with a stand-in that answers as Palworld's
    documentation says. **Not tried: a real Palworld server**, and whether the map coordinates
    still match the game's since its 1.0.
- **Remote is no longer a desktop tab** (branch `claude/project-thread-4moww9`, 2026-12-28): asked for
  by the owner. It is in the menu under the user's name instead; phones keep it in the tab bar. Web
  only. Tests: `e2e/tests/top-nav.spec.ts`.
- **Automations** (branch `claude/project-thread-h5fkgz`, 2026-12-28): asked for by the owner.
  Admin → Automations: when a problem shows up, a device goes down, an alert fires, an event
  happens or at a time of day, then notify, run an action or change what a screen shows. Module API
  revision 19, migration 0027, no new dependency. ARCHITECTURE.md §5.11a.
  - **Decision: triggers read what Colony already knows** (the Needs attention list, statuses, alert
    rules, declared events), so most modules take part without a change.
  - **Decision: confirming moves to when the rule is made.** Actions still go through
    `ActionService.run`; a rule that has one can't be saved without the admin's standing yes. API
    keys can't touch automations. Nothing new reaches agents.
  - Against runaway rules: a cooldown per thing, and at most 30 runs an hour per rule.
  - Modules: `amp` 1.1.0 (also: restarting a failed server starts it, which used to be refused),
    `vms` 1.1.0, `docker` 1.5.0, `home-assistant` 1.1.0 (turn on a scene, turn a light on or off),
    `pitwall` 1.1.0 (events: a session starts, or is 15 minutes away).
  - Not included: "and then go back" for screens, conditions such as "only at night", and the YAML
    export.
  - Tests: unit and route tests, `e2e/tests/automations.spec.ts`, and a real core in Chromium with
    stand-ins for AMP, Home Assistant and Pitwall (a crash restarts the server and notifies; a race
    start switches a full screen board). **Not tried: a real AMP, Home Assistant, UPS or Pitwall, and
    the owner's second monitor.**
- **Formula 1 from Pitwall** (branch `claude/project-thread-mkpi1b`, 2026-12-28): asked for by the
  owner, who also makes [Pitwall](https://github.com/Soup9x/Pitwall). New module `pitwall` 1.0.0 with
  two widgets: the race weekend with a countdown, and the standings. No API revision, no migration,
  no new dependency, and no change to Pitwall.
  - **Decision: read what Pitwall's kiosk display reads** (`/kiosk/data`, with the token of a kiosk
    link). It is read-only, has all these widgets show, and leaves out what the spoiler mode of the
    link's account holds back, so Colony never even receives a result that is being held.
  - Temperatures come in Pitwall's words, in one unit or both; the module reads the number and shows
    Colony's unit. The countdown runs in the browser.
  - Not included: live positions (Pitwall has none), and drivers beyond the top 10 or teams beyond
    the top 5, which the kiosk leaves out.
  - Tests: unit tests, and a real core in Chromium with a real Pitwall filled from its own test data
    (countdown, a session going on, spoiler mode, a wrong link; dark, light, phone). **Not tried: the
    owner's own Pitwall.**
- **Smoother motion on boards** (branch `claude/project-thread-wyk8qg`, 2026-12-27): asked for by the
  owner. Numbers count to their new value, bars slide, and a card glows once when something in it
  changes (`web/src/app/board/motion.ts`, ARCHITECTURE §7).
  - **Decision: done by the shell, from what a widget drew before and after**, not by each module.
    Modules draw themselves anew on every update, so `<colony-stat>`'s own animation never ran on
    a board; and this way every module has it, without a new version or API revision.
  - It holds back for boards that stay open all day: nothing runs between updates, in a hidden tab
    or with reduced motion (Windows: "Animation effects" off), and cards that change all the time
    don't glow. Measured on a board with four reporting hosts for 45 s: 0.5 s of processor time
    with motion (the measuring included), 0.1 s without.
  - Web only: no API revision, no migration, no new dependency.
  - Tests: `motion.test.ts` and `e2e/tests/motion.spec.ts`.
- **Sections that are easy to use** (branch `claude/project-thread-l4iasf`, 2026-12-27): the owner
  asked for widgets grouped under headings that fold. Sections could already do that, but widgets
  had to be dragged in one at a time, and on phones a section cut off its last widgets.
  - **Group** in the editor: choose widgets, then _Put in a section_. **Ungroup** on a section
    removes it and keeps its widgets.
  - A section is as tall as its contents, on phones and tablets too. One that was made shorter on
    purpose still scrolls. Tablet and phone layouts someone arranged by hand keep their stored
    heights until the section's contents are edited.
  - The whole heading folds a section, and a folded one lists what's inside.
  - No API revision, no migration, no new dependency. Tests: `sdk/src/board.test.ts`,
    `editor.test.ts` and `e2e/tests/board-editor.spec.ts`.
- **Ready-made themes** (branch `claude/project-thread-3zecgx`, 2026-12-27): asked for by the owner.
  Sixteen more built-in themes (eleven dark, five light) next to Colony Dark and Colony Light, in a
  gallery in Admin → Appearance: a small picture of each, and **Use** to switch to it. Own themes
  work as before and are in the same gallery.
  - They're served from `core/src/hub/builtInThemes.ts`, never stored. No API revision, no
    migration, no new dependency.
  - Themes have a new optional value, the text color; muted and faint text are mixed from it.
  - **Use** sets the theme for the mode it's made for and switches only that browser to that mode;
    the default mode for everyone stays as it is.
  - Tests: contrast of every theme, unit and API tests, and `e2e/tests/theming.spec.ts`.
- **AMP game servers** (branch `claude/project-thread-qz87cc`, 2026-12-27): asked for by the owner,
  who runs game servers in AMP by CubeCoders. New module `amp` 1.0.0: which servers are on and who is
  playing, in two widgets, with start, stop and restart, and lines in Needs attention. No API
  revision, no migration, no new dependency.
  - AMP publishes no reference for its API; paths and fields follow the `ampapi` packages on PyPI,
    which are generated from AMP itself. The list of servers comes from the panel; names of players
    and start/stop need a login at each server, through the panel.
  - **Decision: start and stop mean the game**, not AMP's own process for the server, which is only
    started when it isn't running.
  - AMP blocks an address after a few refused logins, so a refused one is tried again after 10
    minutes, and two servers that refuse stop the asking at the others.
  - Tests: unit tests, and a stand-in for AMP in Chromium. **Not tried: a real AMP**, whose permission
    names in the README are from its forum.
- **Stocks and crypto** (branch `claude/project-thread-5k9rgc`, 2026-12-27): asked for by the owner.
  New module `markets` 1.0.0: a watchlist with the day's moves, and the crypto in a Robinhood account,
  with a page to connect it. No API revision, no migration, no new dependency.
  - **Decision (the owner's, by card): crypto only, straight from Robinhood.** Robinhood's connection
    for stocks is made for AI agents, reads every account and can place trades. SnapTrade reads
    stocks view-only, but puts another company between; the owner declined it.
  - Colony makes the Ed25519 key pair, so the private key never leaves it. The key needs one
    permission, reading holdings (`GET /api/v1/crypto/trading/holdings/`), and the module only ever
    sends GET requests. Colony can't see which permissions a key has.
  - Holdings are only sent to admins (or everyone signed in, by a widget option), through
    `context.load`; the data a board shares never has them, so public boards can't leak them.
  - Stock prices come from Finnhub (free key, 60 requests a minute, one stock each), crypto from
    CoinGecko (no key needed; one request for all coins, every 5 minutes). Finnhub's price history
    isn't free, so a card shows the day's low to high instead of a chart.
  - Tests: unit tests, and a real core in Chromium with stand-ins for all three services over https
    (connecting, search, dark, light, phone, public board). **Not tried: the real Finnhub, CoinGecko
    and Robinhood**, which cloud containers can't reach.
- **News** (branch `claude/project-thread-vmtehq`, 2026-12-27): asked for by the owner. New module
  `news` 1.0.0: headlines from several sites merged into one widget, as cards with pictures or a
  compact list. Module API revision 18, no migration, no new dependency.
  - **API revision 18**: `"widgets"` in `permissions.network` also covers addresses in a list of
    strings (`widgetHosts` in `sdk/src/network.ts`), so a widget can have "one site per line". For
    integrations nothing changes.
  - A site's own address is enough when its page names its feed. A feed on another host has to be
    entered itself, and the widget says which address: the module may only open hosts the admin typed.
  - What was read is kept in memory for all widgets: each site at most once in 10 minutes, with
    `If-None-Match`, and later when it answers 429 with `Retry-After`. A site that is down shows a
    line in the widget, not in Needs attention.
  - Pictures load in the browser straight from the sites.
  - Essentials keeps its RSS widget for a single feed; the feed reader is a copy, as modules don't
    share code.
  - Tests: unit tests, a real core in Chromium with stand-in sites (dark, light, phone), and the
    parser on real feeds of Ars Technica, BBC News, Hacker News, nodejs.org (found from its page),
    Steam, PyPI and RubyGems. Not tried: The Verge and Reddit, which this container can't reach.
- **Playtime across Steam and Xbox** (branch `claude/project-thread-e0bmgu`, 2026-12-27): asked for by
  the owner. New module `playtime` 1.0.0 with two widgets: hours by game for a week, a month or all
  time, and hours by week. Module API revision 17, no core migration.
  - **Decision: a module of its own** that asks `steam` 1.1.0 and `xbox` 1.1.0 through services
    (`steam-playtime@1`, `xbox-playtime@1`); those two stay separate and keep their sign-ins.
  - Both only tell how long a game was played in all. Playtime looks every 15 minutes and keeps the
    difference per day in its own tables, so days and weeks start when it's installed. A jump longer
    than the time that passed counts as a correction, not as play.
  - Revision 17: a service gets the integrations of its own module (`ctx.integrations`). Steam's
    account is an integration, which until now only widgets, actions and `attention` got.
  - Fixed on the way: a module whose first queries came at the same moment got several connection
    pools and then "too many connections for role" for a while (`core/src/modules/moduleDb.ts`).
  - Valve doesn't document the hours fields, nor Xbox the way several games are asked for at once.
  - Tests: unit tests with a real Postgres, and a real core in Chromium with stand-ins for Steam and
    Xbox over https (first look, added minutes, dark, light, phone). **Not tried: real accounts.**
- **Account menu and phone tab bar** (branch `claude/project-thread-4moww9`, 2026-12-27; contains the
  remote and playlists branches): asked for by the owner. Web only: no API revision, no migration, no
  new dependency.
  - Settings, password and security, light or dark mode and Sign out are in a menu under the user's
    name (`web/src/app/AccountMenu.tsx`), and Settings is no longer a tab, so more tabs fit.
  - Up to 640 px wide, Dashboard, Boards, Remote and Devices are along the bottom
    (`web/src/app/TabBar.tsx`), and module pages and Admin are under "More" there. The bar goes away
    in full screen. Anything else fixed to the bottom has to stay above `--app-tabbar-height`.
  - Tests: `e2e/tests/top-nav.spec.ts`. e2e specs sign out with `signOut`. **Not tried: a real
    iPhone**, such as the space for its home bar.
- **Phone remote** (branch `claude/project-thread-s89j6d`, 2026-12-27): asked for by the owner, for a
  second monitor. The new page **Remote** (`/remote`) lists every board in full screen and changes
  what it shows from a phone; while a playlist plays, it pauses, resumes and moves on. No API
  revision, no migration, no new dependency. How it works: ARCHITECTURE.md §5.8b.
  - Any signed-in tab in full screen is a screen, without setting anything up. Public kiosk boards
    (`/k/:slug`) aren't: nobody is signed in there, so anyone could pretend to be one.
  - The remote shows what the screen reports, and says so when a screen doesn't answer in 5 seconds
    (a sleeping computer).
  - Tests: `screens.test.ts`, `remote.test.ts`, `live.test.ts`, and `e2e/tests/remote.spec.ts` with a
    phone-sized browser. **Not tried: a real iPhone and a real second monitor.**
- **Playlists of boards** (branch `claude/project-thread-juh64l`, 2026-12-27): asked for by the owner,
  "rotating boards, like a playlist", for a second monitor. The Boards page has a Playlists section:
  boards in order, each with its own time. Play shows them one after the other in full screen
  (`/play/<id>`, which can be bookmarked). Migration 0026 (`playlists`), no API revision, no new
  dependency.
  - A board doesn't change while someone uses it: 10 seconds of quiet, no open window, no full screen
    video. Moving the mouse shows previous, pause and next; the arrow keys and space do the same.
  - Admins make playlists; everyone signed in can play them, with only the boards they may see.
  - **Decision: the server keeps only the list, the page plays it** (`web/src/app/pages/PlaylistPage.tsx`),
    so two screens can play one playlist, each at its own place. `web/src/app/player.ts` is how the
    rest of the page reads and controls it (made for the phone remote).
  - Playlists are in the YAML export and in search. Not for signed-out kiosk links, and no switching
    by time of day.
  - Tests: unit and database tests, and `e2e/tests/playlists.spec.ts`, run against a real core in
    Chromium. **Not tried: Firefox, Safari, or a screen left playing for days.**
- **Modules by category** (branch `claude/project-thread-6jmh0a`, 2026-12-27): asked for by the owner,
  who first asked whether modules should be merged. They shouldn't: they barely overlap, and widgets,
  integrations, secrets and history belong to a module id with no way to move them. Instead the
  marketplace and the widget picker list modules by category (Daily, Servers, Network, Home and car,
  Media and games, Code and AI, Other).
  - Categories are a list in the web app (`web/src/app/moduleCategories.ts`), like the picker's
    glyphs, not a manifest field: no API revision. A new official module needs a line there (a test
    says so); any other module is under "Other".
  - The marketplace keeps "Updates available" on top. "Not installed" and "Installed" are gone as
    groups; in each category what isn't installed comes first, and the rest has its badge.
  - `essentials` 1.2.1: Notes is now "Board note" and Calendar is "Calendar feed", so they aren't
    mistaken for the ones in Calendar and reminders. Ids are the same; a widget without a title of
    its own shows the new name on the board.
  - Fixed on the way: right after "Back up now", Admin → Backups could keep showing the status from
    before the backup until a reload (and `backups.spec.ts` failed now and then). The page stops
    asking once the result is in, and the status was stored after it. Now it's stored before.
- **A stopped container no longer shows as running again** (branch `claude/project-thread-0jhvd2`,
  2026-12-26): `docker` 1.4.2. A reading the agent began before an action finished could arrive after
  it and bring the old state back for up to 15 seconds. The first reading after an action no longer
  overrules it. This also failed `docker.spec.ts` now and then, on main too.
- **Top bar tabs that don't fit** (branch `claude/project-thread-0jhvd2`, 2026-12-26): reported by the
  owner on a 1067 px wide window. The tabs scrolled sideways, but without a scrollbar, so a mouse
  couldn't reach the last ones. Now they are under a "More" button (`web/src/app/TopNav.tsx`), which
  is marked when the current page is in it. On phones too, where the menu also names the icons.
  - Below 900 px the search button is only its icon, so more tabs fit.
  - Web only: no API revision, no migration, no new dependency.
  - Tests: `fitCount.test.ts` and `e2e/tests/top-nav.spec.ts`. e2e specs open tabs with `openTab`.
- **Xbox** (branch `claude/project-thread-a1r34w`, 2026-12-26): asked for by the owner. New module
  `xbox` 1.0.0: which Xbox friends are online and what they play, in one widget, with a page to sign
  in. No API revision, no migration, no new dependency.
  - **Decision: the owner's own app registration at Microsoft, and Xbox asked directly.** The
    alternative, OpenXBL, needs only an API key, but puts a third party between Colony and the
    owner's Xbox account.
  - Signing in uses a code (OAuth device flow): no client secret, and no address to come back to, so
    it works without https.
  - Xbox documents its people service for game studios only. Addresses, headers and fields follow
    `python-xbox` 0.4.0, which Home Assistant's integration uses. If Microsoft changes them, the
    widget says so.
  - Friends are asked for once a minute while a board shows them. A daily renewal keeps the sign-in
    from ending after 90 days without use.
  - Names can be left out for public boards; then they aren't sent at all. Real names never are.
  - Tests: unit tests, and a real core in Chromium with a stand-in for Microsoft and Xbox over https
    (sign-in, dark, light, phone). **Not tried: a real app registration, sign-in or friends list**,
    which need the owner's account.
- **Watch Riskwatch on a board** (branch `claude/project-thread-mcd5ra`, 2026-12-26): asked for by
  the owner. `riskwatch` 1.4.0 adds a player widget: pick a live game, a feed or a channel, and it
  plays with sound. No API revision, no migration, no new dependency.
  - **Decision: Riskwatch's own player in a frame**, not Colony's live video (§5.8a), which has no
    sound and doesn't run through Cloudflare. Each person watches with their own Riskwatch
    sign-in and limits. It needs a change to Riskwatch (`/embed/` pages and
    `RISKWATCH_EMBED_ORIGINS`), and the widget says so until that is set.
  - Both addresses have to share a domain (or an IP address), or the browser keeps the sign-in back.
- **Address search that says what is wrong** (branch `claude/project-thread-m7q9a3`, 2026-12-26): the
  owner's TomTom key was refused, but the address field only ever said "Searching…". The page asked
  a failing module twice more, over 3 seconds, and every pause in typing started that again.
  - Web: a search box shows a module's refusal at once (all modules with a search box). It also says
    so when an address was typed and saved without picking a result.
  - `commute` 1.0.1: searches with TomTom's Fuzzy Search instead of Geocoding, so businesses and half
    typed addresses are found (2,500 free a month); Geocoding steps in when that is refused. A refused
    key shows on the module's page after a search too.
  - No API revision, no migration, no new dependency. **Not tried: TomTom with a key it accepts.**
- **Full screen boards** (branch `claude/project-thread-e6ujrq`, 2026-12-25): asked for by the owner,
  for a second monitor. A "Full screen" button on every board hides Colony's bars and the browser's,
  and the board uses the whole width. Esc, or the bar that shows while the mouse moves, leaves it.
  Web only (`web/src/app/fullScreen.tsx`): no API revision, no migration, no new dependency.
  - `?full` in the address hides Colony's bars, so it outlasts a reload and can be bookmarked. The
    browser's own full screen doesn't: browsers only start it from a click, so after a reload (a
    module update does one) its bars are back until "Hide the browser's bars" is chosen.
  - iPhones have no full screen for web pages: only Colony's bars go there.
  - Tests: unit tests and `e2e/tests/full-screen.spec.ts`, run against a real core in Chromium.
    **Not tried: a real second monitor, Firefox and Safari.**
- **Claude Code** (branch `claude/project-thread-g2afw2`, 2026-12-23): asked for by the owner, to see
  which agents are working, token usage and maybe billing. New module `claude-code` 1.0.0 with three
  widgets, a setup page, Needs attention and a notification when an agent waits. Module API revision
  16, migration 0025 (`core.module_inbox`), no new dependency.
  - **Core: `sdk.inbox`**, addresses that machines send to with a token of their own. Agent status
    can't be asked for: there is no API for it, so Claude Code has to report it.
  - Three sources, all documented by Anthropic: HTTP hooks (needs you, finished), OpenTelemetry events
    (tokens, tools) and the status line (the plan's limits, which are given nowhere else).
  - **Only named fields are read.** Hooks carry prompts, answers and paths, and events an email
    address; none of it is stored or logged.
  - Cloud sessions send only events, so "finished" and "has a question" can't be told apart there.
  - **Decision: watching only.** Colony can't answer or steer an agent.
  - Billing isn't in it: Anthropic offers no way to read a Pro or Max bill, and for the API only an
    organization's admin key can. Costs are Claude Code's own estimate at API prices.
  - Tests: unit tests against Postgres, and Claude Code 2.1.357 itself reporting to a real core
    (prompt, permission, done, tokens) with a pretend Claude API. **Not tried: a real account's plan
    limits, a cloud session, Windows, and going through Cloudflare.**
- **Commute** (branch `claude/project-thread-m7q9a3`, 2026-12-23): asked for by the owner. New module
  `commute` 1.0.0: the drive to work with traffic right now, compared with a usual day, with slow
  spots along the way and the car's gas level. No API revision, no migration, no new dependency.
  - **Decision: TomTom.** 20,000 routes and 20,000 address searches a month are free without a credit
    card, and it knows the usual time of a drive for the hour. Google gives 5,000 with traffic a
    month. Mapbox gives 100,000, but its free address search may not be stored.
  - TomTom is asked only while something wants to know, every 5 minutes (15 at night), shared by all
    boards: about 6,700 a month for a display that is always on.
  - The addresses are widget options, because only those have a search box. They are left out for
    visitors of a public board; signed-in people who may open the board can read them.
  - The gas level comes through the service `ford-car@1`, which `ford` 1.2.0 brought;
    without it the widget leaves the gauge out.
  - It provides `commute@1` (`current`) for other parts of Colony: the drive of the first widget shown.
  - Tests: unit tests, and a real core in Chromium with stand-ins for TomTom (over https) and for the
    car. **Not tried: TomTom itself** (blocked in the cloud container, and it needs a key). TomTom's terms on keeping a found address weren't readable here.

- **Bambu Lab 3D printers** (branch `claude/project-thread-yomd7d`, 2026-12-23): asked for by the
  owner, for "a good handful of models". New module `bambu` 1.0.0: progress, time left, temperatures,
  filament and camera for 16 models, told apart by serial number. Module API revision 15, no
  migration, no new dependency.
  - **Core: `sdk.tls.connect`**, because printers speak MQTT and send camera pictures over plain TLS
    connections, not HTTP. Certificates are always checked, and there is no unencrypted variant.
    `x-colony-host` marks an integration field with a bare address, and live video can sign in and
    name the certificate it expects.
  - **Decision: the printer on the local network, not Bambu's cloud.** It needs no Bambu account and
    works with LAN Only mode off. It only reads: printing commands would need Developer Mode on.
  - Printers' certificates name the serial number and are signed by Bambu Lab's own CA. Its
    certificates are in `src/certs.ts`, taken from a copy of the file that Bambu Studio ships
    (not compared with Bambu Studio's repository itself). Another one can be pasted.
  - `src/mqtt.ts` is the small part of MQTT 3.1.1 that is needed, instead of a dependency.
  - A printer that is off is `unknown`, never `down`: people switch printers off.
  - A canceled print first looks failed, so a failure is reported after 5 seconds.
  - Tests: unit tests, and a real core in Chromium with two pretend printers (Mosquitto over TLS,
    port 6000 pictures, MediaMTX for video with a password). **Not tried: a real printer.** Field
    meanings come from open-source tools; Bambu Lab documents none of it.
- **Morning brief** (branch `claude/project-thread-j746jw`, 2026-12-23): asked for by the owner. New
  module `brief` 1.0.0, one widget: a sentence that sums up the day, the weather with the next hours,
  today's calendar and to-dos (to tick off), the car's gas, and what broke or was fixed overnight. No
  new API revision (it needs 13), no migration, no new dependency.
  - **The first official modules that use each other's services** (`provides`/`consumes`): essentials
    1.2.0 `weather@1`, planner 1.1.0 `planner-day@1`, ford 1.2.0 `ford-car@1`, attention 1.1.0
    `attention-hidden@1`. Any of them may be missing; the card then leaves that part out, and the
    brief's page under Admin says the service has no provider.
  - **Decision: planner answers only `module:brief`, or Colony itself for the signed-in user.** The core
    tells a service which module calls, not for whom, and the admin isn't asked to approve `consumes`:
    any module could otherwise read anyone's calendar.
  - **Decision: what a board shares has no calendar in it.** The element asks again as the signed-in
    person (`context.load`). The place of someone's weather widget is only used then too.
  - Colony only knows what is wrong now, so the brief keeps a log (kv, 36 hours) of when problems came
    and went, looking every five minutes and on every status change. Under three minutes isn't news.
  - Commute and severe weather were being built at the same time. Severe weather's lines in Needs
    attention show up here by themselves; a commute part would need a service from that module.
  - Tests: unit tests, planner's against a real database, and a real core in Chromium with stand-ins for
    Open-Meteo and Ford over https. **Not tried: Open-Meteo itself, a real night, a real car.**
- **Severe weather** (branch `claude/project-thread-q58iq7`, 2026-12-23): asked for by the owner. New
  module `severe-weather` 1.0.0: the US National Weather Service's warnings, watches and advisories
  for one place, on a widget and a page, in Needs attention, and as notifications. No API revision,
  no migration, no new dependency.
  - **Decision: a module of its own**, not part of Essentials' weather widget: it has to watch while
    no board is open, and it covers the United States only.
  - **Decision: advisories stay off Needs attention** and only warnings notify, unless the settings
    say otherwise; in winter there's an advisory every other day.
  - A warning is told once, by its event number (VTEC), which stays the same over its updates, and
    again only when it gets worse. After ten minutes without an answer the widget and Needs
    attention say that nothing can be checked, instead of "No warnings".
  - Core: a module's settings can have a search box (`x-colony-lookup`), as widget settings do.
  - Tests: unit tests, a real core in Chromium with made-up answers in the Weather Service's
    format, and the module's reading of the real service's 970 alerts of 2026-12-23. **Not tried:**
    a warning from start to end, and a notification on a phone.
- **GitHub** (branch `claude/project-thread-4zwf36`, 2026-12-23): asked for by the owner. New module
  `github` 1.0.0: open pull requests with their checks, GitHub Actions on each main branch, and new
  releases, also of projects of others, in four widgets. A failed main branch goes to Needs attention.
  Read-only token, two allowed hosts. No API revision, no migration, no new dependency.
  - **Decision: checks come from GitHub Actions, not GitHub's Checks API**, which refuses fine-grained
    tokens. The alternative is a classic token, and one that reads private repositories may also
    write to them. The price: results from other services aren't shown.
  - **Decision: REST with ETags, polled.** An unchanged answer doesn't count towards GitHub's limit.
    Quiet repositories are asked about every ten minutes, those with a push in the last day every
    minute.
  - Each repository's checks are a status and each new release an event (`release.published`), both from
    the core's five-minute check, so alert rules work with no board open.
  - **The core refuses more than 10 requests of a module at the same time, and the fake core doesn't**:
    unit tests alone don't show it. This module keeps to 8.
  - Tests: unit tests, GitHub's real answers for this repository, and a real core in Chromium with a
    stand-in for GitHub over https. **Not tried: the module with a real token, or private repositories.**
- **iPhone and CarPlay widget** (branch `claude/project-thread-fjiuw5`, 2026-12-23): asked for by
  the owner, who chose Scriptable over an app of our own and these three lines: home status, next
  up, drive time (no gas). `GET /api/v1/glance`, the API key scope `glance`, and the script at
  `/phone/colony-widget.js`. Guide: `docs/PHONE_WIDGET.md`. No migration, no module API revision, no
  new dependency.
  - A key on a phone gets a scope of its own because `read` shows everything in Colony.
  - "Next" appears with `planner` 1.1.0 (service `planner-day@1`) and the drive with `commute`
    (`commute@1`); until those are installed the lines are left out.
  - Untried: Scriptable itself. It's unknown whether its widget shows, refreshes and can read the
    keychain in CarPlay with the phone locked; the owner has a test script for that.

- **Steam** (branch `claude/project-thread-6m3t39`, 2026-12-23): asked for by the owner. New module
  `steam` 1.0.0: which games friends are playing, and which wishlist games are on sale. One allowed
  host (`api.steampowered.com`), read-only. No API revision, no migration, no new dependency. The
  design system gets a `gamepad` icon.
  - Friends come from the documented `ISteamUser`. The wishlist (`IWishlistService`) and prices
    (`IStoreBrowseService`) aren't documented by Valve; their fields come from SteamDatabase's
    Protobufs. If Valve changes them, only the wishlist widget and game art are affected.
  - Steam answers 401 for a private friends list as for a wrong key: asking for the owner's own
    profile tells them apart. An empty wishlist can't be told from a private one, so it says both.
  - **Decision: Steam is asked only while a board shows a widget** (and by the core's check of the
    integration): friends once a minute, prices every half hour.
  - Names and pictures of friends can be left out for public boards; then they aren't sent at all.
  - Game art and avatars load in the browser from Steam's image servers, as Spotify's covers do.
  - Tests: unit tests, a real core in Chromium with a stand-in for Steam over https (dark, light and
    phone), and the price lookup against the real Steam store: discounts, prices, end dates and art
    were the store's own. **Not tried: friends and a filled wishlist of a real account**, which
    need a key.
- **Ford car drawing** (branch `claude/project-thread-vkqi3z`, 2026-12-23): asked for by the owner.
  `ford` 1.1.0 draws the car from above in detail and shows open doors, trunk and hood; frontend only.
  The owner's 2019 Fusion now works with 1.0.0 and reports every reading the widget shows. When Ford
  only says "driver", the left door is drawn, which is wrong for right-hand-drive cars. Checked in
  Chromium with made-up readings, light and dark.
- **Virtual machines** (branch `claude/project-thread-7deg7s`, 2026-12-23): asked for by the owner.
  New module `vms` 1.0.0: virtual machines on VMware ESXi and Proxmox VE, with Proxmox's
  containers (LXC). Three widgets, a details dialog with history, start, shut down and restart, and
  lines in Needs attention. No new API revision (it needs 8), no migration, no new dependency.
  - Proxmox's own API with an API token, over https with its certificate checked: its CA
    (`/etc/pve/pve-root-ca.pem`) goes in the integration. One request lists a whole cluster.
  - ESXi (and vCenter) through the vSphere Web Services API, SOAP: a standalone host has no other.
    `xml.ts` reads the answers instead of a dependency. A login is kept, and a refused one is tried
    again hourly at most, because ESXi locks an account after a few wrong tries. With the free ESXi
    license this API only reads, so start, shut down and restart say so.
  - **Core: a certificate given as `caCert` is now trusted itself, also when another one issued it**
    (`allowPartialTrustChain`). ESXi's own certificates are like that, and there is no CA to paste.
    Its name and dates are still checked, so the integration's address must be the certificate's name.
  - **Decision: widgets, no page.** A page's provider doesn't get integrations; that would be a new
    API revision, and three other modules are being built at the same time.
  - **Decision: the details dialog asks for confirmation itself**, naming the machine: the core's
    question can only name the integration. The name goes along with the action and the backend
    refuses when it doesn't match. There is no hard stop, only a shutdown.
  - A stopped one needs attention only when it is set to start with its server.
  - `modules/vms/src/vms.ts` has the shapes the widgets use; `connect.ts` is what a
    platform has to offer, with `proxmox.ts` and `esxi.ts` as the two sources.
    **Hyper-V isn't built**: it has no web API, so it would need an agent collector.
  - Tests: unit tests, and a real core in Chromium with a stand-in for Proxmox and VMware's
    own simulator (vcsim, as a standalone host) over https. **Not tried: a real Proxmox, ESXi or
    vCenter.** The simulator has no autostart list, questions or load; those are unit-tested only.

- **Home Assistant** (branch `claude/project-thread-z9vxyv`, 2026-12-23): asked for by the owner. New
  module `home-assistant` 1.0.0: lights by room (admins switch and dim them on the board), room
  temperatures, lists of doors, motion, alarms, batteries, power and air, and one sensor with a
  graph. Alarms and low batteries go to Needs attention. No API revision, no migration, no new
  dependency.
  - **Decision: REST, polled**, not Home Assistant's WebSocket, which modules have no way to open.
    One request answers all widgets that refresh together. Rooms come from a rendered template,
    which only an administrator's token may ask for; without it everything works, minus rooms.
  - **Decision: only lights and switches can be changed**, and by admins only. No locks, covers or
    thermostats. Switches show only when named, so nobody turns off the NAS's plug by accident.
  - Home Assistant counts every refused token as a failed sign-in and may block the address, so a
    refused one is tried again after ten minutes, and the rooms after a day.
  - Which people are home is left out on purpose.
  - Tests: unit tests, and a real core in Chromium against a real Home Assistant 2026.12.3 with its
    demo devices: reading, switching, dimming, the settings' search, a public board. **Not tried: a
    real home** with real lamps (they may answer slower), https with an own certificate.

- **UniFi recorders without UniFi Network** (branch `claude/project-thread-6mge49`, 2026-12-23): UniFi
  1.2.1. The README says where the key is made on a recorder. When the cameras can be read but
  UniFi Network gives an error other than 404, the integration is degraded instead of down, and
  offline cameras stay in Needs attention. **Not known: what a real recorder answers there.**

- **Cloudflare** (branch `claude/project-thread-qoew47`, 2026-12-23): asked for by the owner, whose
  public links depend on it. New module `cloudflare` 1.0.0: tunnels, certificates and domains of an
  account, in three widgets and in Needs attention. Read-only API token, one allowed host
  (`api.cloudflare.com`). No API revision, no migration, no new dependency.
  - **Decision: each tunnel, certificate and domain is a status of its own**, reported from the core's
    five-minute check of the integration, so an alert rule on the module works with no board open. One
    that isn't seen for 20 minutes becomes unknown.
  - **Decision: warn when a renewal is late, not when a date is near.** Cloudflare renews 30 days
    ahead; the warning comes at 15 days for certificates and 14 for domains. What nobody renews by
    itself warns at 30.
  - Spare certificates (`backup_issued`) are ignored: Cloudflare keeps expired ones around.
  - A permission the token lacks leaves out that part and says so.
  - Never sent to a board: the address a tunnel connects from, the services behind it, account ids.
  - Tests: unit tests, and a real core in Chromium with a stand-in for Cloudflare over https, built
    after the answers of a real account. **Not tried: the module with a real API token**; the
    name of the Registrar permission comes from Cloudflare's API description.
  - Not built: end dates of domains registered elsewhere (every registry has its own server).

- **Live UniFi cameras** (branch `claude/project-thread-6mge49`, 2026-12-23): asked for by the owner.
  UniFi 1.2.0 has a camera widget with live video from UniFi Protect. Module API revision 14
  (`videos`, `context.playVideo`), no migration, no new dependency. ARCHITECTURE §5.8a.
  - **Decision: the core passes the camera's own video on** (RTSPS in, MP4 pieces over a WebSocket
    out) instead of converting it with ffmpeg or adding go2rtc: no extra container, no open
    ports, hardly any processing. The price: a browser must be able to play the camera's format.
  - **Decision: no video through Cloudflare**, whose terms don't allow it on the plans below
    Enterprise: still pictures every ten seconds there.
  - **Decision: signed out, a camera stays hidden** on a public board until the widget allows it.
  - Colony turns on a camera's RTSPS stream in Protect the first time; it changes nothing else.
  - Tests: unit tests, a stand-in recorder against a real core, and Chromium with an independent
    RTSP server (gortsplib) sending ffmpeg's H.264 and H.265: about 0.3 s buffered in the browser,
    back by itself after the recorder restarts. **Not tried: a real UniFi console or camera, Safari
    and iPhones, H.265 in a browser that plays it.** Open question: whether port 7441 has the same
    certificate as the console's page, and for the same name.

- **Ford car** (branch `claude/project-thread-vkqi3z`, 2026-12-23): asked for by the owner, who has a
  2019 Fusion SE. New module `ford` 1.0.0: gas, range, mileage, tires, oil life, battery, locks and
  warning lights on a board, and low gas and the like in Needs attention. No API revision, no
  migration, no new dependency.
  - **Decision: FordConnect Query**, Ford's own read-only service for owners, not the FordPass app's
    private one, which gets accounts locked. So there is no remote start.
  - **Decision: the car's position and VIN are dropped** as an answer comes in, before anything is
    stored.
  - Ford is asked every ten minutes, also with no board open, so that Needs attention knows. Boards
    read what is kept. Ford refuses calls that follow each other closely, so there is one a minute at
    most.
  - Ford's outages answer like a refused sign-in: Colony asks for a new one only after six hours.
  - Ford's documentation needs an account there. Addresses and fields come from two open-source
    Home Assistant integrations; the names of warning lights and low-tire states are partly guesses.
  - Tests: unit tests, and a real core in Chromium with a stand-in for Ford over https, signing in
    both ways (back to Colony over https, and by pasting the address). **Not tried: Ford itself, a 2019
    Fusion.** An older car may report less; what's missing is left out.

- **Docker host widget readings** (branch `claude/project-thread-pe84yo`, 2026-12-23): the widget
  showed "[object HTMLDivElement]" for each container's CPU and memory, because it joined the
  Containers page's bars as if they were text. The texts now come from `modules/docker/src/usage.ts`,
  which both use. Docker 1.4.1.

- **README, install docs and screenshots brought up to date** (branch
  `claude/project-thread-b58719`, 2026-12-23): asked for by the owner. The README starts with the
  install and lists the modules; `INSTALL.md` has three ways to install, first steps, uninstalling
  and troubleshooting.
  - The installer told people with a release to upgrade with `docker compose pull`, which does
    nothing, as the version is pinned. It points to "Update now" now. Only its messages changed.
  - `e2e/tests/readme-shots.spec.ts` brings its own stand-in agents, so the pictures show made-up
    hosts and containers. Its icons are Simple Icons (CC0).
  - Found on the way: the Docker host widget bug fixed in the entry above.

- **Needs attention** (branch `claude/project-thread-jsad2a`, 2026-12-23): asked for by the owner,
  for the top of a start page. One widget with everything that is wrong, worst first, each line a
  link, and "All good" when nothing is. Admins hide a line for a day, until it's fixed, or always.
  - The core collects it (`core/src/hub/attention.ts`, ARCHITECTURE §5.4a) from statuses, firing
    alerts and a new module hook, `attention`. Docker 1.4.0, Host stats 1.3.0, Pulse 1.2.0, Apps
    1.3.0, Stratum 1.3.0 and UniFi 1.1.0 have the hook; Disks, UPS and Spotify show up through the
    status they report.
  - Module API revision 13 (10 to 12 belong to other open branches: merge those first, or a Colony
    says 13 without having them). No migration.
  - **Decision: a module of its own, `attention`, bundled and installed by itself** like Apps and
    Essentials, also on existing installs at the next update. It needs a permission to see
    everything, which Essentials, with its feeds and web pages, shouldn't have.
  - **Decision: modules answer when asked, instead of reporting more statuses**: a stopped
    container as a status would turn its device red and set off alert rules.
  - Broken network rules aren't in it: Stratum's API doesn't tell them.
  - Tests: core, SDK and module tests, and a real core driven in Chromium with made-up agent
    readings. Not tried with real agents, a real Stratum or a real UniFi.

- **Calendar and reminders** (branch `claude/project-thread-jxsges`, 2026-12-23): asked for by the
  owner. New module `planner` 1.0.0: a calendar page (month, week, agenda), to-dos, notes and
  reminders for each person, Google Calendar both ways, and four widgets. Builds on the Teams,
  Slack and ntfy work (its `sdk.notify({userId})`). Module API revision 12, no core migration, no
  new dependency in the core or the web.
  - **Decision (owner): Google directly, with a calendar of Colony's own.** The main calendar is
    shown; what's added in Colony goes to a separate one called "Colony". The scopes make that
    a rule on Google's side: Colony can only change calendars it made.
  - **Decision (owner): private, with an option to share.** That needed something new: actions
    with `access: 'user'`, which viewers may run on their own things (ARCHITECTURE.md §5.6).
    What a board pushes to everyone is only a change counter; each element loads its own person's
    items.
  - **Decision: a later change wins** when an item changed on both sides between two syncs (one a
    minute). Google's client secret and sign-ins are in the module's encrypted secrets.
  - Module requests to Google take turns: several boards at once went over the five a second a
    module may make, and events went missing (found while trying it).
  - `.module-page` is now as wide as the window allows also when its content is narrow.
  - Tests: unit and database tests against a stand-in for Google; by hand a real core with that
    stand-in over https: signing in, both directions, a second person, a restart with a reminder
    coming due while Colony was off. **Not tried: Google itself, a real phone.**
  - Known limits: "that morning" reminders of all-day things can't be passed on to Google's own
    reminders. The other Google calendars are read again at most once a minute.
  - Not built: adding by voice through Claude or a local AI (the owner wants to look at that
    later). `planner.add` with an API key is the way in (docs/API.md). Attaching files, and
    inviting people to events.

- **Teams, Slack and ntfy notifications** (branch `claude/project-thread-ng2iz4`, 2026-12-23):
  asked for by the owner, next to the existing Discord and email. Admin → Notifications; details
  in ARCHITECTURE.md §5.11. Module API revision 11 (10 is PR 84's), migration 0024. No new
  dependency.
  - **Decision: a channel can belong to a person**, for the calendar and reminders module:
    `sdk.notify({userId})` reaches only that person's channels and isn't logged with its text.
    Admins set those channels up; people can't add their own yet.
  - **Decision: Teams through Workflows webhooks**, the only kind Microsoft still runs.
  - ntfy topics are proposed at random: on ntfy.sh, knowing the name is enough to read one.
  - Tests: core, SDK and e2e tests; a real ntfy server (messages, links, a refused topic, a
    token); the Teams card against Microsoft's Adaptive Cards library. **Not tried: a real Teams
    or Slack webhook, ntfy.sh itself, a phone.**
  - Known limit: retries are kept in memory, so one waiting for a retry is lost at a restart.
  - Not built: Pushover, Telegram, Gotify.
- **More flavor for Watch history and RiskWatch** (branch `claude/project-thread-d6plch`,
  2026-12-23): the owner liked the RiskWatch scoreboard and asked for the same spirit elsewhere.
  Media 1.5.0 redraws Watch history as cards with posters by day; RiskWatch 1.3.0 redraws games
  and now watching with team colors, logos and scores. No module API change, no migration.
  - Now watching shows scores now, so it asks for the user's spoiler-free setting like the others.
  - Tried in a running Colony with stand-in servers and invented teams and titles. Not tried with
    a real Tracearr or RiskWatch.
- **Public address for integration links** (branch `claude/project-thread-ctdffq`, 2026-12-23):
  the owner's Watch links opened RiskWatch's LAN address. The setting for that existed
  ("Address for links", RiskWatch 1.1.0) but was hard to spot, and filling it in asked for the API
  key again. It's now "Public address (for links)" (RiskWatch 1.2.1), and `"x-colony-link": true`
  on an integration field (module API revision 10) says only the browser opens it: no key asked,
  and the module can't reach it. No migration.
  - No other module's widgets link to their service, so none got the field. App tiles already
    have both addresses ("Address" and "Check this address instead").
- **Wider settings window for board items** (branch `claude/project-thread-e5p6xf`, 2026-12-23):
  the owner found an app tile's settings one long, thin column. A widget's look ("Appearance")
  and its own settings ("Options", with the integration) now sit side by side, and short fields
  share a row; on a phone they stay one column. Sections keep the narrow window. Shared by every
  widget, so no widget changed. No API revision or migration.
  - Docker 1.3.1, found by this change's CI run: a reading that came in while a container was
    stopping hid the result of the action until the next reading.
  - Not changed: an app tile still has two icons (the card's and the app's) and an Integration
    setting. The groups now show which is which; hiding them for app tiles is the owner's call.

- **Page file instead of "Swap" on Windows** (branch `claude/project-thread-sj7b88`, 2026-12-23):
  the owner saw "Swap 100%" on a Windows device. The agent took the commit limit beyond RAM as
  swap and reserved memory as its use. It now sends the page files' real size and use
  (`EnumPageFiles`) as `pageFile`, and Host stats 1.2.2 shows that as "Page file". No API
  revision, collector version or migration.
  - **Decision: a new field, not corrected `swapTotal`/`swapUsed`**, so the module can tell an old
    agent's reading from a right one. It shows neither on a Windows host until its agent is updated.
  - Not built: a meter for reserved ("committed") memory itself, which matters when it nears its
    limit because programs then fail to get memory.

- **New widgets start with an integration** (branch `claude/project-thread-kgfovp`, 2026-12-23):
  the owner had to open the settings of each new widget before it worked. A widget that needs an
  integration is now added with one already chosen: the first (by name) of the type its manifest
  lists first. The settings change it. All in the web app; no module, API or migration change.
  - **Decision: nothing is preselected where none is a real choice**: app tiles (`"*"`, an
    optional link) and widgets with `combinesIntegrations`, which start with all of them.
  - Widgets already on a board aren't touched.

- **Cloudflare Access, LDAP and RADIUS sign-in** (branch `claude/project-thread-7v5p5l`,
  2026-12-23): asked for by the owner. Settings → Sign-in methods, with a test button; guide in
  `docs/SIGN_IN.md`. Migration 0023 (`sign_in_methods`, `user_identities`, two columns on
  `sessions`). New dependencies: `jose` (token checks) and `ldapts` (LDAP); RADIUS is ~200 lines
  of our own.
  - **Decision: outside people are linked to accounts by an admin**, never matched by name; making
    viewers by itself is a switch, off by default. Colony passwords can't be turned off.
  - **Decision: no unencrypted LDAP, and no RADIUS answers without Message-Authenticator.**
  - The Access token is checked against the team's keys and the application's AUD tag; signing in
    takes one click, so signing out of Colony means something.
  - Tests: core and web tests; a real Samba Active Directory (LDAPS, STARTTLS, nested groups) and
    a real FreeRADIUS. Not tried: a real Cloudflare Access application, Windows itself, NPS.
  - Not built: OpenID Connect, which would cover Authentik and Entra ID directly.
- **Livelier media widgets** (branch `claude/project-thread-d6plch`, 2026-12-23): the owner found
  the live ones bland. Media 1.4.0, on top of 1.3.0: Now playing, Library, Upcoming, Downloads,
  Download client and Indexers are redrawn with artwork, icons and clearer progress.
  - Module API revision 9: `encoding: 'base64'` on `sdk.http.fetch`, so a module can read a
    picture. Such requests have a rate limit of their own (10 per second, 40 at once), or a board
    of posters would starve the widgets' data. No migration.
  - **Decision: media servers' pictures come through Colony** as small copies inside the widget's
    data (at most 90 KB each, JPEG, PNG or WebP, never SVG), because their addresses need a key
    and may not be reachable from the browser. Posters of Sonarr, Radarr and Seerr still load from
    TMDB and TheTVDB. Pictures are on by default and can be turned off per widget.
  - Colors come from the theme's accent and status tokens, so custom themes keep working.
    Animations stop when the system asks for reduced motion.
  - Tried in a running Colony with stand-in servers and invented titles: dark, light, small sizes,
    phone, nothing playing. **Not tried with a real Plex, Jellyfin, Tautulli or Tracearr**: Plex's
    picture resizing and "recently added" follow common use, as Plex doesn't document them.

- **Several admins, and access per board** (branch `claude/project-thread-x93b1v`, 2026-12-23):
  asked for by the owner. Admin → Users adds admins as well as viewers and switches people between
  the two. Each board has an Access tab: everyone signed in, or only people picked, and who may
  edit it. Migration 0022 drops the one-admin index and adds `boards.restricted` (off) and
  `board_access` (empty), so existing boards, viewers and kiosks work as before.
  - **Decision: roles stay admin and viewer**, and editing is a grant per board, instead of a third
    role. Editors can't run actions, publish a board, write custom CSS or upload.
  - **Decision: a hidden board is "not found"**, and restricting hides the board only. Devices and
    module pages stay readable for every signed-in user.
  - An export says a board is restricted; an import closes a board but never opens one.
  - `colony reset-admin`: with several admins it wants a username.
  - Tests: route tests for every rule (also two admins demoting each other at once, and the live
    socket), an upgrade from main in place, both roles driven in Chromium; an e2e step for CI.
- **UniFi controllers** (branch `claude/project-thread-np74kf`, 2026-12-23): asked for by the
  owner. New module `unifi` 1.0.0, not installed by itself; it's in the marketplace. Two
  integrations, because the owner's setup isn't known: a UniFi console on the network, and UniFi
  Site Manager (every controller of a UI account through api.ui.com). Three widgets: network,
  devices, clients. Read-only, official APIs only.
  - **Decision: a module of its own**, not part of Stratum: that one shows what a Stratum server
    reads, and this needs no Stratum. It adds clients by name, internet traffic and firmware.
  - No change to the module API and no migration.
  - A console's own certificate often doesn't name its IP address. The name is still checked, so
    the README offers a DNS name, another certificate, or Site Manager.
  - Colony allows a module 5 requests a second and UniFi's cloud 100 a minute per controller:
    the module paces itself and reads device load 25 at a time.
  - Tests: module tests, and a real core driven in Chromium against a stand-in UniFi (https,
    self-signed certificate). **Not tried: a real controller or Ubiquiti's cloud.** The answers
    follow Ubiquiti's published schemas, except the client counts of controllers that Site
    Manager can't read in detail, whose field names weren't in the documentation that could be
    reached; if they differ, those counts are left out.
- **Sign-in log, session timeouts, and 2FA you can find** (branch
  `claude/project-thread-9xxbzy`, 2026-12-23): asked for by the owner, who reaches Colony through
  a Cloudflare tunnel. 2FA and passkeys existed already (Settings → Security) and sign-ins were in
  the activity log, but its page never showed the address.
  - **Admin → Sign-ins**: who, when, address, browser, method, refusals and lockouts, and who is
    signed in now, with a button to sign them out. Your own browsers are in Settings → Security.
  - **Session limits** (Settings → Security, admins): idle time and longest time.
    **Decision: both start at 30 days**, about what the cookie allowed before, so an update signs
    nobody out; the owner picks shorter ones. Only a person using the page counts as use. Public
    kiosk boards never time out.
  - **Trusted proxies from the UI**, with a warning while a proxy hides visitors' addresses.
    `COLONY_TRUST_PROXY=1` no longer believes a public address that the visitor sent in the
    header: before, anyone could choose the address they were logged and rate-limited by.
    Behind two proxies of which one has a public address, name them instead of `1`.
  - The user name in the top bar opens Settings → Security, now called "Security and 2FA".
  - No migration. New sign-in methods must go through `core/src/auth/signIn.ts`.
  - Tests: core and web tests, a new e2e spec, and a real core driven in Chromium behind a
    stand-in proxy (trust, log, warning, time-out, kiosk going on). Not tried with a real
    `cloudflared`.
- **Agents through a public address** (branch `claude/project-thread-svdwpy`, 2026-12-23): a
  Windows host on a VPN couldn't reach the LAN address. Installing through the owner's Cloudflare
  tunnel address already worked by design; a read-only check against it got the script, the
  binary, enrollment and the socket endpoint through Cloudflare (not yet a full install). Changed:
  - The Windows command and both installers say when the host can't reach Colony, and the Windows
    command runs nothing that isn't the installer.
  - The agent recognizes a sign-in page or bot check in front of Colony (it used to report
    "credential revoked"), refuses redirects to other hosts, and sends a `User-Agent`.
  - The address check asks for `/agent/install.sh` instead of `/readyz`, so an address with a
    sign-in on everything but `/agent/` counts as working.
  - The Windows CI job also installs through a proxy whose certificate Windows trusts.
- **Tracearr in the Media module** (branch `claude/project-thread-i9hx95`, 2026-12-23): asked for by
  the owner, who runs it. Media 1.3.0, on top of 1.2.0: a Tracearr integration, Tracearr in Now
  playing, and the widgets Watch history, Most watched (also with Tautulli) and Rule alerts. No module API change, no migration.
  - Uses version 1 of Tracearr's public API (`/api/v1/public`), which old and new releases have.
  - Read only: its API can stop a stream, but the module doesn't. Most watched counts
    its history (up to 1,000 plays), as the API has no rankings. Its posters load from Tracearr in
    the browser; a film icon shows when that fails.
  - Most watched ran against a real Tautulli 2.19.2 holding made-up plays. Tracearr tests follow the
    API's published types. **Not tried with a real Tracearr** (its image can't be
    downloaded in the cloud container).

- **The board switcher looks like buttons** (branch `claude/project-thread-cldlm0`, 2026-12-23):
  asked for by the owner, as it was hard to see that there are several boards to pick from. A
  "Boards" label, an outlined button with an icon for every board, and the current one in the
  accent color. Many boards wrap onto a second row; on a phone the row scrolls sideways and
  starts at the current board. Web only. Still hidden when there is just one board.
- **Quieter scrollbars in widgets and device windows** (branch `claude/project-thread-0ai1c2`,
  2026-12-23): asked for by the owner. Slim and soft, and with a mouse only visible while the
  pointer or keyboard focus is in that tile; on touch screens they stay as the browser draws them.
  Web only, for every module without a new version: the color is inherited into their shadow
  roots, the width is added by the shell (`scrollbars.ts`). Pages, dialogs and menus keep theirs.
- **Riskwatch: scoreboard cards and who is watching** (branch `claude/project-thread-qb42m2`,
  2026-12-23): the owner found the live widgets bland and asked what Riskwatch could show.
  Riskwatch 1.2.0 adds two widgets from data its API already had; the existing three are
  unchanged. No API revision, no migration, no change to Riskwatch.
  - Logos load in the browser, only from ESPN's and TheSportsDB's hosts: any other host could be
    the IPTV provider's, which Riskwatch never lets a browser contact.
  - Viewers' IP addresses are dropped in the backend. Names show by default, like Media's Now
    playing, with an option to hide them.
  - Tests: the module's tests; both widgets' backends against a real Riskwatch (b7dca22) holding
    made-up games and three viewers of a test stream; the result drawn in Chromium, dark and
    light. Not tried: real ESPN logos (blocked where it was built), a RedZone channel or a
    transcoded one being watched, the owner's own server.

- **Spotify on a board** (branch `claude/project-thread-bkuf1v`, 2026-12-23): asked for by the
  owner. New module `spotify` 1.0.0, named "Player for Spotify" because Spotify's design rules
  don't allow an app called Spotify. One account: live track with cover, progress and playback
  buttons, and a menu with up next, recent tracks, playlists and devices. Not installed by
  itself; it's in the marketplace. No module API revision, no migration.
  - **Decision: PKCE with the owner's own Spotify app**, so Colony holds no client secret.
    Spotify returns only to https or loopback addresses: with https (or 127.0.0.1) the account
    page finishes by itself, otherwise the owner pastes the address the browser ended up on.
  - **Decision: ask every 10 s while playing, 30 s while quiet, only while a board is open.**
    Spotify's quota per developer account isn't published; after a 429 the module waits as long
    as Spotify says and the widget shows until when.
  - Spotify ends each sign-in after six months; the module reminds a week before.
  - Shell: a widget element with the attribute `data-bleed` fills its card to the edges, and
    there's a `music` icon.
  - Tests: module tests, and a real core with a stand-in for Spotify's servers, driven in
    Chromium. **Not tried with Spotify itself**: the build environment can't reach it. Whether
    Spotify's image server lets a page read the cover's color is unknown too; without it the
    card keeps its normal background.

- **Media widgets like Homarr's** (branch `claude/project-thread-o3q6fa`, 2026-12-23): asked for
  by the owner with a picture of their Homarr board. Media 1.2.0: Missing and queued, Release
  calendar and Download client (qBittorrent, new) are added; Requests and Indexers are redrawn,
  with posters and "Test all".
  - Module API revision 8: `combinesIntegrations` on a widget (none chosen = all it accepts, as
    `ctx.integrations`). No migration.
  - Posters load in the browser from TMDB and TheTVDB, as app icons may; an option turns them
    off, and then the addresses aren't sent to the browser at all.
  - The module paces its requests: a board of these widgets went over the core's 5 per second.
  - A refused qBittorrent password isn't retried for 15 minutes, or qBittorrent blocks Colony.
  - Tried in a running Colony with real qBittorrent 5.3.1, Prowlarr 3.2.1, Sonarr 4.0.20,
    Radarr 7.0.3 and Seerr 3.5.2, holding a few made-up entries. Not tried: Seerr's titles and
    posters from TMDB (no access there), torrents that really download, qBittorrent before 5.2.
  - Not done: approving requests and pausing downloads from the board.

- **Ask your own AI from a board** (branch `claude/project-thread-idfdfu`, 2026-12-23): the owner
  plans a local model server, probably Ollama, and wants a box to query it. New module `local-ai`
  1.0.0: integrations for Ollama and for OpenAI-compatible servers (so the choice of software
  stays open), and the Ask AI widget. Not installed by itself; it's in the marketplace.
  - Module API revision 7: `sdk.http.stream`, `context.load` for widgets
    (`GET /widget-items/:board/:item/data`), `ctx.integration` in actions, and the action fields
    `hidden` and `logParams`. No migration.
  - **Decision: chats are kept in the module's memory only**, per user and widget, and a question
    isn't in the actions log. Only admins can ask, as asking is an action.
  - The browser asks for the growing answer twice a second instead of a push channel: a widget's
    pushed data goes to everyone on the board.
  - Tests: module, core and sandbox tests; a real core with Ollama 0.40.25 and llama.cpp's server
    (as shipped with it) running a 360M model on a CPU, driven in Chromium. Not tried: LM Studio,
    vLLM, LocalAI, a real reasoning model, a GPU, https, the owner's own server.

- **Adding an integration starts from cards** (branch `claude/project-thread-h5nody`,
  2026-12-23): asked for by the owner, after Homarr's "New integration". A searchable card per
  service with its logo, the widgets that can use it and how many are connected, down or not
  checked; picking one opens its form. The list of existing integrations is unchanged. Logos of
  the official modules' services are mapped in `IntegrationPicker.tsx` and come through the icon
  library (cached by Colony); a module's own integration type can name one in its manifest's
  `icon` (`di:<name>.svg`), and a glyph shows when there is none or the library can't be reached.

- **A Boards page with a miniature of each board** (branch `claude/project-thread-e3w3e4`,
  2026-12-23): asked for by the owner, after Homarr's "Your boards". `/boards`, in the top bar
  and the search: a card per board with its tiles in place and their icons, who can see it
  (signed-in people, or anyone for a public kiosk board), the default badge, and for admins a
  menu (settings, make default, duplicate, delete) and New board.
  - Web only: no API change, no migration. A preview loads the board itself, from the same
    query cache as the board page. It shows the desktop layout; boards over 14 rows are cut off.
  - Not taken over from Homarr: board owners and a separate mobile board, which Colony doesn't
    have (each board has its own phone layout instead).
  - Tests: the layout function, and the page driven in Chromium against a mocked API; an e2e
    step for CI.

- **Four more Stratum widgets** (branch `claude/project-thread-10josq`, 2026-12-23): asked for by
  the owner. Stratum 1.2.0 adds Switch ports, Wi-Fi, Recently restarted and Firmware and
  inventory, all from the read API as it is: `/summary`, and `/devices/{id}` for the ports.
  - Stratum drops ports, model, release and clients of a device whose last poll failed, so the
    widgets say it can't be read. The port counts last seen are kept in kv
    (`switches:<integration id>`), for the Switch lookup and so Switch ports without a choice
    doesn't jump to another switch when its own goes down.
  - No API revision or migration. Not tried with a real Stratum: tests use answers written from
    its `main` (5daa2fa).
  - Would need additions to Stratum's read API: open issues, internet quality, UPS, VPN tunnels,
    top talkers, CVEs and IP addresses.

- **Hovering an app shows its address** (branch `claude/project-thread-9jmi5c`, 2026-12-23):
  asked for by the owner. Apps 1.2.0, the browser's own tooltip like the rest of Colony. It is
  the address the tile opens, not "Check this address instead", and leaves out a user name or
  password in it. The status dot keeps its own tooltip.

- **Pulse says whose DNS failed** (branch `claude/project-thread-2vvjfr`, 2026-12-23; Pulse
  1.1.1): the owner saw working sites as "Host not found". Their local DNS server had its own
  zone for the domain without those names, so the Colony server couldn't look them up while a
  browser elsewhere could. The reason now names the Colony server's DNS, and a new monitor
  whose first check failed says why. A failed lookup still counts as down.

- **Hosts fold on the Containers page** (branch `claude/project-thread-cohauf`, 2026-12-23):
  asked for by the owner. Docker 1.3.0, the same behaviour as the module lists: remembered per
  browser, "Collapse all", problems still shown in a folded heading, and a filter opens all.

- **Windows on a device's page can be arranged, and empty ones stay away** (branch
  `claude/project-thread-cohauf`, 2026-12-23): the owner saw Disks, Containers and UPS on a
  Windows machine that has none of them, and wanted to move and resize windows, and long
  device names on one row in the list.
  - A module says `empty: true` in a device section's data (module API revision 6) and the page
    leaves that section out. Docker: no Docker there. UPS: only on the device that reads one and
    those it powers. Disks: nothing read, or a Windows machine without a drive to show (one that
    reports drive health still gets it). Host stats and Speed test: no agent. A module that
    doesn't answer within 1.5 s doesn't hold up the page.
  - **Arrange windows** (admins): drag by the heading, resize by the edges, hide, show again,
    reset; arrow keys on the grip do the same. Migration 0021 adds `devices.layout`.
    **Decision: one layout per device, the same for everyone**, since machines differ in what
    they have. On narrow screens the windows are stacked in the saved order.
  - The Devices list uses up to 1800 px and never wraps a row.
  - Tests: layout functions, the route, each module's `empty`, and the pages driven in Chromium
    against the fake core. Not tried with a real Windows agent.

- **UPSes are added in Colony** (branch `claude/project-thread-gph6t0`, 2026-12-22, for after
  v1.0.0, on top of "Agent features turned on from Colony"): the owner expected to need UPS
  reading on one jump host, not a switch on every host.
  - UPS 1.1.0 has a page (**UPS** in the menu): add a UPS, choose the one device that reads it,
    NUT or apcupsd, an address if that runs elsewhere, the UPS's name on a NUT server with
    several, and the devices it powers, which outage alerts then name. One device can read 16.
  - **Decision (owner): the chosen host doesn't have to be prepared, and can refuse**
    (`--ups off`). `--ups on` still works as before and shows what it finds without adding it.
  - New in the module API (revision 5): `sdk.agents.setTargets`, `AgentInfo.targets`. The `ups`
    collector is version 2 (targets, all read at once, a failure per UPS). No protocol bump,
    no migration: the module keeps the UPSes in kv and hands the list to the core at start.
  - An added UPS keeps its id, history and status subject (`ups:<id>`) when another device
    takes over reading it. Its metrics carry only the tag `ups`, and no device.
  - The module asks for two more permissions (`actions`, `devices: read`), so its update waits
    for approval.
  - Security: a taken-over Colony can make agents that don't refuse connect to addresses they
    can reach (docs/AGENT.md says what it could learn).
  - Tests: agent (targets, several on one server, refusals, bad input), core unit tests (config
    sent, refused, older agents), module (17), and the page driven in Chromium against the fake
    core. **Still never read a real upsd, apcupsd or UPS.** A UPS's own network card isn't
    supported; NUT reads most of them.

- **Device graphs and container details** (branch `claude/project-thread-cohauf`, 2026-12-22,
  for after v1.0.0): the owner couldn't tell what the System graphs were for, and wanted them
  larger and scaled to the total. Host stats 1.2.0: full width, one graph each for CPU,
  memory, disk and network, each with a sentence; the axis ends at the host's total (network
  has none). Docker 1.2.0: selecting a container opens its details, with history kept as
  `container.*` metrics once a minute. The agent's docker collector also reports network and
  block I/O rates, networks, restart policy and CPU count (additive, no protocol bump; never
  a container's environment). Module API revision 4: `context.load(params)` with
  `ctx.params`, and `deviceSections[].wide`. `<colony-chart>` data gained `max`, `zero`,
  `format`, `binary` and a series `fill`.
- **Agent features turned on from Colony** (branch `claude/project-thread-nfghvj`, 2026-12-22,
  for after v1.0.0, on top of the speed test schedule): the owner didn't want to run a command
  on every host.
  - **Decision (owner): Colony may turn these on, and a host can refuse.** This replaces
    "Colony still can't switch these on" below. Disks are read while the Disks module is
    installed; the speed test has its switch on the device's page, off by default. UPS stays
    off: only one host usually has one, and its redesign is separate work.
  - The host's settings are now `on`, `off` (a lock) or `auto` (default), for speedtest, ups
    and disks. On a domain controller `auto` counts as `off`. Older agents didn't save an
    `off`, so it can't be told apart from never set: it becomes `auto` on update.
  - Hello: an `optIn` entry has `version` (left to Colony) or `locked`. What is left to Colony
    isn't in `collectors`, so an older core (after a rollback) doesn't start it. No protocol
    bump; older agents keep needing the command, and the panel says to update them.
  - Fixed: installing an agent again dropped its speedtest, ups and disks settings.
  - Disks 1.0.2 and Speed test 1.0.3: hints point to the device's page, not to a command.
  - Tests: agent (policy, reinstall, hello, empty disks reading) and core unit tests. Not run
    against a real agent or seen in a browser.

- **Speed test schedule** (branch `claude/project-thread-4lrhk9`, 2026-12-22, for after
  v1.0.0): the owner wanted to choose when speed tests run and to switch them off per host.
  On the device page, "What this agent reads" → Internet speed now has Pause/Resume and
  "Change schedule": every N hours (default 3, as before) or set times of day in Colony's
  time zone, at least an hour apart. `PUT /api/v1/agents/:id/speedtest`, admins only.
  - The core decides when a run is due (`core/src/agents/speedtest.ts`) and lists `speedtest`
    in the agent's config only then, so agents already installed follow it without an update.
    The last run's time is stored (`agents.speedtest_at`): restarts and reconnects no longer
    start an extra run.
  - Tests: core unit tests (schedule, time zones, the config sent to a connected agent) and a
    route test; web tests for the time helpers. Not run against a real agent.
- **Disks says what is missing** (2026-12-22, for after v1.0.0): turning `disks` on without
  smartmontools now says so on the host, and the error in Colony names the install command.
  Disks 1.0.1 lists a virtual machine's disks as virtual instead of judging them. They are
  recognised by the model the hypervisor gives them, in the module, so it works with agents
  that are already installed. The reading on a VMware disk hasn't been tried with root.
- **Pulse checks more than web addresses** (branch `claude/project-thread-2cdzxo`,
  2026-12-22; Pulse 1.1.0): ping (ICMP), TCP ports and DNS. The owner asked for "more ways to
  ping things"; which ones was our choice.
  - `sdk.checks.watch` (API revision 3) takes any address `parseCheckUrl` reads; the kind is the
    scheme, so `core.checks` and stored monitors needed no migration. `sdk.checks.http`
    stays web-only. No new permission: a web check already told a module whether a port
    answers. The permission's text now names all four.
  - **Decision: ping runs the image's busybox `ping`**, because Node has no ICMP and a native
    package would be a dependency for one socket. It needs no capability or root: Docker opens
    `net.ipv4.ping_group_range` in containers. Only an IP address the core resolved reaches the
    command line. This replaces the 2026-12-18 view that ICMP needs privileges a container
    shouldn't have; app tiles still show the TCP connect time.
  - A check Colony can't do is `unknown` with a reason and counts neither way.
  - Not done: UDP, keyword and certificate-expiry checks; comparing a DNS answer.
- **A roomier widget picker** (branch `claude/project-thread-9s9yq2`, 2026-12-22): the board's
  Add dialog is wider, with one folding group per module (name, what it's for, how many
  widgets; remembered per browser) and a card per widget with its own icon, a size menu and
  Add. A search looks inside folded groups. More than three modules start folded. `GET
/widgets` now also gives `moduleName` and `moduleDescription`. The icons are a list in the
  web app (`web/src/app/board/widgetIcons.ts`), not a manifest field: a field would need a new
  module API revision and a release of every module. A new official module adds its glyphs
  there; others get a generic one.
- **Module lists collapse** (branch `claude/project-thread-nan8wg`, 2026-12-22, for after
  v1.0.0): Admin → Marketplace is grouped into updates, not installed and installed; Admin →
  Modules into needs attention, enabled and disabled. Groups collapse one by one or all at
  once, remembered per browser. A collapsed group still says how many modules it holds and
  whether any has a problem or an update, and a marketplace search opens every group.

- **Release preparation for v1.0.0** (2026-12-22): the release workflow checks the agent
  signing key, and that its public half is committed, before any job publishes (it used to
  stop only the core image, after the agent image and draft release could already be out).
  Notes come from `docs/releases/<tag>.md` when there is one. New `release-rehearsal.yml`
  runs the release builds without publishing on pull requests that touch them. The steps are
  in `docs/V1_CHECKLIST.md` ("Releasing v1.0.0"). The signing key exists
  (`release-2026.pem`) and `v1.0.0` is tagged. **Maintainer to do:** making the three images public if GitHub creates them private, publishing the draft.

- **No module can skip certificate checks** (branch `remove-insecure-tls`, 2026-12-22):
  `insecureTls` is gone from `sdk.http.fetch` (API revision 2). `colonyApi: 1` is otherwise
  only added to; this is a deliberate exception, for the owner's rule, made before the first
  release and before anyone else publishes modules. A module that still passes it gets the
  normal check and an error naming `caCert`. The up/down checks (`sdk.checks`, app tiles) still
  don't verify TLS: they send no credentials and read nothing.

- **Media verifies certificates** (branch `media-ca-cert`, 2026-12-22): Media 1.0.0 had
  "Accept a self-signed certificate" (`insecureTls`), against the owner's rule that nothing
  skips verification. Media 1.1.0 replaces it with a certificate to trust (`caCert`, as in
  Stratum). An integration that had it ticked fails with what to do until the certificate is
  pasted.

- **Module marketplace, part 2: the page** (branch `marketplace-page`, 2026-12-22): Admin →
  Marketplace lists every module with updates first, a search, and a dialog with permissions,
  what's new since the installed version and what's missing; the nav shows how many updates
  there are. Admin → Modules keeps the installed ones and the zip upload. Installing approves
  the permissions shown, and only those. A build from a clone has no version, so modules state
  the module API revision they need (`requires.apiRevision`, `API_REVISION` = 1 now); Colony
  offers the newest version that fits. Checked end to end with a signed HTTPS marketplace.
- **Module marketplace, part 1: signed publishing** (branch `marketplace-signed-registry`,
  2026-12-22): the owner wants modules to live on GitHub and be installed from a marketplace.
  Decided: official modules only, code stays in this repository, the current modules still
  ship in the image. Modules merged to `main` are packed and published to the `marketplace`
  branch with a signed catalog (ARCHITECTURE §6.1); Colony refuses anything unsigned,
  changed, older than what it has seen, or not matching the signed checksum.
  `COLONY_REGISTRY_URL` used to accept an unsigned list: no longer. First start no longer
  waits for the network. Admin → Modules says how the marketplace is doing.
  **Maintainer to do:** run `deploy/marketplace-signing-key.sh` and commit the public key;
  nothing is published before that.

- **"Update to Build n" did nothing** (2026-12-22): an agent from an unsigned build has no
  key to check a signature with, refused the offer ("rejected"), and the page showed neither
  that nor stopped offering. Now `updateBlocked: 'reinstall'` for an unnumbered clone build
  (`0.0.0-dev`) and for an agent that refused the current build: no offer, no button, and
  the list and the device page say to reinstall it once. Refusals are shown like failures.

- **One place per host** (branch `claude/eager-archimedes-mq7blr`, 2026-12-22): agents and
  devices had drifted into two lists with two names and two sets of buttons, and nothing
  showed which opt-in collectors a host had on.
  - **One name.** An agent that belongs to a device is called by the device's name everywhere
    (`AgentService.view`, so also `sdk.agents.list()`); renaming such an agent through the API
    renames the device. The agent's own name is only used while it has no device.
  - **The device page runs the host**: its Agent card now has Update, "Reinstall or change
    options" and Revoke. Admin → Agents stays as the fleet list (state, version, what each
    reads, what is waiting on the host) and links to the devices; Rename there is only for an
    agent without a device.
  - **"What this agent reads"** on the device page (`web/src/app/devices/AgentReads.tsx`,
    from `AgentView.reads`): every collector as on / available / off on the host / agent too
    old / not available, the modules that use it, the last reading and its error, and for
    the ones that are off the exact command (or `-e COLONY_X=1` for the Docker agent).
  - The agent's hello gained an optional `optIn` list (speedtest, ups, disks and whether
    each is on). No protocol bump: older agents don't send it, and Colony then says it can't
    be sure the command exists there. The last sample per collector is kept in memory per
    connection only, so it is empty after a restart or while the agent is offline.
  - **Decision: Colony still can't switch these on.** The panel only shows the command. A
    compromised Colony must not be able to make a host read more than its admin allowed.
  - Not done: checkboxes for these in the install dialog; "update all agents".
  - Tests: core `service.test.ts` (states, Docker, older agent, last error), web
    `AgentReads.test.ts`. The panel was rendered in Chromium with made-up data; the device
    page itself was not opened in a running Colony.

- **Agent versions on screen** (2026-12-22): every agent built from a clone used to read
  "Built from a clone", which says nothing about whether it is current. Numbered builds
  (`0.0.0-dev.<n>`) now read "Build n", also on the Update button; a plain `0.0.0-dev`
  reads "Unnumbered build" with a hint that it can't update itself and needs one reinstall.

- **Disks module** (branch `claude/eager-archimedes-mq7blr`, 2026-12-22): drive health
  (SMART), ZFS pools and Linux RAID, with warnings before a drive dies.
  - New agent collector `disks` (`agent/internal/collectors/disks.go`), opt-in on the host
    like `ups` (`colony-agent settings --disks on`, `COLONY_DISKS=1`), every 5 minutes.
  - **Decision: the agent runs `smartctl`** (smartmontools ≥ 7, JSON) instead of talking to
    drives itself. Raw ATA/NVMe pass-through would have been Linux-only, blind to USB
    bridges, SAS and RAID controllers, and untestable here against real hardware; smartctl
    covers Linux, FreeBSD and Windows and every drive type. It is the first collector that
    runs a program, so it is held tight: two fixed programs (`smartctl`, `zpool`) looked up
    in the system folders, fixed arguments, device names and types from smartctl's own scan
    matched against a pattern before they go back on a command line, output capped, a
    timeout per run, read-only flags only. Nothing from Colony reaches a command line, so
    this is not "a way to run commands on agents". Linux RAID is read from `/proc/mdstat`.
  - `-n standby,255`: a spun-down drive is not woken; it keeps its last reading.
  - Module `modules/disks`: one kv entry per host; a verdict per drive (`judge` in
    `src/drives.ts`): failing = SMART verdict or NVMe critical warning; warning = bad
    sectors, media errors, low spare, ≥ 90% wear, or hot (limits are settings, with 3 °C of
    slack on the way down so it doesn't flap). News only on a change of verdict or when the
    bad-sector count grows. Drives are keyed by serial (device names move between boots); a
    standby or unreadable reading is matched by device name instead.
  - A drive that disappears is reported (`drive.removed`), but only when other drives were
    read in the same sample: an empty list is more likely smartctl failing.
  - Known limits (in the module README): SATA SSD wear is vendor-specific; ZFS shows health
    and space only; a pool that `zpool` stops listing is dropped without news; removed
    drives and pools leave their status as `unknown` (statuses can't be deleted).
  - Tests: collector against fake programs and a real script (argument list, standby, old
    smartctl, unreadable drive, mdstat cases); module 12 tests. Widgets rendered in Chromium
    with made-up data. **Not tested against a real drive, smartctl, zpool or md array.**

- **Stratum: several organizations** (branch `stratum-organizations`, 2026-12-22): the owner
  wants one integration to see every organization and each widget to pick one. Stratum's
  tokens each read one organization (checked in its `main`: no platform-wide token, no
  organization parameter), and the owner chose several tokens in one integration over
  waiting for Stratum to add such a token. Stratum 1.1.0: the token field takes several
  tokens; Colony asks each which organization it reads (cached 5 min), merges devices
  (keyed by organization and id, so a site token and its organization's token count a device
  once), filters by the widget's Organization and Site, and keeps showing the rest with a
  warning when one token fails. Widget settings lookups get no integration, so the
  Organization lookup lists what widgets last found, kept in kv per integration.
- **Stratum module** (branch `stratum-module`, 2026-12-22): Stratum's read-only API reached
  its `main` (it was only on `codex/one-command` before). Stratum 1.0.0 has one integration
  type (address, `stm_` token as a secret, optional certificate to trust) and three widgets
  bound to it: Network (counts, with each device counted once by its worst problem, and the
  problem list), Network devices (status, uptime, ports or APs/clients, model) and Network
  sites. Widgets of one integration share one `/summary` request for 10 s. The test
  connection names the token's scope. Modules can't create devices, so Stratum's devices
  don't join Colony's Devices list (yet).
- **`caCert` for module requests**: `sdk.http.fetch(url, { caCert })` trusts the given PEM
  certificates on top of Node's usual CAs, for the approved hosts only. The certificate and
  its name are still checked, so a homelab CA (Caddy's `tls internal` root) or a self-signed
  certificate works without `insecureTls`. The owner's rule is that nothing skips
  verification: Stratum has no such option. `createSelfSigned` takes optional DNS names
  (subjectAltName) for the tests; the agent certificate is unchanged.

- **Agents of a build from a clone update themselves** (branch
  `claude/eager-archimedes-mq7blr`, 2026-12-21). The maintainer runs `--build` installs and
  asked for remote agent updates without the release-key ceremony (option B of two; A was
  the release key).
  - Each such install gets its own Ed25519 key, `agent-signing.key` in the install folder
    (0600, owned like the folder). `updater/src/agentKey.ts` creates it; `install.sh --build`
    runs the updater image once (`agent-key`) for that, so there is one implementation and
    the host still needs only Docker. The build gets it as the BuildKit secret that release
    builds already use; `build-agents.sh` compiles its public half in (`colony-sign
-pubkey` → `keys/local-install.pem`, git-ignored, refused with `COLONY_REQUIRE_SIGNED=1`).
  - **Why this is acceptable:** the core still never sees a signing key (it doesn't mount
    the install folder), so taking over the Colony application still can't push a binary.
    What changed: root on the Colony host now can, for agents with self-update on. Said so
    in docs/AGENT.md; the maintainer chose it knowingly.
  - Agent builds are numbered `0.0.0-dev.<commits that changed agent/ or build-agents.sh>`
    (`--full-history`, so it never goes down along `main`). Both sides already compare
    pre-release versions that way. It only moves when the agent changed, so the Docker layer
    with the five builds stays cached and agents aren't restarted by every Colony update.
    `COLONY_AGENT_KEY_ID` (hash of the public key) is a build argument only so that a new
    key rebuilds that layer.
  - Not signed (Colony still builds): no git, no key to be had. Logged / warned.
  - Known: agents from before (`0.0.0-dev`, no key) report `rejected` until reinstalled
    once; an install's first "Update now" after this lands still runs the old updater, so
    signing starts with the second one or with `install.sh --build`.
  - Tests: updater (key, build number against real git, build options), Go (`-pubkey`,
    version order), and both CI installer tests now check the signatures and the build
    number end to end. Checked here by hand: a key made by the updater signs real builds
    through `build-agents.sh` and they verify. Not run here: anything with Docker.
- **UPS module** (branch `claude/eager-archimedes-mq7blr`, 2026-12-21), the last of the four
  picked modules (Speed test #34, Pulse #35 and Media #37 are merged).
  - NUT and apcupsd speak their own TCP protocols, which a module's sandbox can't (HTTP
    only), so the reading is a new agent collector, `ups`
    (`agent/internal/collectors/ups.go`). The maintainer didn't say which daemon they run,
    so it reads both, whichever answers.
  - **Opt-in on the host** like the speed test (`colony-agent settings --ups on`,
    `COLONY_UPS=1`; `COLONY_UPS_NUT` / `COLONY_UPS_APCUPSD` for another `host:port`): an
    agent shouldn't probe local ports nobody asked it to. Read-only by design: no login, no
    `SET`, no instant commands; UPS names are checked before they go on the wire; answers
    are capped (lines, fields, 16 units) and each daemon gets 4 seconds.
  - The core samples it every 30 s (`COLLECTOR_INTERVAL_SEC`).
  - Module `modules/ups` 1.0.0 (bundled as optional): last reading per UPS in kv (written on
    a change of state, else at most every 5 minutes), metrics `ups.charge|load|runtime|
input_v|power|on_mains`, status `ups:<agent>:<name>`, events `power.lost`,
    `battery.depleted`, `power.restored`, notifications (setting, default on), widgets _UPS_
    and _UPS history_, a device section. A UPS first seen already on battery is news; an
    `unknown` reading mid-outage doesn't end the outage.
  - Known: tested against stand-in daemons written from the two protocols' documentation,
    **never against a real upsd, apcupsd or UPS**; no install-command flag or wizard checkbox;
    Colony does not shut hosts down (upsmon/apcupsd do). Module text is English.
- **Media module** (branch `claude/eager-archimedes-mq7blr`, 2026-12-21), the third of the
  four picked modules (Speed test PR #34 and Pulse PR #35 are merged; UPS remains).
  - Seven integration types, as the maintainer asked ("include the other platforms too"):
    Plex, Jellyfin, Tautulli, Sonarr, Radarr, Prowlarr, Overseerr (Jellyseerr has the same
    API). Six widgets, each bound to one integration: Now playing, Library, Upcoming,
    Downloads, Requests, Indexers.
  - No core or SDK change. Network is `"integration"` only, so a key is only ever sent to
    its own integration's host. Read-only on purpose: no actions in this version.
  - `src/clients.ts` has one small client per service and turns each answer into a common
    shape (a stream looks the same from Plex, Jellyfin or Tautulli). Answers are read
    defensively. Nothing is stored; two in-memory caches (Plex library counts for 10
    minutes, Overseerr titles by TMDB id).
  - Keys: Plex `X-Plex-Token` header, Jellyfin `Authorization: MediaBrowser Token="…"`, the
    *arr apps and Overseerr `X-Api-Key`, Tautulli the `apikey` parameter (the header needs
    Tautulli 2.18+). Error messages never include the URL's query.
  - "Test connection" asks the server who it is and refuses an address that is another
    *arr app. Now playing can leave user names out (done in the backend, so a public board
    never receives them).
  - API shapes were checked against each project's documentation (Context7), and tested
    against stand-in answers only: **never run against real servers**. The widgets were
    rendered in a browser with the mock fixtures. Module text is English.
- **Pulse module** (uptime monitoring; branch `claude/eager-archimedes-mq7blr`, 2026-12-21),
  the second of the four picked modules (Speed test is merged, PR #34; Media and UPS remain).
  - No core, SDK or agent change: it is built on `sdk.checks` (the core's HTTP checks, the
    same ones Apps tiles use). So it is HTTP(S) only; ICMP ping and bare TCP checks would
    need a new core check kind and were left out (the maintainer was asked, no answer yet).
  - A 30 s schedule reads the check results; each new one (told apart by `checkedAt`) goes
    into metrics (`pulse.up` 1/0, `pulse.response_ms`, tagged `monitor`). Uptime is the mean
    of `pulse.up` (5 m data for 24 h, hourly for 7/30 d), cached for 5 minutes per monitor.
  - Down after N failed checks in a row (setting, default 2); the outage counts from the
    first failed check. A change sets the status of `pulse:<id>`, publishes `monitor.down` /
    `monitor.recovered`, keeps an incident (kv, latest 200) and notifies (`sdk.notify`,
    setting, default on: an uptime monitor that says nothing until someone writes an alert
    rule isn't one; turn it off to use rules instead).
  - Monitors live in kv and are managed with actions (`pulse.add|update|remove`) from the
    Pulse page, because settings forms can't edit a list of objects. Ids are slugs of the
    first name and never change (metrics and status hang off them).
  - Bundled as an optional module (Dockerfile, `bundle-modules.mjs`, release workflow).
  - Known: a removed monitor's status subject stays as `unknown` (the SDK has no way to
    clear one). The page and widgets were rendered in a browser against the design system
    with made-up data, not inside a running Colony. Module text is English.
- **Speed test module** (branch `claude/eager-archimedes-mq7blr`, 2026-12-21), the first of
  four modules the maintainer picked (then Pulse/uptime, Media, UPS).
  - Measured by the agent, not the module: a module's sandbox only has `sdk.http.fetch`
    (5 MB answers, timed through IPC), which can't measure a fast line. New agent collector
    `speedtest` (`agent/internal/collectors/speedtest.go`): ping/jitter, then download and
    upload on four connections, each half capped at 8 s or 250 MB / 100 MB.
  - **Opt-in on the host** (`colony-agent settings --speedtest on`, `COLONY_SPEEDTEST=1` for
    the Docker agent): every run moves real data, so Colony can't turn it on. The collector
    is only advertised where it is on. No install-command flag or wizard checkbox yet.
  - The core samples it every three hours (`COLLECTOR_INTERVAL_SEC`; fixed for now, not a
    setting). The collector repeats a run under 30 minutes old instead of measuring again
    (the agent collects on every reconnect); the module tells runs apart by `measuredAt`.
  - Module `modules/speedtest` 1.0.0 (bundled as optional): last run per host in kv, every
    run as `speedtest.down|up|ping|jitter` metrics (tagged with the agent), widgets _Speed
    test_ and _Speed test history_, a device section. No tables.
  - The fake core's `metrics.query` now honours `tags`, like the core.
  - Known: tested against a local stand-in server only (the build machine can't reach
    `speed.cloudflare.com`); never run on a real line or seen in a browser. Module text is
    English (no module translations yet).
- **Docker actions on the device page** (PR #20, merged): admins get Start/Stop/Restart there
  too, not only in the widget.
- **Admin pages from modules** (PR #21, branch `admin-module-pages`): module pages marked
  `admin` + `nav` (Apps' "Add apps") moved from the top bar to Admin → "From modules".
- **App icons from the site** (PR #22, branch `app-icons-from-site`): `POST
/api/v1/icons/from-site` finds a site's icon (apple-touch-icon, `<link rel=icon>`,
  `/favicon.ico`, ICO incl. bitmap entries → PNG) through the same SSRF guard as modules;
  the icon field fetches it by itself for a new tile. Apps 1.1.0.
- **Update now for builds from a clone** (branch `update-from-source`): the updater gets a
  second procedure: fetch `main` into the clone, fast-forward, build, switch, health check,
  rollback (image + clone + backup). The core offers it for clean `main` builds that are
  behind and not ahead, checks GitHub again on click so it takes the newest `main`, and
  passes the saved GitHub token for the fetch (never stored by the updater). `install.sh
--build` turns the updater on (rerun once on older installs: it appends to `.env` and
  replaces `docker-compose.yml`, keeping a `.bak`). CI: `deploy/test-update-source.sh`
  (throwaway git repo via `url.*.insteadOf`, fake compare API): update, refusal with local
  changes, rollback of a commit that never starts. Decided: follow `main` (maintainer:
  "Ideally every update will pull the latest version published to main"), not releases.
- **Host stats** (branch `host-stats`): a new agent collector `system` (CPU %, CPUs, load,
  memory, swap, disks, network rates, uptime) for Linux (`/proc`), Windows (Win32 calls via
  `golang.org/x/sys`, no WMI or PowerShell) and FreeBSD (sysctl; no network or load yet),
  sampled every 15 s. A new optional module **Host stats** (`modules/hosts`, 1.0.0) shows it
  Beszel-style: a Hosts page (bars per host), Hosts and Host widgets, and a System section on
  device pages with 24-hour charts (a metric point a minute per host). Docker 1.1.0 draws
  container CPU and memory as bars. Decisions: CPU is the busy share of all CPU time since
  the previous reading (no reading on the first sample); the Docker agent image reports only
  `/` and its own network namespace unless run with `--network host`; per-container disk
  usage isn't collected (Docker's `size=true` is too slow to run every 15 s).

- **Fixes after the first Update now** (branch `fixes-after-update`):
  - Module warnings about agent collectors now appear only while no connected agent has a
    fitting version (they used to show always).
  - App icons: a site that sends Colony to a sign-in page on another domain (Cloudflare
    Access, SSO) is reported as such instead of its sign-in page's icon being used; then the
    icon library's icon named exactly like the app (or the address's first label) is used.
    Images by URL load in the browser, so a URL behind Cloudflare Access breaks there too
    (its cookie isn't sent for images on another site).
  - The settings glyph is a gear (it read as a sun). Untitled cards (search bar) get their
    edit tools in a row of their own while editing instead of over the content.
  - **Update history** (Admin → Updates; `GET /api/v1/updates/history`): every update, who
    (admin, or "on the host"), when, from → to, result. Colony now remembers the build it ran
    (`_runningBuild`) and records any change at start, by commit for builds from a clone
    (they all say 0.0.0-dev, so upgrades by install.sh used to go unrecorded).

- **Updater kept its install folder after refreshing itself** (branch `updater-install-path`):
  on installs whose `.env` predates `COLONY_INSTALL_DIR`, the updater has the install
  folder at `/install`; when it recreated itself after an update, `docker compose` resolved
  its `.` mount from that in-container path, so the new updater got an empty `/install`
  from the host and crash-looped (the update itself had worked). Now the refresh container
  mounts the folder at its host path and passes it as `COLONY_INSTALL_DIR`, `install.sh`
  writes `COLONY_INSTALL_DIR` on upgrades, the CI test runs Update now on such an old-style
  install, and Admin → Updates warns when the updater stops answering during an update.

- **Host stats, round two** (branch `host-stats-more`, on top of `host-stats`): FreeBSD
  reports load (`vm.loadavg`), every local disk (`getfsstat`) and network (the interface MIB,
  trusted only when `if_data` has the FreeBSD 11+ size); a ZFS pool is reported as one disk on
  Linux and FreeBSD (Proxmox datasets no longer show up one by one). The Docker collector
  measures each container's own layer and image size in the background every 10 minutes
  (`size=1` is slow) and the Docker module shows a Disk column. Admin → Alerts suggests
  rules for `host.disk`, `host.mem` and `host.cpu` once those metrics have data. FreeBSD
  code is cross-compiled and unit-tested on Linux, not run on a FreeBSD host here.

- **Find icons, friendlier versions** (branch `icons-and-versions`): edit mode on a board has
  "Find icons", which fetches an icon for every app tile without one (the site's, or the icon
  library's by the app's name when the site can't be read, e.g. behind Cloudflare Access),
  so tiles added before icons were fetched automatically get them in one click. Builds from
  a clone show "build of <commit date>" (footer, About) and agents built from a clone show
  "Built from a clone" instead of `0.0.0-dev`; the semver underneath is unchanged because
  module compatibility and agent updates compare it.

- **Fixes from the full review** (branch `claude/eager-archimedes-mq7blr`, 2026-12-20). A
  review of `main` at a779b0f found these; fixed so far:
  - **Security: default access went by the raw URL.** Routes without an explicit `access`
    were "signed-in only" when `req.url` started with `/api/`, but the router decodes the
    path first, so `/%61pi/v1/boards` (also the passkey, 2FA-disable and backup-code routes)
    matched and counted as public. The default now goes by the matched route pattern
    (`core/src/auth/plugin.ts`); regression test in `core/src/server/app.test.ts` (no DB).
  - **Security: module migration table read as the core's DB role.** The module owns
    `mod_<id>._colony_migrations`; it is now read as the module's role, and a module snapshot
    is loaded by `pg_restore` logged in as the module's role (fifth batch).
  - Settings → General could never save (the card sent every setting; `PATCH /settings` is
    strict). It sends only its own keys.
  - Board editor: a widget with required settings was added with `{}`, the save got 400 and
    was retried every 700 ms forever. Such widgets open their settings first; a refused save
    waits for the next edit; an edit made just before leaving the board is saved.
  - Update now: the hand-over to the updater gets 60 s (it validates before answering) and a
    missing answer is checked against `/v1/status` before the update is called failed. The
    "reload this page" hint compares commits, not only versions (clone builds share one).
  - Scheduler time zone was UTC after every restart (only set on a settings change); a zone
    change reschedules backups. Core housekeeping and module cron jobs created earlier keep
    their zone until the next restart.
  - Docker module: its fix from ceeaae1 had no version bump, so nobody was offered it; it now
    ships in 1.1.0 (main bumped the version while this branch was open; the changelog lists it).
  - SDK runtime returns `undefined` (as typed, and as the fake core does) for a missing kv
    value, secret or device; the core answers `null` over IPC (RiskWatch's cache check).
  - Restoring the oldest manual backup no longer prunes it while making the safety backup.
  - An alert that fires again within the notification cooldown is announced once the
    cooldown allows, while it still fires (it used to stay silent). Kept in memory only.
  - Admin → Integrations refreshes health every 10 s.
  - Second batch: API keys are refused on deleting backups and on backup, update-check and
    heartbeat settings (`API_KEY_DENIED`, docs/API.md). The API and agent gateway answer
    503 `starting` until Colony is ready (the port opens before migrations). The editor
    clamps every stored position into its container after each command (`fit` in
    `web/src/app/board/editor.ts`), so narrowing a section or moving an item into one no
    longer produces a board `checkLayout` refuses. The Agents page takes an address without
    a scheme and no longer crashes on a half-typed one. A busy or disabled `colony-button`
    ignores clicks on the element and Enter. The icon picker no longer closes or submits
    the dialog it was opened from (`colony-close` doesn't bubble any more).
  - Integration secrets stay with their host (maintainer's decision, 2026-12-20): a save or
    draft test that names a new `hostname:port` needs the secrets sent again
    (`integration_secret_required`); `integrations.test.ts` changed to match.
  - Third batch: `COLONY_TRUST_PROXY` also takes the proxies' addresses or networks
    (`172.18.0.0/16`), so forwarded headers count only from them (docs/REVERSE_PROXY.md).
    The HTTP server's header and request timeouts now run (it never listens itself, so Node
    hadn't started them; `core/src/agents/sniff.ts`). Modules can't publish core event types
    (one list, `sdk/src/coreEvents.ts`, used by the core and the fake core). Essentials
    1.1.1: the calendar parser reuses one time zone formatter per zone and skips to the
    window for rules without COUNT (a few hundred old weekly events took over a minute);
    its line regex can't backtrack. The agent installer polls for the new agent (the wizard
    has no live updates). The install/update/e2e test scripts refuse to run when any
    `colony` container or Compose volume exists (`deploy/test-guard.sh`): they end with
    `down -v` for the same project name.
  - Fourth batch: sign-in and second-factor attempts run one at a time per address or user
    (`FailureLimiter.lock`), so a burst of parallel guesses can't all pass before the first
    failure is counted. A public board no longer hands signed-out visitors the widget
    options a module marks `"x-colony-private": true` (new, docs/MODULES.md; Essentials
    1.1.1 marks the calendar's address); the core still fetches the data with all of them.
    One stored setting that no longer validates falls back alone (it used to reset every
    setting, `require2fa` and the finished wizard included). The agent certificate's serial
    never starts with a zero byte (about 1 in 256 certificates was refused by Node). A job
    cancelled while it runs stays cancelled. Event rule filters compare as text, so
    `exitCode=1` matches the number. New boards never get an all-digit or `default`
    address (the API reads those as an id or the default board); one made earlier is still
    found. A list field in a settings form takes a second line. Widgets shown as "not
    available" after a restart are covered by the 503 `starting` answer of the second
    batch: the live socket is only accepted once modules are loaded.
  - Fifth batch: module snapshots (upgrade rollback) are loaded as the module's role into
    a schema Colony makes empty first, so SQL inside a snapshot never runs with Colony's
    rights. Notes keep the caret while typing (the widget re-rendered its text box on every
    data push).
  - Sixth batch (the rest of both reviews, by area; details in the commits and in
    ARCHITECTURE, MODULES, AGENT, INSTALL and THEMING):
    - Agents: the gateway certificate is only created when none exists (a damaged one is an
      error, not a silent replacement); a rolled-back self-update is reported in the next
      hello (`failedUpdate`), so the same version isn't offered straight away; a new install
      command on an enrolled host keeps its agent and device; enrollment is one
      transaction; the Windows credential file gets an owner-only access list (cross-compiled
      only, never run on Windows).
    - Modules runtime: upgrade hooks run with the new manifest and permissions; a crash
      restart gets the current settings; the rollback message says whether the data really
      came back (and the old version stays stopped when it didn't); `sdk.db.query` stops at
      its row or 64 MB cap instead of buffering; schema patterns from manifests run under a
      time limit (`core/src/modules/schemaRegExp.ts`); a widgets-permission fetch may follow
      redirects, each hop through the address guard; migrations wait for approval.
    - Updates and install: the updater's `POST /v1/check` runs before the backup; an SSH
      origin is refused with the fix; Colony's own superseded images are removed;
      `install.sh` refuses a second install next to an existing one; the release workflow
      moves `1.2`, `1` and `latest` only when the draft release is published (never run:
      the maintainer should read it). Refreshing `docker-compose.yml` stays manual
      (docs/INSTALL.md).
    - Core: a write to a closed route is refused before its body is read; the guest socket
      has a message limit and 10 guests per address; signed-out visitors only get cached
      icons; one probe queue for checks; devices of an uninstalled module's type can be
      edited; board duplicate, 2FA and password writes are transactions; the activity log
      (365 days / 1,000,000 rows, no setting yet) and module logs (50,000 lines a module)
      are pruned and a deleted device's metrics go with it; new core events
      `integration.down` and `backup.failed` for event rules.
    - Web: server validation messages on forms; no false conflict after a board settings
      change; queries retry while Colony answers `starting`; design-system text through a
      strings registry; raw colours replaced.
    - Official modules: linear feed parsing; calendar rules (BYSETPOS, BYMONTH, yearly,
      WKST; unsupported parts show the first occurrence only; floating times in Colony's
      zone); Apps 1.1.1 importer no longer reads "Draw.io" as an address.
    - Example host names in the docs are generic now.
  - **Decided / left alone:** bundled modules still upgrade through Admin → Modules
    (ARCHITECTURE §6.1), not by themselves. A failed startup restore still stops the core
    and retries on the next start (documented in `restorePending`); a corrupt backup named
    in `pending.json` therefore crash-loops until the file is removed. Maintainer's call.
  - **Known issues, not fixed yet:** modules have no way to ship translations (their
    frontends are English); old commits carry a personal e-mail address (needs a history
    rewrite: maintainer's call); agents built as `0.0.0-dev` never self-update and the
    signing key is still missing; the
    compose file of an install is never refreshed by Update now and old images aren't pruned;
    alert rules can't cover integrations, backups or core metrics; Update now takes its
    backup before the updater refuses a clone that was moved by hand. DB-backed tests can't run where this branch was written (no
    TimescaleDB): CI runs them.

- **Host stats in the Devices list** (branch `devices-host-stats`): a new module contribution,
  `deviceColumns`: columns in the Devices list whose cells the core draws (text, optional bar
  with warn/crit, stale, hover title) from one provider call for all devices
  (`GET /api/v1/device-columns`, 5 s per module, cells validated and trimmed in
  `core/src/hub/contributions.ts`). Host stats 1.1.0 uses it for CPU, Memory, Disk and
  Network and drops its own Hosts page, so devices and hosts are one list. Why core-drawn
  cells and not module elements: one look across modules, no module code per row, and a
  module can't put anything but text and a bar in the core's table.

- **Colony's clock for agent readings** (branch `hosts-colony-clock`): Host stats 1.1.1 and
  Docker 1.1.1 date a reading by when Colony got it (`event.time`), not by the host's own
  clock. MH-DC01, a domain controller whose clock was a few minutes behind, showed greyed-out
  (stale) stats while it reported every 15 s. Agents send readings as they take them, so
  nothing is lost; the host's time is kept to show "this host's clock is N behind" on its
  device page (from 60 s off).

- **Havron look** (branch `havron-brand`, on top of `hosts-colony-clock`): the owner asked to
  rebrand Colony itself after their business (Havron Technology brand guide v1.0), knowing
  CLAUDE.md asks for no business data in the repo. Tokens: Charcoal/Comb Line/Bone/Signal
  Orange, charcoal text on orange buttons; new tokens `color-accent-text` (darker orange for
  small text in light mode), `color-meter` (neutral bars, so orange never reads as a warning;
  degraded moved to yellow, down to crimson), `font-display`, `bg-pattern` (honeycomb, per the
  guide's 28 x 48 tile). Inter + Oxanium bundled via @fontsource-variable (OFL). Logo, favicon
  and app icons are the brand's hexagon H; the name stays "Colony" (set like the wordmark).
  Charts use orange then neutrals instead of status colors. Layout unchanged.

- **Plain background, Colony's own logo** (branch `plain-bg-colony-logo`): the owner found
  the honeycomb background distracting, so it's gone (`bg-pattern` stays as a token, `none`
  by default) along with the orange cells on the sign-in pages. Colony's logo is now the
  Havron-style hexagon with a C drawn like the H (same 64-unit grid, 6.5 stroke, round ends),
  instead of Havron's own H.

- **Colony's icon in the Havron hexagon** (branch `colony-icon-hex`): the owner wanted the
  original three-node icon kept, not the C: it's now charcoal inside the rounded orange
  hexagon, sized to match the H's weight. The shell and sign-in pages load it as a
  content-hashed asset (`web/src/assets/logo.svg`) and so does the tab icon: after the last
  logo change the owner's browser kept showing the old `/favicon.svg` until its cache was
  cleared.

- **Speed test hint per OS** (branch `speedtest-windows-hint`): the device page told a Windows
  host to run `sudo colony-agent settings --speedtest on`. Speed test 1.0.1 returns the
  agent's OS with the device section and shows the Windows command (`colony-agent.exe` from
  Program Files in an administrator PowerShell) there; the generic hint names both.

### Phase 8, part 4: passkeys, hardening, README, v1 checklist

- **Passkeys** (Settings → Security): a second factor next to TOTP for users who have it
  on; at sign-in, "Use a passkey instead" replaces the code. Works where browsers allow
  WebAuthn (HTTPS with a host name, or localhost); the page says so elsewhere.
- **Release notes after any upgrade:** a `docker compose pull` (or `--build`) upgrade is now
  noticed at start and shown like an Update now result, with the notes from the update check.
- **Hardening found and fixed:**
  - An API key could open the live WebSocket (public for kiosks) as the admin who made it,
    whatever its scopes: keys are now refused on any upgrade before the public check.
  - The module network guard missed loopback and metadata addresses written as IPv4-mapped
    hex (`::ffff:7f00:1`, which is how the URL parser writes `[::ffff:127.0.0.1]`),
    uncompressed, IPv4-compatible or NAT64. It now parses IPv6 properly.
- **New tests:** every API route checked for sign-in, CSRF, Origin and API-key handling
  (`access.test.ts`; a new public route must be added to its list); WebAuthn with a software
  authenticator (real signature checks, wrong origin refused); the package store; e2e
  passkeys with Chromium's virtual authenticator.
- **README** with screenshots from `e2e/tests/readme-shots.spec.ts` (run it on a fresh
  throwaway with `COLONY_README_SHOTS=/repo/docs/images` to refresh them; it's skipped in CI).
- **Decisions:**
  - Passkeys need TOTP on rather than replacing it: `require2fa`, backup codes and
    `reset-admin` stay as they are, and the default install (plain HTTP on a LAN address)
    can't use WebAuthn at all, so TOTP has to be there anyway. Passwordless sign-in could
    come later.
  - No WebAuthn attestation (`none`): a homelab has no list of approved authenticators.

### Phase 8, part 3: API keys, webhooks, OpenAPI, YAML

- **API keys** (Admin → API): scopes read / write / actions, optional expiry, shown once,
  hashed, act as the admin who made them; every change made with one is in the activity log.
  `/api/v1/openapi.json` describes the API; `docs/API.md` explains keys, webhooks and the
  deprecation policy.
- **Incoming webhooks:** `POST /api/v1/hooks/<id>` with the token in a header →
  `webhook.received`, which event alert rules can turn into notifications.
- **Configuration as YAML** (Admin → Backups → Configuration): export, then preview and
  apply an import that merges by name/slug and never deletes. No secrets either way.
- **Fixes found on the way:** after any restore (including an update rollback) modules lost
  access to their own tables, because `pg_restore --no-owner` gave them to Colony's role;
  `provision()` now hands them back at every start. Pruning could delete the backup just
  made when several were made in the same second. The e2e `apiOf` helper sent a JSON
  content-type on bodyless DELETEs, so spec cleanups silently failed.
- **Decisions:**
  - Which routes refuse keys is one list (`API_KEY_DENIED`) rather than a flag on each
    route: it's reviewable in one place, and a test checks every rule matches real routes.
    The default for new routes is to allow keys within their scope; anything that hands out
    credentials or installs code goes on the list.
  - Webhook tokens only in headers: URLs end up in proxy and access logs.
  - Import merges and never deletes: a file from another Colony shouldn't be able to wipe
    this one, and secrets have to be entered here anyway.
  - Not in the YAML: users, keys, webhooks, channels, alert rules, agents (credentials or
    install-specific). Channels and rules could follow later.
- **Known limits:** widget options that point at a device by id keep the old id on import.

### Phase 8, part 2: backups, heartbeat, Colony's own health

- **Backups:** Admin → Backups with a schedule (daily at 03:00 by default, keep 7), Back up
  now (a job), delete, restore with the admin's password (a safety backup first, then
  Colony stops and Docker restarts it), an optional copy folder for a NAS share, and the
  `backup` status subject. `colony backup create` now keeps 10 manual backups like the UI.
- **Self-monitoring:** core metrics every minute (memory, event loop delay, DB size, live
  connections, events/min, waiting jobs, module crashes, notification queue), Admin → System,
  and the outbound heartbeat (sealed URL, pinged only while the database answers).
- **Decisions:**
  - Scheduled backups are on by default (daily, 7 kept): the spec asks for them, and an
    upgraded install starts backing up without anyone having to find the setting.
  - The copy folder must be under `/backups`, `/mnt` or `/media`: the admin chooses a path
    the core writes into, and those prefixes keep it away from Colony's own files.
  - Restore restarts through Docker's restart policy (SIGTERM after the answer) rather than
    the updater: it works without the updater, and the restore itself already happens at
    startup.
  - Core metrics have no device (`device_id` null, module `core`) instead of a fake device.
- **Known limits:** restores come only from `/data/backups` (copy a backup back from the
  share first); an e2e run outside Docker's restart policy skips the restore test.

### Phase 8, part 1: notifications and alert rules

- **Hub:** channels (Discord webhook, SMTP email), per-channel minimum severity, retries,
  last delivery/error per channel, test button; maintenance windows covering devices and
  the devices behind them. `sdk.notify` now really delivers (it only logged before).
- **Alert engine:** metric, status and event rules with scope (all, device, tag, module),
  severity and channels; pending → firing → resolved with recovery notices; parent/child
  suppression; `alert.fired` / `alert.resolved` events. Admin → Alerts and → Notifications.
- **Decisions:**
  - Delivery is an in-process queue, not pg-boss: notifications are small and frequent, and
    a job row per message would flood Admin → Jobs. A restart drops queued retries (the
    activity log still has the notification).
  - Discord URLs are limited to Discord's webhook hosts and path: the core never becomes a
    generic "POST anywhere" relay. Email allows `none` (no TLS) only without a login, so a
    password never crosses the network in clear; there's no option to skip certificate checks.
  - Status rules watch devices (their rolled-up status) rather than every status subject, so
    "all" doesn't mean every widget and integration; a module scope covers what one module
    reports.
  - Maintenance windows are one-off ranges (no recurrence yet); times are entered in the
    browser's time zone.
  - Editing a rule's condition or scope resets its alerts without notices.
- **Known limits:** no "no data" alerts (a device that stops reporting a metric isn't an
  alert; use a status rule); metric rules need a device (samples without one are ignored).

### Phase 7: Docker module (branch `phase-7-docker`)

- **Agent `docker` collector** (`agent/internal/collectors/docker.go`, no Docker SDK: plain
  `net/http` over the Unix socket): containers, health, start time, restarts, ports, Compose
  labels, CPU (from the previous reading) and memory (without page cache) every 15 s, up to 500. A host without Docker reports `available: false` with the reason. Actions
  `start`/`stop`/`restart` (strict id/name check, `t=10`), refused unless `--allow-actions`.
  Not compiled in on Windows. Tested against a fake Engine API on a socket.
- **Core/SDK** (all additions to `colonyApi: 1`, contract report updated):
  - `agent.sample` events reach a module only for collectors in its approved
    `agentCollectors` (checked at delivery); the fake core does the same.
  - `sdk.agents.list()`; `ctx.agents.act()` in action handlers, allowed only while a run the
    user confirmed is going (a per-run grant from `ActionService`), with the permission,
    online, allow-actions and announced-action checks; max 20 calls per run.
  - Page data providers (`pages[].data`, `pages:` in the definition, `GET /pages/:key/data`,
    `data` + `context.refresh()` on the element).
  - Confirmations name the target in words ("web on nas", a device's name).
- **Docker module** (`modules/docker`, bundled as optional, like Riskwatch): Containers page
  (totals, filter, show stopped, per-host tables with Start/Stop/Restart for admins on hosts
  that allow actions), widgets "Containers running" (2x1/2x2, one or all hosts) and "Docker
  host", a device section (agent devices only, view-only), search, host lookup,
  `container.created|started|stopped|restarted|removed` (subject `container:<agent>/<name>`).
  Latest reading per host kept in kv (saved on change or every 5 min); actions update the
  row at once.
- **Tests**: Go collector tests; core integration test with a real module worker (sample
  filter, agent list, every act refusal, grant expiry, page data); module tests with the
  fake core (two hosts, events, actions, refusals, restart persistence); e2e
  (`e2e/docker-hosts.sh` + `docker.spec.ts`) with two real agents on the CI runner's Docker.
  Checked locally with two real agents against fake Engine APIs on a throwaway (port 18191):
  page, confirmations, actions, board widgets, device section, search.
- Decisions: the module isn't installed by default: installing it is what makes agents
  report containers and the Docker agent's command mount the socket, so the admin approves
  that. Module frontends still use English strings (modules have no i18n yet, as before).
  The e2e Docker test needs a Docker host with nothing else on it (CI), since agents list
  every container there.
- Known limits: no Windows Docker; no logs/exec (by design); container metrics aren't stored
  as history yet; device sections get no `runAction` (the shell doesn't pass it), so the
  device page's Containers section is view-only.

### Phase 6: GUI updates (PR #14)

- **Backups** (`core/src/backup/`): `/data/backups/<id>/` = `db.dump` + `data.tar.gz`
  (modules, uploads, certs, setup code; never the master key) + a manifest with checksums,
  written under a temporary name. `colony backup list|create|restore <id>`.
- **Restore at startup**, before migrations, when `/data/restore/pending.json` names a backup:
  TimescaleDB's procedure into `<db>_restore`, swapped in only once it worked; a failure stops
  the start and leaves the database alone. Logged as `backup.restore`. Tested against the real
  TimescaleDB (hypertable, settings, a lingering connection, a damaged dump).
- **Pinned versions**: `install.sh` pins `COLONY_VERSION=1` to the exact version pulled (the
  image's version label); `COLONY_IMAGE`/`COLONY_UPDATER_IMAGE` for mirrors. The manual
  release upgrade command now sets the version first.
- **The updater** (`updater/`, image `colony-updater`, Compose profile `updater` that the
  installer turns on for published-image installs with a generated `COLONY_UPDATER_TOKEN`):
  token-protected API on the Compose network; one procedure (pull → set `COLONY_VERSION` →
  recreate `colony` → wait for healthy on the new version → or request the restore, put the
  old version back and wait for it); refreshes its own container afterwards through a
  one-off container. Unit-tested with a fake Docker (success, failed download, crash loop,
  timeout + failed rollback, alias tags, refusals, concurrent requests, interrupted jobs, API).
- **Update now** (`core/src/updates/installer.ts`): only for the newer release the check found;
  pre-update backup, hand-over, follow-up that survives the core being replaced (matched by
  versions and time, because a rollback restores the job as it was while backing up),
  `_lastUpdate` + `update.install`, a fresh check afterwards.
- **UI**: Update now with a confirmation, live steps (the page rides out the restart), the
  result card (release notes and a Reload button after an update; the reason, what happened
  and the log after a rollback), the top-bar badge (updating / updated / failed / available),
  why there's no Update now (updater missing or unreachable).
- **CI**: new job "Update now (registry + rollback)" runs `deploy/test-update.sh`: a local
  registry with 1.0.0, 1.1.0 and a broken 1.2.0, a stand-in release feed; install pins 1.0.0,
  Update now to 1.1.0 (the updater moves too), then to 1.2.0, which is rolled back to 1.1.0
  with the backup restored and settings kept. The release workflow publishes
  `colony-updater`. It can't run on the dev host (it needs the `colony` container names).
- Decisions: builds from a clone keep the command (no updater), as decided earlier; the
  design for them is in ARCHITECTURE §5.13. A rollback always restores the pre-update backup
  (simpler and safe; it only loses what the failed version wrote). The updater runs as root
  (it needs the socket). Existing installs keep their old `docker-compose.yml` (the installer
  only writes it on a fresh install); INSTALL.md says how to turn the updater on.
- Known limits: while the images are private, the updater can't pull them (no registry login
  inside it), so Update now stops before changing anything. The updater image is ~345 MB
  (Node + Docker CLI + Compose).

### Update checks from the GUI (PR #13)

- **Build info**: `install.sh --build` passes the clone's commit, branch, commit date, build
  time, GitHub repo (owner/name only, never the remote URL), "uncommitted changes" and the
  clone/install folders as build args; the image keeps them as `COLONY_BUILD_*` (last layer,
  so the cache survives) and OCI labels. The release workflow sets the same. Shown at
  `/api/v1/version` (signed-in users, no folders), in the footer (short SHA → GitHub) and
  Admin → About (admins also see the folders).
- **Checks** (`core/src/updates/`): clone builds compare their commit with their branch via
  GitHub's compare API ("N commits behind", commits, merged PRs read from merge/squash commit
  messages, so the token needs only **Contents: read**); release installs compare with the
  latest GitHub Release. A 15-minute tick checks when the last attempt is older than
  `updateCheckHours` (default 6, 0 = off); "Check now"; results cached in `core.settings`
  (`_updateCheck`, never exposed by the settings API) and dropped after an upgrade; every check
  is in the activity log (`update.check`). A failed check keeps the last good answer.
- **Failures are explained**: private repo without a token, token rejected, token without
  access, commit or branch not on GitHub, no releases, rate limit (with the time it lifts),
  offline. The 404s GitHub gives for all of these are told apart with one extra request.
- **Token**: Admin → Updates, sealed in `core.secrets` (`core:updates/githubToken`), never
  returned; `COLONY_GITHUB_TOKEN` is the fallback.
- **UI**: "Update available" badge in the top bar (admins), Admin → Updates (status, running
  vs latest, what's new, last checked, backup + upgrade commands with the real folders and
  copy buttons, interval and token), Admin → About.
- Not built: one-click updating. The sidecar design, including clone builds (`git merge
--ff-only` + the same image build, previous image kept for rollback), is in PLAN.md Phase 6,
  which now comes before the Docker module (Phase 7) and Hardening (Phase 8).
- Tests: core unit (`updates/updates.test.ts`), integration against a stand-in GitHub
  (`routes/updates.test.ts`), web (`UpdatesPage.test.tsx`), e2e (`updates.spec.ts`), and
  `deploy/test-install.sh` checks the image carries the clone's commit and folders.

### Riskwatch module (PR #9)

- `modules/riskwatch` 1.0.0: a Riskwatch IPTV server as an integration (address + API key),
  widgets `games`, `server`, `redzone`, metrics, three admin actions and search; details in
  its README and the PR. Bundled as an **optional** module (`OPTIONAL_MODULES` in
  `deploy/bundle-modules.mjs`): listed in Admin → Modules, not installed on first boot.
- Known gap: actions, search and schedules don't get `ctx.integration`, so the module keeps
  the servers it has seen (address in kv, key in its own secrets) and forgets one when its
  integration is deleted. A core API that hands modules their integrations would remove that.

### Dashboard fixes (branch `fix-dashboard-layout`, Phase 3 code)

- **Layout "breaks on resize"**: resizing never saved anything (the revision history showed
  only explicit edits). The board was arranged while it was narrower than 1200 px (a window
  under ~1230 px, or zoomed in), so every edit went to the tablet layout (`md`) and the desktop
  layout (`lg`) stayed the generated one-column stack; widening the window showed it. Fixes in
  `web/src/app/board/BoardGrid.tsx`, `editor.ts`, `pages/BoardPage.tsx`:
  - the board measures its width before the first render and switches layout both ways,
    debounced (150 ms); viewing and resizing never write;
  - editing locks onto one breakpoint, named in a bar (Desktop / Tablet / Phone, with the
    widths) that also lets the admin pick another one; the grid is shown at that width;
  - a breakpoint without its own layout is generated from desktop on the fly and is not
    saved until it's edited; "Use this layout for desktop" copies a tablet/phone arrangement
    (scaled, no overlaps), and "Go back to the generated layout" drops one;
  - **History** (toolbar): the board's saved revisions, with a two-step restore.
  - e2e `board-layout.spec.ts`: wide → phone → wide → reload keeps the layout and saves no
    revision; the editing lock; restoring a revision.
- **Weather lost the minus sign**: Chrome's `<input type=number>` silently drops text it can't
  read (a typographic minus, "86.25° W") and the form saved the rest. Number fields are now
  text inputs parsed by `components/numberInput.ts` (Unicode minus, decimal comma, `°` and
  N/S/E/W for `format: colony-latitude|colony-longitude`); unreadable text is an error.
- **Place search**: new SDK contribution `lookups` + schema hint `x-colony-lookup`
  (`GET /api/v1/lookups/<module>.<name>`); essentials 1.1.0 searches Open-Meteo geocoding by
  city or ZIP and saves the place name with its coordinates. Hello 1.4.0 has the reference
  lookup. SDK change is additive (contract report regenerated).
- Calendar (any scrolling widget): the scroll area stops short of the card's rounded corner,
  so the scrollbar isn't clipped. Bookmarks without a favicon (or with a blank 1×1 one) show
  their first letter.

### Done (Phase 3)

- Done: 3.1 boards (CRUD, revisions, copy), 3.2 board editor (nested grids, sections, undo,
  debounced save with conflict handling), 3.3 module widgets with live data over the WebSocket
  hub (no polling), 3.4 integrations (sealed write-only secrets, test connection on saved and
  draft settings, 5-minute health checks, `"integration"` network hosts, widget binding with
  `ctx.integration`; Admin → Integrations; hello 1.1.0 binds its Greeting widget to a Hello
  endpoint), 3.5 themes (named themes with a live-preview editor, dark/light/auto, board
  overrides and backgrounds with image upload, item accent and badge style, global and board
  custom CSS, applied live to open pages; narrow items keep their edit tools), 3.6 icon
  library (Dashboard Icons, selfh.st, Simple Icons; index and icons cached under the data
  folder so it works offline after first use; uploads and URLs; board and item icons), 3.7
  global search (Ctrl/Cmd+K palette: pages, boards, actions with a params form and
  in-place confirm, integrations, module results that carry their action params; `!bang` web
  shortcuts editable in Settings → General; module search budget 750 ms; hello 1.2.0), 3.8
  access (viewer accounts with one-time passwords in Admin → Users; viewers can't write,
  checked across every route; public kiosk boards at `/k/<slug>` with live data over a
  guest socket that loses a board the moment it goes private; board options tab title,
  favicon, columns, header and clock). Each step has unit/API tests and Playwright coverage
  (34 e2e tests pass).
- Decisions: secrets of an integration reach a widget's provider only when the widget's module
  defines the type; restored revisions and copies drop bindings to deleted integrations
  (saved as unbound) instead of failing. Search hides device rows until device pages exist
  (Phase 5); the API already returns them. The palette confirms actions in its own dialog
  instead of stacking the app-wide one over it. One admin only (SPEC), so the users API
  manages viewers and never changes roles. Widget preview data (`POST /widgets/:key/data`)
  became admin-only: it runs a provider with any options, and boards use the live hub.

### Where things run (maintainer's test host)

Three separate copies, so development never touches the running install:

| What         | Where             | Notes                                                                                                      |
| ------------ | ----------------- | ---------------------------------------------------------------------------------------------------------- |
| Live install | `/opt/colony`     | `docker-compose.yml` + `.env`; containers `colony` and `colony-db`. Never used for tests.                  |
| Build clone  | `~/colony-deploy` | Stays on `main`; only builds releases for `/opt/colony` (`./deploy/install.sh --build --dir /opt/colony`). |
| Working copy | `~/colony`        | Phase branches. Tests use `./dev` and the `colony-dev-db` container; throwaway instances on a spare port.  |

`e2e/first-run.sh` and `deploy/test-install.sh` use the fixed container names `colony` and
`colony-db`, so they can't run on a host with a live install (the installer test refuses to);
CI runs them.

### Done (Phase 2)

- 2.1–2.3: package format + manifest schema, registry (bundled + remote, ETag cache, offline),
  package store; sandboxed workers (Node permission model + process lockdown) under a
  supervisor with crash backoff; JSON-RPC over IPC; SDK host (kv, secrets, http allowlist with
  rebinding protection and rate limits, scheduler).
- 2.4: per-module DB role + schema, migrations, lifecycle (install → approve → enable/disable →
  upgrade with snapshot and automatic rollback → rollback → uninstall with export). Tested: a
  failed upgrade (hook throws, code won't load, migration fails) restores the old version, its
  settings and its data.
- 2.5: `requires` checks with readable reasons; provides/consumes service routing.
- 2.6: status model with rollups, typed event bus, pg-boss jobs with progress, activity search.
- 2.7: device inventory (types from core + manifests, validated custom fields, parent links),
  metrics hypertable with real-time 5m/1h continuous aggregates and retention.
- 2.8: action service (one run path, admin-only, confirmation tokens, actions_log),
  `sdk.notify` (activity log only until Phase 7), widget/page/integration/search registries.
- 2.9: module + jobs API; Admin UI (Modules, module page, Jobs, Activity); JSON-Schema settings
  form with component tests; secret settings sealed at rest. Walkthrough done with Playwright
  against a throwaway instance (upload → approve → settings → logs → disable/enable → activity
  → uninstall with export).
- 2.10: `colony module create|build|pack|dev` (esbuild; pack is reproducible), template
  module, fake core (`@colony/sdk/testing`), `hello` reference module using every SDK
  feature, the dev folder a core reloads from (`COLONY_MODULE_DEV_DIR`), the contract report
  (`sdk/contract/colony-api-1.d.ts`) and the runtime contract suite (`core/src/contract`).
  Done-when checked against a throwaway instance: a module from `create` + `pack` uploads,
  installs and serves widget data through the admin UI; `colony module dev` reloads a running
  module on each edit. `docs/MODULES.md` (draft) and CLAUDE.md "How to add a module" written.
- Tests: core 167 (incl. contract), web 16, sdk 14, hello 10, all passing; lint, typecheck,
  build and the Docker image build are clean.

### Done (Phase 1)

- **1.1 Monorepo:** pnpm workspace (core, web, sdk, e2e, modules/*), TS 6 strict, ESLint flat
  config + Prettier, Vitest. Containerized toolchain via `./dev` (Node, Go, Playwright, dev DB).
- **1.2 Core skeleton:** Fastify 5, Zod-validated env config, `/healthz` + `/readyz`, master key
  (env → `/data/secrets/master.key` → generated), SecretBox (AES-256-GCM), Drizzle + SQL
  migrations under an advisory lock with an automatic `pg_dump` before migrating a non-empty DB.
- **1.3 Image + Compose:** multi-stage image (non-root, tini, healthcheck), compose stack
  (TimescaleDB + core, named volumes), setup code (printed in a box, stored hashed, file in
  `/data`), `colony` CLI (`setup-code`, `reset-admin`).
- **1.4 Installer:** `deploy/install.sh` (Docker check, port prompt/check, generated `.env` 0600,
  pull or `--build`, waits until healthy, prints URL + code; re-run menu; `--port` changes the
  port). `docs/INSTALL.md`. Path test: `deploy/test-install.sh`.
- **1.5 Auth:** Argon2id passwords, DB sessions (httpOnly cookie, 30 days), CSRF (same-origin +
  token header), rate limits, TOTP 2FA + 10 backup codes, optional "require 2FA for everyone",
  forced password change after `reset-admin`, activity log.
- **1.6 Design system:** tokens (dark/light), custom elements (status, badge, card, tile, stat,
  meter, table, chart/uPlot, modal, button, icon), `/design` showcase.
- **1.7 Web shell + wizard:** setup code → admin → recovery kit (must save) → time zone & units
  → starter board → agent (placeholder) → dashboard. Login with TOTP/backup code. Settings →
  General and Security. All strings via i18n (`web/src/i18n/en.json`).
- **1.8 Dashboard:** default board on react-grid-layout 3 (12/8/4 columns), edit-mode toggle, no
  widgets yet. Installable PWA (manifest, icons, shell-only service worker on HTTPS/localhost).
- **1.9 CI:** `.github/workflows/ci.yml` (lint, typecheck, unit + integration tests on
  TimescaleDB, build, Go, shellcheck, installer test, 5-minute first-run E2E) and `release.yml`
  (multi-arch GHCR image, goreleaser agent skeleton, module packaging stub).
  `docs/REVERSE_PROXY.md` (+ test for the trusted-proxy behavior it describes).

**Acceptance test** (`./e2e/first-run.sh`): fresh install with `--build` → wizard in a browser
→ dashboard, then 2FA on, sign out, sign in with TOTP. 39 s locally (limit 300 s).

### Signed agent updates (branch `agent-update-signing`, on top of `fix-agent-install`)

- The agent installs a self-update only with a valid Ed25519 release signature (version,
  platform, sha256) from a public key compiled into it (`agent/internal/update/keys/`).
  Unsigned, mismatched or not-newer updates are refused, reported as `rejected`, logged by the
  agent and recorded by Colony (`agent.update.rejected`). Colony offers signed builds only.
- The private key never reaches Colony: CI signs `builds.json` (`agent/cmd/colony-sign`, via
  `deploy/build-agents.sh` and a BuildKit secret); the release workflow fails without the
  `COLONY_AGENT_SIGNING_KEY` secret. **To do (maintainer):** run
  `deploy/agent-signing-key.sh` once, commit the public key, store the secret. Until then no
  build can self-update (by design), and releases fail at the signing check.
- Per-host settings `colony-agent settings --self-update on|off --actions on|off`; install
  dialog checkbox "Let this agent update itself" (`--no-self-update`, `-NoSelfUpdate`).
  Domain controllers (Windows LanmanNt, Samba AD DC; `COLONY_AGENT_DOMAIN_CONTROLLER=1`
  forces it) default both to off unless set on the host. Colony shows both settings, the
  role, and why an update isn't offered; migration 0016 adds `self_update`,
  `domain_controller`.
- Decision: the signature is checked over the sha256 the agent computes itself, so the
  offer's checksum is never trusted on its own; agents from before this change keep working
  (no `selfUpdate` in hello counts as on) but still can't verify signatures.

### Fixes after Phase 5 (branch `fix-agent-install`)

Found by installing agents by hand:

- The Docker agent image didn't exist: `install.sh --build` now builds
  `ghcr.io/soup9x/colony-agent:local` and marks the core as a local build; the UI suggests
  `:local` there, else the release's own version. Never `latest`.
- The Docker command lacked the Docker socket: added when an enabled module needs the
  `docker` collector, with an explanation in the dialog.
- Commands used the page's address even when hosts can't reach it: the dialog offers the
  page's address, the LAN address (`COLONY_LAN_URL`, written by the installer) or a typed one,
  and warns when the server can't resolve or reach it.
- Commands lacked the fingerprint for HTTPS addresses, so enrollment over the LAN failed with
  "unknown authority": every command carries it now. The agent and scripts accept Colony's
  certificate by fingerprint or a CA-verified one (reverse proxy); nothing skips
  verification. `install.sh` downloads with curl only (pinned or CA-verified); wget/fetch
  paths without verification are gone. `install.ps1` no longer accepts any certificate.
- `install.ps1` failed on reruns under Windows PowerShell 5.1 (`uninstall` stderr became a
  terminating error): it checks `Get-Service` first, handles a service without its exe,
  retries replacing a just-stopped exe, and confirms the service stays Running.
  `colony-agent install` keeps a saved enrollment when the same (used) code is run again.
- The Windows service got systemd dependencies ("The dependency service does not exist"):
  dependencies are now per service manager (systemd, OpenRC; none on Windows and FreeBSD).
- `http://host` on port 80 produced `https://host` (port 443) as the agent server.
- Tests: Windows PowerShell 5.1 CI job (`e2e/windows`: clean install, rerun after two kinds
  of failed install, reinstall, wrong fingerprint) against a stand-in Colony built from the
  real cert/sniffing/install-script/command code; enrollment over TLS on a plain-HTTP port
  with and without the pin (`core/src/agents/plainhttp.test.ts`); pin-or-CA in Go; every
  generated command for four kinds of address.

### Done (Phase 5, awaiting review)

Done when (SPEC): "enrollment, heartbeat, the device inventory linked to agents, self-update".

- **Go agent** (`agent/`): config (`/etc/colony-agent/agent.json`, 0600), pinned TLS,
  enrollment, WebSocket session with backoff, `heartbeat` collector (hostname, OS name, uptime
  on Linux/FreeBSD/Windows; reports the host when run in Docker), read-only refusal of actions
  unless installed with `--allow-actions`, service install/uninstall via kardianos/service
  (custom systemd unit with `RestartSec=5`), self-update with rollback. Builds: linux
  amd64/arm64/armv7, windows/amd64, freebsd/amd64; Docker image `agent/Dockerfile`
  (release job pushes `ghcr.io/<owner>/colony-agent`).
- **Gateway** (`core/src/agents/`): self-signed P-256 cert in `<data>/certs`, TLS sniffed on the
  web port, `/agent/enroll`, `/agent/connect`, `/agent/download/<os>/<arch>`,
  `/agent/install.sh|ps1` (binary checksums built in). One-time tokens (15 min), hashed
  credentials, revoke (4001), capability negotiation from modules' `requires.collectors`,
  protocol range, `agent:<id>` status under its device, `agent.*` events + `agents` live topic,
  update offers (auto by default, or per agent). The image builds the agents into `/app/agent`.
- **UI**: Devices list and device pages (status, agent card, module sections, timeline, add /
  edit / delete), Admin → Agents (install commands for Linux/FreeBSD, Windows, Docker; live
  "connected"; update, rename, revoke, remove; auto-update switch), wizard agent step live,
  Ctrl+K finds devices. Top nav scrolls on phones.
- **SDK (additive, colonyApi 1)**: `deviceSections` in the manifest with an optional data
  `provider` (backend `deviceSections` handlers, fake core `deviceSection()`); Hello 1.3.0
  adds a section. Core: `/devices/status`, `/device-sections`, `/device-sections/:key/data`.
- Fixed: a device with no status reports of its own didn't roll up its children's.
- Docs: `docs/AGENT.md`, `docs/REVERSE_PROXY.md` (agents, NPM, Cloudflare Tunnel),
  MODULES.md (device sections), ARCHITECTURE §8.
- Checks: lint/typecheck clean; tests core 234, web 35, sdk 20, hello 12, apps 8, essentials
  9; Go tests + vet + cross-builds; e2e 42/42 on a throwaway instance (new `agents.spec.ts`).
  By hand on that instance: the `install.sh` one-liner with curl's pin in an Alpine container
  (download, checksum, enrollment; a wrong pin is refused), a 0.9.0 agent auto-updating to
  1.0.0 and confirming, revoke, and the device page with a real agent.

Next: Phase 6 (Docker module), after review.

### Done (Phase 4)

Done when: "a realistic Homarr board can be rebuilt": tiles with status, sections, clock,
weather, search, bookmarks, notes, iframe, RSS, calendar, images, and a Homarr importer.

- Core HTTP checks (`sdk.checks`, permission `checks`): the core probes URLs on a schedule
  (TCP connect time + a headers-only GET; up below HTTP 500) and pushes state changes.
- Module pages in the web at `/m/<module>/<page>` (nav entries, `admin: true` pages hidden
  from viewers), with `context.boards` for admins (list, widget types, add items, placed by
  `web/src/app/board/placement.ts`). SDK frontend context types.
- `"*"` integration binding (any integration) and integration health in `ctx.integration`.
- Options forms: `oneOf` choices, `colony-icon` and `colony-device` formats. Widget
  `appearance` defaults in the manifest; items with no title and no icon have no header bar.
- CSP `frame-src` allows http(s), for app tiles that open in a frame and the iframe widget.
- **Apps 1.0.0** (`modules/apps`): tiles (icon, open in new tab / this tab / a frame, status
  dot, connect time, device and integration links), "Add apps" page with bulk add and Homarr
  classic-config import (categories → sections, apps, and Essentials-covered widgets; the
  rest is listed as skipped). e2e `apps.spec.ts`.

- `"widgets"` network permission: a module may reach the http(s) addresses in its widgets'
  options on boards (admins typed them), and nothing else. For feeds and calendars.
- `Format.prefs` (the user's time zone, 12/24h, units) for widgets that format themselves.
- **Essentials 1.0.0** (`modules/essentials`): clock (zones, 12/24h, seconds), weather
  (Open-Meteo, geocoded place cached 30 days), search bar (engines or `{q}` template),
  bookmarks (list/grid), notes (safe DOM-built Markdown, edited in place via the
  `essentials.save-note` action, stored in kv), web page (sandboxed iframe, reload interval),
  RSS/Atom and iCal (own small parsers: recurrences, EXDATE, moved occurrences, TZID),
  image (upload or URL, reload for snapshots), spacer. e2e `essentials.spec.ts` covers the
  browser-side widgets and notes; weather/RSS/calendar are unit-tested (they need internet).

- **Bundled modules (4.3)**: the image build packs Apps and Essentials into the bundled
  registry; the core installs and enables each once on first boot. The wizard's sample
  layout is real (clock, search, weather for the time zone's city, a Colony tile, a welcome
  note). The release workflow attaches the official module zips + `SHA256SUMS` to the draft
  release.
- Checks at the end of Phase 4: lint/typecheck clean; tests core 218, web 33, sdk 20, hello
  11, apps 8, essentials 9; e2e 39/39 against a throwaway instance with the bundled registry;
  a local image build contains both zips with matching hashes.

### Decisions (and why)

| Date       | Decision                                                                                           | Why                                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 2026-12-17 | Fastify 5 over Hono                                                                                | First-party plugins for WS, cookies, rate limit, static, OpenAPI on Node.                                      |
| 2026-12-17 | Drizzle + drizzle-kit, SQL migrations committed                                                    | Typed schema, reviewable SQL, custom SQL for Timescale DDL.                                                    |
| 2026-12-17 | TimescaleDB non-OSS image (`2.32.x-pg18`)                                                          | The OSS build lacks retention policies, compression and continuous aggregates. Free for self-hosting.          |
| 2026-12-17 | pg-boss for the job queue, croner for the scheduler                                                | Postgres-backed, no extra service. Matches the spec's split between scheduler and durable queue.               |
| 2026-12-17 | Module workers sandboxed with Node's permission model (no net/fs-write/child-process)              | Enforces "modules only talk through the core", not just by convention.                                         |
| 2026-12-17 | Per-module Postgres schema + role (see 2026-12-18 change: login role, not `SET LOCAL ROLE`)        | The DB itself enforces isolation between modules.                                                              |
| 2026-12-17 | Design system as framework-free custom elements                                                    | The same components work in the React shell and in module web components. Tokens pierce shadow DOM.            |
| 2026-12-17 | Official modules bundled in the image and installed through the loader                             | Same path the marketplace will use. Works offline and while the repo is private.                               |
| 2026-12-17 | Agent binaries served by Colony itself                                                             | Install and self-update work on LANs without internet and while GHCR/releases are private.                     |
| 2026-12-17 | All builds run in containers via the `./dev` wrapper                                               | Owner's decision: nothing gets installed on the host.                                                          |
| 2026-12-17 | MIT license                                                                                        | Owner's decision.                                                                                              |
| 2026-12-17 | Commits use the GitHub noreply address                                                             | Keeps personal email out of history before the repo goes public.                                               |
| 2026-12-17 | Setup code expires when the admin account is created; wizard steps 2–5 then need the admin session | The code exists to stop someone else claiming the instance. Once the admin exists it has no purpose.           |
| 2026-12-17 | One admin enforced by a unique partial index                                                       | SPEC says single admin. This also closes the race of two browsers finishing setup at once.                     |
| 2026-12-17 | Default route access is "user" (closed); routes opt into public                                    | A forgotten route is safe by default.                                                                          |
| 2026-12-17 | CSRF = same-origin check on every write + per-session token header                                 | Covers login/setup (no session yet) and signed-in writes.                                                      |
| 2026-12-17 | `@fastify/type-provider-zod` for route schemas                                                     | Validation + types now, and the OpenAPI spec in Phase 7 without rewriting routes.                              |
| 2026-12-17 | Recovery code wraps the master key (scrypt + AES-GCM) in `core.meta`                               | A restore can unlock secrets with either the master key or the recovery code.                                  |
| 2026-12-17 | Own JSON-Schema form renderer (documented subset)                                                  | `@rjsf` is heavy and React-only. The subset keeps module settings predictable.                                 |
| 2026-12-17 | TypeScript 6.0.x, not 7                                                                            | typescript-eslint supports TS < 6.1 only. Revisit when it supports 7.                                          |
| 2026-12-17 | Drizzle 0.45 (stable), `pg` driver                                                                 | Drizzle 1.0 is still an RC. `pg` is the boring, widely used driver; postgres.js just changed majors.           |
| 2026-12-17 | Non-`/api/` paths default to public access; `/api/` defaults to "user"                             | Static assets and the SPA must load before sign-in. Every API route stays closed by default.                   |
| 2026-12-17 | `<colony-button>` keeps a hidden native submit button                                              | Enter-to-submit and form submission work in all browsers (and jsdom) despite the shadow DOM.                   |
| 2026-12-17 | Service worker caches the app shell only, registered only in secure contexts                       | Live data must never be stale. Browsers refuse SWs on plain-HTTP LAN addresses anyway.                         |
| 2026-12-17 | CI runs the same `./dev` containers as local development                                           | One toolchain definition; CI can't drift from what developers run.                                             |
| 2026-12-17 | GitHub releases are created as drafts                                                              | A human reviews before anything is published.                                                                  |
| 2026-12-18 | Per-module LOGIN role with its own connection pool (not `SET LOCAL ROLE`)                          | Module SQL could `RESET ROLE` back to the core's role. A separate login can't escape.                          |
| 2026-12-18 | Module SQL forced onto the extended protocol                                                       | node-pg falls back to the simple protocol (multiple statements) when there are no parameters.                  |
| 2026-12-18 | Device types come from the core list + manifests (no table)                                        | One source of truth; a device keeps its type and fields if the module goes away.                               |
| 2026-12-18 | Secret module settings (`writeOnly`/`password`) sealed in `core.secrets`                           | SPEC: secrets encrypted at rest and never returned to the frontend.                                            |
| 2026-12-18 | The web reuses `@colony/sdk`'s formatter via the `colony-source` condition                         | Modules and the shell format dates and units identically, with no SDK build step for the web.                  |
| 2026-12-18 | `colony module dev` writes to a folder the core watches (`COLONY_MODULE_DEV_DIR`), not the API     | No credentials in the CLI (API keys are Phase 7); works through a volume mount; opt-in.                        |
| 2026-12-18 | Contract report = generated `.d.ts` + manifest schema, compared by a test                          | Same protection as API Extractor without the dependency.                                                       |
| 2026-12-18 | Package validation and `hostAllowed` live in the SDK; the core re-exports them                     | The CLI, the fake core and the core can't drift apart.                                                         |
| 2026-12-18 | `integrations.<type>.test(config, secrets, ctx)` gets the handler context                          | Without `sdk.http` a connection test couldn't reach anything. Additive, so still colonyApi 1.                  |
| 2026-12-18 | esbuild is an optional peer of the SDK                                                             | Only the CLI needs it; keeps 11 MB out of the image.                                                           |
| 2026-12-18 | Bundling official modules + auto-install on first boot left for Phase 4.3                          | That's where PLAN.md puts it, with the first official modules (Apps, Essentials).                              |
| 2026-12-18 | App "ping" = TCP connect time from a core-run HTTP check                                           | ICMP needs privileges a container shouldn't have; connect time is what users mean by "ping".                   |
| 2026-12-18 | `"widgets"` network permission instead of "any host" for feeds/calendars                           | The module reaches only what admins typed into its widgets; no open SSRF.                                      |
| 2026-12-18 | Homarr import reads the classic (0.x) board JSON, in the browser                                   | The common export; 1.x keeps boards in its database. Unknown widgets are listed, not guessed.                  |
| 2026-12-18 | Own small RSS/Atom and iCal parsers in Essentials                                                  | Module bundles stay small and dependency-free; recurrences cover what calendars export.                        |
| 2026-12-18 | Notes edited in place save through an admin action into the module's kv                            | Modules can't write boards; the action is logged and admin-only like every write.                              |
| 2026-12-18 | Bundled modules auto-install once (recorded in settings), with permissions approved                | They ship with Colony; an admin who removes one isn't overruled on the next restart.                           |
| 2026-12-18 | Self-signed agent cert built by hand (DER) instead of an X.509 library                             | ~150 lines vs. a library with ~10 dependencies; tests parse it back with Node's `X509Certificate`.             |
| 2026-12-18 | Agent protocol is an integer with a min/max range in the core                                      | Simpler than semver for a wire format; out-of-range agents stay visible as "needs update".                     |
| 2026-12-18 | `agent` access level for `/agent/*` (no session, no CSRF check), own rate limits                   | Agents send no cookies or Origin; they authenticate with their own bearer credential.                          |
| 2026-12-18 | Install scripts carry the binaries' SHA-256; the script itself comes over pinned TLS               | The binary can be fetched with `-k` and still be verified; no CA needed on plain-HTTP LANs.                    |
| 2026-12-18 | Colony bundles the agent builds of its own version and serves them                                 | Works offline and while the repo/GHCR are private; updates come from the Colony you trust.                     |
| 2026-12-18 | Device sections get data from a per-device backend provider (like widget data)                     | Without it a module section couldn't reach its backend; the Docker module needs it in Phase 6.                 |
| 2026-12-18 | `first-run.sh` times install + the first-run spec only; other specs run after, untimed             | The clock also covered the Playwright pull and 41 other tests (248 s on CI); now ~200 s, image build included. |

### Known issues / risks

- **Core HTTP checks can reach loopback and LAN addresses** (by design: app tiles check
  internal services, the starter tile checks Colony itself). A module with `checks` learns
  only up/down, status code and timings, never content. Revisit if third-party modules
  arrive (e.g. flag loopback on the approval screen as `network` does).
- Weather, RSS and calendar aren't in e2e (they need the internet); their parsing and
  providers are unit-tested, and the Phase 4 screenshots used mock mode plus one live weather
  call.
- The note-saving action shows up in the command palette's action search (described as "Used
  by the Notes widget"). Harmless; a "hidden from search" flag could come later.

- **The agent's Docker image**: a
  release's UI suggests `ghcr.io/soup9x/colony-agent:<version>`; an `install.sh --build` Colony
  suggests `:local`, which `--build` builds on that machine (other hosts: build it from a
  clone, as the UI and `docs/AGENT.md` explain). Tags are always pinned, never `latest`.
- The agent service runs as root (as the Docker collector needs the socket, which is
  root-equivalent anyway). The pinned Windows one-liner needs .NET Framework 4.8 (current
  Windows has it).
- `services install` isn't exercised end-to-end in CI (containers have no init); the Linux
  service path was tested up to that point and the unit is unit-tested. Try it on a real host
  (and Windows/FreeBSD) during review.
- A device section's data provider gets only the device's id, type and agent id; a module
  that wants more uses `sdk.devices` (needs `devices: read`).

- **Module database roles are per Postgres server, not per database.** Two Colony databases
  on one server (e.g. a throwaway e2e instance next to the DB tests on `colony-dev-db`) share
  `colony_mod_<id>` roles, so uninstalling a module in one fails while the other still uses
  it. Stop throwaway instances before running the DB tests. A production install has its own
  server, so this only bites in development.
- **`@colony/sdk` isn't published to npm.** Modules are developed inside a clone (in
  `modules/`, as `docs/MODULES.md` says). `create` outside the repo writes `^0.1.0`, which
  won't install until the SDK is published. Publishing needs the owner's go-ahead, and the
  `colony-source` export condition must be stripped from the published `package.json`.
- Not tested yet: a dev reload whose upgrade fails. The automatic rollback restores the
  previous version's files, and for a same-version dev rebuild those were just overwritten.
  Dev mode only; uninstalling the module from Admin recovers.
- Modules can read devices but not create/edit them yet, even with `devices: write`. Add when a
  module needs it.
- Metrics retention periods are fixed; making them a setting is planned for later.
- The static file server indexes `web/dist` at startup, so a dev rebuild needs a core restart
  (never an issue in the image).
- **Don't run `./e2e/first-run.sh` on the owner's host**: it installs with the fixed
  container names `colony`/`colony-db` and would clash with the real install there. CI runs it.
- The web bundle is ~200 KB gzipped (React, router, Query, i18n, grid). That's fine on a LAN.
  Revisit with route-level splitting when module UIs land.
- Only English strings exist. The i18n plumbing is in place.
