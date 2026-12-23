# Ford car

Your Ford on a board: a gas gauge with the range, and next to it the mileage, tires, oil life,
battery, locks and warning lights. Tall sizes add the car from above with the pressure of each tire and any open door, trunk or hood.

It reads through **FordConnect Query**, Ford's own service for car owners. That service can only
read, so nothing here can start, lock or unlock the car.

## Setting it up

You need a Ford that works in the FordPass app, and a free app of your own at Ford. In Colony, open
**Admin → Ford account**; the page has these steps with the address to copy:

1. Make a developer account at [developer.ford.com](https://developer.ford.com/) and register an app
   for your region ([North America](https://developer.ford.com/developer-na)), for personal use.
   Tick all vehicle types and data categories, and enter the redirect URL that the page shows. Use
   plain letters, digits and spaces in every name.
2. Wait about two hours, as a new app doesn't work at Ford right away. Then paste its **Client ID**
   and **Client Secret** in Colony, sign in with your FordPass account and choose the car.
3. If you opened Colony with `http://`, your browser then shows a page that can't be reached. Copy
   that page's whole address and paste it in Colony. With `https://` this step isn't there, unless
   Ford can't reach your Colony from the internet: tick the box in step 1 then.

Then add **Ford car** to a board.

Ford ends every approval after a year. Colony sends a notification two weeks before; doing step 2
again renews it.

## Good to know

- **What a car reports differs** by model and year. What yours doesn't report is left out.
- **How fresh it is:** Colony asks Ford every ten minutes. Ford answers with what the car last sent,
  which can be days old for a parked car. The widget says when that was. It can't wake the car.
- **Needs attention** lists low gas (15%, change it in the module's settings), low tires, 10% oil life
  or less, a battery under 40% and warning lights. For a notification, make an alert rule on
  `ford.fuel_percent`.
- **Who sees what:** everyone who can see the board, visitors of a public board included, sees the
  readings. "Show locks and doors" in the widget's options leaves those two out.
- **Where the car is** is part of Ford's answer. Colony drops it, and the VIN, without storing them.
  The sign-in is stored encrypted.
- One car.

Not made or endorsed by Ford.
