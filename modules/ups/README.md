# UPS

Your uninterruptible power supplies on the dashboard: on mains or on battery, charge,
runtime, load, and a notification when the power goes out.

- **Widgets:** _UPS_ (one UPS: state, charge, runtime, load, input voltage) and _UPS history_
  (charge and load over 24 hours, 7 days or 30 days).
- **Device page → UPS:** every UPS of that host, and the last 24 hours.
- **When the power goes out:** a notification when a UPS goes on battery, another when its
  battery runs low, and one when it is back on mains with how long it was out. Also the
  events `power.lost`, `battery.depleted` and `power.restored`, and a status per UPS
  (`ups:<agent>:<name>`: degraded on battery, down on low battery) for alert rules.

## Turning it on

A Colony agent reads the UPS daemon that already runs on a host: **NUT** (`upsd`, port 3493)
or **apcupsd** (its network information server, port 3551). Both are read if both run.
Turn it on on that host (it can't be turned on from Colony):

```
sudo colony-agent settings --ups on
```

For the Docker image of the agent, start it with `-e COLONY_UPS=1`; there the daemon is not
on the container's own localhost, so also give its address: `-e COLONY_UPS_NUT=host:3493`
or `-e COLONY_UPS_APCUPSD=host:3551`. The same two variables point a normal agent at a
daemon on another machine (a NAS that runs upsd, for example).

It needs an agent with the `ups` collector (the agent that comes with this version of
Colony, or later). The agent only reads: it never logs in to the daemon, changes a setting
or sends the UPS a command.

- NUT must answer on the address the agent uses. A default install listens on localhost,
  which is all an agent on the same host needs.
- apcupsd needs `NETSERVER on` in `apcupsd.conf` (the default).

## Settings

- **Notify when a UPS goes on battery, runs low or is back on mains** (default on). Turn it
  off if you'd rather use alert rules (kind _status_, scope _module: UPS_, or _event_ rules).

## Limits

- Read-only: no shutdown, beeper or self-test commands, and Colony does not shut hosts down
  when the battery runs out (NUT's `upsmon` and apcupsd do that).
- A reading every 30 seconds; up to 16 UPSes per host.
- What a UPS doesn't report stays empty (many small ones have no power or output voltage).
- History is kept as metrics: `ups.charge`, `ups.load`, `ups.runtime` (minutes),
  `ups.input_v`, `ups.power` and `ups.on_mains` (1 or 0), tagged with the agent and the UPS.
