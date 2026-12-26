# Commute

How long the drive to work takes right now, and in the afternoon the drive back home: the time with
traffic, how that compares with a usual day, when you would get there, and where along the way it is
slow. Your car's gas level is next to it when the [Ford car](../ford) module is connected.

## Setting it up

1. Make a free account at [my.tomtom.com](https://my.tomtom.com/); it needs no credit card. Open
   **API & SDK Keys** and click the key itself: that copies all of it. The page shows it shortened,
   and its ID is not the key. Leave the key's **domain whitelist** off: it is for keys used by web
   pages, and Colony asks TomTom from the server, which has no domain to show.
2. In Colony, open **Admin → Modules → Commute** and paste it.
3. Add **Commute** to a board. In its settings, type each address with its city, or the name of a
   business, and pick it from the list.

If Colony says that TomTom doesn't accept the key, check the whitelist and copy the key again. If that doesn't help, make a new key
on the same page, and check that the products for routing and search are chosen for it.

## Good to know

- **How fresh it is:** TomTom is asked every five minutes, and every fifteen between 8 PM and 5 AM,
  only while a board shows the widget or something else in Colony uses it. A display that is always
  on uses about 6,700 of the 20,000 free routes a month, for each pair of addresses. Without a
  payment method at TomTom nothing can be charged; past the limit the widget waits. Searching for an
  address has its own limit of 2,500 a month; past it, addresses are still found, but no businesses.
- **"Than usual"** compares with what TomTom knows of this drive at this time of the week. Yellow is
  at least 3 minutes and 10% longer; red is at least 10 minutes and 30% longer.
- **Not enough gas** appears when the car's range is shorter than there and back.
- **More than one commute:** add the widget again with other addresses.
- **Who sees what:** the board shows the times, the distance, numbered roads such as I-96 and the
  name you gave the place, but no address. Signed-out visitors of a public board can't get the
  addresses; people who sign in to your Colony and may open the board can, as they are part of the
  widget's settings.
- **What TomTom gets:** the two places, without a name, and what you type in the address search.

## For other modules

The service `commute@1` has one method, `current`: `{ to, minutes, usualMinutes, at }` for the drive
of the first Commute widget that a board showed, in the direction of the moment, or null.

Not made or endorsed by TomTom.
