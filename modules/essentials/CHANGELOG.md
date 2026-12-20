# Changelog

## 1.1.1

- Calendar: feeds with many long-running repeating events load in a moment instead of
  taking a minute or timing out, and a malformed line can't stall the parser.
- Calendar: the calendar's address is no longer sent to visitors of a public board.
- Notes: the caret stays where it is while you type (it used to jump to the end whenever
  the board refreshed the widget).

## 1.1.0

- Weather: search for the place by city or ZIP/postal code and pick it; the widget shows its
  name instead of coordinates. Coordinates accept a typographic minus (−86.25) and
  hemispheres (86.25° W): a pasted western longitude no longer loses its sign.
- Bookmarks: a link without a favicon shows its first letter (or a link icon) instead of an
  empty box, also when the site answers with a blank image.

## 1.0.0

- Clock, weather (Open-Meteo), search bar, bookmarks, notes (Markdown, edited in place),
  web page, RSS/Atom, calendar (iCal with recurrences), image and spacer widgets.
