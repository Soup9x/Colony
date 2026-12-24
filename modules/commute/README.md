# Commute

How long the drive to work takes right now, and in the afternoon the drive back home: the time with
traffic, how that compares with a usual day, when you would get there, and where along the way it is
slow. Your car's gas level is next to it when the [Ford car](../ford) module is connected.

## Setting it up

1. Make a free account at [my.tomtom.com](https://my.tomtom.com/); it needs no credit card. Open
   **API & SDK Keys** and copy the key that is there.
2. In Colony, open **Admin → Modules → Commute** and paste it.
3. Add **Commute** to a board. In its settings, type each address with its city and pick it from the
   list.

## Good to know

- **How fresh it is:** TomTom is asked every five minutes, and every fifteen between 8 PM and 5 AM,
  only while a board shows the widget or something else in Colony uses it. A display that is always
  on uses about 6,700 of the 20,000 free routes a month, for each pair of addresses. Without a
  payment method at TomTom nothing can be charged; past the limit the widget waits.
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
