# Changelog

## 1.6.1

- The **monitors on the Pulse page take less than half the height**. Name, address, uptime, response time and
  buttons are on one line, and the state stands under the bar, where picking a block shows what
  happened in it. The uptime is that of the period chosen above: 24 hours, 7 days or 30 days.

## 1.6.0

- **Pause alerts** on every monitor, and **Pause all alerts** above them: for an hour, 4 hours, a
  day, a week, or until you resume. Checks, uptime and incidents go on. If a monitor went down
  meanwhile and still is when the pause ends, you hear about it then. Also in Ctrl+K and in
  automations.
- **Notify while a monitor stays down**: once, as before, or again every 15 minutes up to every day
  until it is back. One choice in the module's settings, and any monitor can have its own.

## 1.5.0

- **Check now** on every monitor, and **Check all now** above them: a check when you ask for it.
  The result shows at once and counts like any other. Also in Ctrl+K and in automations.
- The **status bars** are wider and say more: point at a block, tap it, or walk along with the
  arrow keys to read when it was, how many checks passed, how fast it answered, and when and why it
  was down. Choose 24 hours, 7 days or 30 days. Red now means that the monitor was down in that
  block, yellow that some checks failed.
- The check called "Web address" is now **HTTPS**, with **HTTP** next to it. An address typed without
  `https://` or `http://` gets the one you chose. Your monitors stay as they are.
- A new monitor's uptime shows after its first check instead of up to 5 minutes later.
- Needs a Colony with module API revision 22.

## 1.4.0

- The DNS setting takes **up to four DNS servers**, separated by commas. They are asked in order:
  the next one when one doesn't answer or fails. The server you already entered stays.
- Needs a Colony with module API revision 21.

## 1.3.0

- **DNS server** (in the module's settings): the DNS server that looks up the names in your
  monitors, for when the Colony server's own doesn't know them. The Pulse page says which one is
  used, and a failed lookup names the server that was asked.
- Needs a Colony with module API revision 20.

## 1.2.0

- **Needs attention** (the new widget) lists the monitors that are down.

## 1.1.1

- A new monitor whose first check failed says why, instead of "Waiting for the first check…".

## 1.1.0

- More ways to check a service than a web address: **ping**, a **TCP port**, and **DNS** (does
  a name resolve, optionally asking your own DNS server, such as a Pi-hole).
- Pick the kind of check when you add or edit a monitor. Existing monitors stay as they are.
- When Colony itself can't do a check (it isn't allowed to send pings, say), the monitor says
  so and doesn't count as down.
- Needs a Colony with module API revision 3.

## 1.0.0

- First version: HTTP monitors checked by Colony, uptime over 24 hours, 7 days and 30 days,
  response-time history, incidents, notifications and events when a monitor goes down or
  recovers; the Pulse page and two widgets.
