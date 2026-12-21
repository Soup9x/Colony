# Pulse

Uptime monitoring for your services: is it up, how long has it been, and how fast does it
answer?

- **Pulse page:** every monitor with the last 24 hours as a bar per hour, uptime over 24
  hours, 7 days and 30 days, the response time, and the latest incidents. Admins add, change
  and remove monitors here.
- **Widgets:** _Uptime_ (all monitors in a list) and _Monitor_ (one monitor with its
  response time over 24 hours, 7 days or 30 days).
- **When something goes down:** a notification to your channels (and another when it is
  back), the events `monitor.down` and `monitor.recovered`, and a status per monitor
  (`pulse:<id>`) that alert rules and maintenance windows can use.

## How it checks

A monitor is a name and an http(s) address. Colony itself requests the address on the
monitor's interval (30 seconds to an hour) and looks at the answer's status only:

- **up**: any answer below HTTP 500. A login page or a 401 still means the service is alive.
- **down**: HTTP 5xx, a timeout (8 seconds), a refused connection, or a name that doesn't
  resolve. TLS certificates aren't verified, so self-signed ones are fine.

A monitor counts as down after 2 failed checks in a row, so one missed check isn't an
outage; the outage is then counted from the first failed check. Change the number in the
module's settings.

The checks run from the Colony server. "Down" means Colony can't reach the service, which is
also what happens when the network between them is the problem.

## Settings

- **Failed checks before a monitor counts as down** (default 2).
- **Notify when a monitor goes down or recovers** (default on). Turn it off if you'd rather
  use an alert rule (kind _status_, scope _module: Pulse_, or an _event_ rule on
  `monitor.down`), for example to pick channels or a severity.

## Limits

- HTTP and HTTPS only: no ping (ICMP), bare TCP ports, keyword or certificate-expiry checks.
- Up to 100 monitors.
- Uptime comes from Colony's metrics: every check for 14 days, then averages (5 minutes for
  90 days, hourly for 2 years). Removing a monitor keeps its history under its id; a new
  monitor with the same name continues it.
- The incident list keeps the latest 200.
