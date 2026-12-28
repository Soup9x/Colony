# Changelog

## 1.2.1

- The Notes widget is now called "Board note" and the Calendar widget "Calendar feed", so they
  aren't mistaken for the ones in Calendar and reminders. They work as before and keep their
  settings; one without a title of its own shows the new name on the board.

## 1.2.0

- Other modules can ask for today's weather (the `weather@1` service), as the Morning brief does.

## 1.1.1

- Calendar: feeds with many long-running repeating events load in a moment instead of
  taking a minute or timing out, and a malformed line can't stall the parser.
- Calendar: the calendar's address is no longer sent to visitors of a public board.
- Calendar: repeating events follow more of their rule: "last Friday of the month", "last
  working day" (BYSETPOS), working days only, rules limited to certain months, yearly rules
  like "fourth Thursday of November", and weeks that start on the day the rule names. A rule
  with a part Colony can't follow shows its first occurrence instead of wrong dates.
- Calendar: times without a time zone are read in Colony's time zone instead of UTC, and
  many more of Outlook's Windows zone names ("India Standard Time", …) are recognised.
- RSS: a malformed or hostile feed can't stall the module any more (parsing takes time in
  proportion to the feed's size).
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
