# Essentials

The everyday widgets for a Colony board.

| Widget        | What it shows                                                                   |
| ------------- | ------------------------------------------------------------------------------- |
| Clock         | The time and date, in your zone or several others; 12/24-hour, seconds          |
| Weather       | Current conditions and up to 7 days, from [Open-Meteo](https://open-meteo.com)  |
| Search bar    | Search DuckDuckGo, Google, Bing, Startpage, Kagi or your own engine (`{q}`)     |
| Bookmarks     | A list or grid of links (`Name \| address \| icon` per line)                    |
| Board note    | Markdown; admins edit it right on the board (saved by the module)               |
| Web page      | Another page in a frame (sites that refuse framing show their own error)        |
| RSS feed      | Headlines from an RSS or Atom feed                                              |
| Calendar feed | Upcoming events from an iCal (.ics) address                                     |
| Image         | An uploaded picture or an image address, optionally reloaded (camera snapshots) |
| Spacer        | Empty space, a line or a label                                                  |

Notes Markdown: headings, **bold**, _italic_, ~~strike~~, `code`, code blocks, lists and
`- [ ]` task lists, quotes, links. Nothing else is interpreted, so notes can't add markup.

Calendars: recurring events (daily, weekly, monthly incl. "2nd Tuesday" and "last Friday",
yearly), exceptions and moved occurrences are understood; a rule with a part Colony can't
follow (by week number, by hour, …) shows its first occurrence only. Times without a time
zone are read in Colony's time zone. Use the `https://` form of `webcal://` links.

Permissions it asks for:

- Connect to `api.open-meteo.com` and `geocoding-api.open-meteo.com` (weather; no key, no
  account).
- Connect to the addresses you enter in its widgets (feeds and calendars), and nothing else.
- Offer an action: saving a note edited on the board.

Clock, search, bookmarks, web page, image and spacer run entirely in your browser.

```sh
pnpm test         # unit tests against the fake core
pnpm run pack     # essentials-1.0.0.zip
```
