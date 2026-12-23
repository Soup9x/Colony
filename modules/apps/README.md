# Apps

App tiles for your services: an icon, a link, a live status dot and the response time. With
Colony's board editor and the Essentials widgets, it's what you need to replace a Homarr
board.

- **Widget "App"**: name, address, icon (from Colony's icon library, an upload or a URL),
  description, and where it opens: a new tab, this tab, or a window inside Colony (a sandboxed
  frame; some apps refuse to be framed and say so). Hovering a tile shows its address. The status dot comes from an HTTP check
  Colony runs every minute: up for any answer below 500 (a login page still means the app is
  alive). "Check this address instead" checks an internal address when the tile opens a
  public one. The response time is the TCP connect time (ICMP ping needs privileges a
  container doesn't have). Link a device ("Runs on") or any integration: the tile then shows
  the integration's health when it has no check of its own.
- **Page "Add apps"** (admins, under Admin): paste a list, one app per line
  (`Name | address | icon | description`, only the address is required), or import a Homarr
  configuration.

## Importing from Homarr

Homarr's classic board configuration (the `.json` files in its `data/configs` folder, also
what its "Export" downloads) is supported:

- Categories become sections, apps become tiles (external address to open, internal one to
  check, new-tab setting, status checker on/off, dashboard-icons become Colony's library
  icons), in Homarr's order.
- Widgets come along when Colony has an equivalent: date → Clock, weather, RSS, iframe,
  bookmarks and notebook → Essentials (install it first). Other widgets and anything in
  Homarr's sidebars are listed as skipped.
- Not carried over: Homarr integrations and their secrets (add them in Admin → Integrations,
  then link them to tiles), layouts per screen size (Colony generates tablet and phone
  layouts), custom CSS, and Homarr 1.x's new database format.

Permissions it asks for: have Colony check whether addresses answer (results only; the
module never sees the pages), and read your device inventory.

```sh
pnpm test         # unit tests against the fake core
pnpm run pack     # apps-1.0.0.zip
```
