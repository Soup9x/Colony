# Pulse

Uptime monitoring for your services: is it up, how long has it been, and how fast does it
answer?

- **Pulse page:** every monitor with a status bar, its uptime and response time, and the latest
  incidents. Choose 24 hours, 7 days or 30 days for the bars and the uptime. Admins add, change, remove and check monitors here.
- **Status bars** show the last 24 hours (a block per hour), 7 days (6 hours) or 30 days (a day).
  Green: every check passed. Yellow: some failed, too few in a row to count as down. Red: the
  monitor was down. Grey: no checks. Point at a block, tap it or use the arrow keys to read what
  happened; click it to keep it open.
- **Check now** on a monitor, or _Check all now_, does a check without waiting for the next time.
  It counts like any other check, so a failed one can be what makes a monitor count as down.
- **Pause alerts** on a monitor, or _Pause all alerts_, stops Pulse's notifications for an hour,
  4 hours, a day, a week, or until you resume them. The checks go on. A monitor that went down
  meanwhile and still is when the pause ends is notified about then; one that is back by then isn't.
- **Widgets:** _Uptime_ (all monitors in a list) and _Monitor_ (one monitor with its
  response time over 24 hours, 7 days or 30 days).
- **When something goes down:** a notification to your channels (and another when it is
  back), the events `monitor.down` and `monitor.recovered`, and a status per monitor
  (`pulse:<id>`) that alert rules and maintenance windows can use.

## How it checks

A monitor is a name and something to check. Colony checks it on the monitor's interval
(30 seconds to an hour), with a timeout of about 8 seconds, in one of five ways:

| Check        | Up when                                                                                                     |
| ------------ | ----------------------------------------------------------------------------------------------------------- |
| **HTTPS**    | it answers over HTTPS with anything below HTTP 500. A login page or a 401 still means the service is alive. |
| **HTTP**     | the same over plain HTTP.                                                                                   |
| **Ping**     | the host answers a ping (ICMP echo). One lost packet is asked again before it counts as failed.             |
| **TCP port** | the port accepts a connection. Nothing is sent.                                                             |
| **DNS**      | the name has a record of the type you pick (A, AAAA, CNAME, MX, NS, TXT).                                   |

For DNS, enter a server (`192.168.1.2`, or `192.168.1.2:5353`) to check that your own
Pi-hole or AdGuard answers; without one, it asks
the DNS servers from Pulse's settings, or else the one the Colony server uses.

The response time is what each check waits for: the web answer, the ping's reply, the
connection, or the DNS answer. For web addresses, TLS certificates aren't verified, so
self-signed ones are fine.

A monitor counts as down after 2 failed checks in a row, so one missed check isn't an
outage; the outage is then counted from the first failed check. Change the number in the
module's settings.

**If a ping monitor says "Can't check this":** Colony isn't allowed to send pings on that
machine. Docker allows it for containers by default (since 20.10), but not for one that uses
the host's network. There, allow it on the host:
`sudo sysctl -w net.ipv4.ping_group_range="0 2147483647"` (in `/etc/sysctl.d/` to keep it).
Such a monitor counts neither as up nor as down. The other kinds of check aren't affected.

The checks run from the Colony server. "Down" means Colony can't reach the service, which is
also what happens when the network between them is the problem.

## Settings

- **DNS servers** (default: empty, the ones the Colony server uses). The IP addresses of up to
  four DNS servers that look up the names in every monitor, such as your router or Pi-hole
  (`192.168.1.2, 192.168.1.3`; `192.168.1.2:5353` for another port). Use it when a monitor says
  the Colony server's DNS doesn't know a name that works on your computer.
  - They are asked in order. The next one is asked when one doesn't answer, fails or refuses, but
    not when it answers that the name doesn't exist, so each has to know all your names, public
    ones too.
  - Names without a dot, such as a container's name, are still looked up by the Colony server.
  - A DNS monitor with its own server keeps asking only that one.
- **Failed checks before a monitor counts as down** (default 2).
- **Notify while a monitor stays down** (default: once). Or again every 15 minutes up to every
  day, until it is back. A monitor can have its own choice, in its form on the Pulse page.
- **Notify when a monitor goes down or recovers** (default on). Turn it off if you'd rather
  use an alert rule (kind _status_, scope _module: Pulse_, or an _event_ rule on
  `monitor.down`), for example to pick channels or a severity.
  Pausing a monitor's alerts and repeating them are about Pulse's own notifications: alert rules
  and automations you made go on. A maintenance window quiets alert rules too.

## Limits

- No UDP ports, keyword or certificate-expiry checks, and DNS checks don't compare the answer.
- IPv6 addresses need IPv6 in Colony's container, which Docker doesn't set up by default.
- Up to 100 monitors.
- Uptime comes from Colony's metrics: every check for 14 days, then averages (5 minutes for
  90 days, hourly for 2 years). Removing a monitor keeps its history under its id; a new
  monitor with the same name continues it.
- The incident list keeps the latest 200.
