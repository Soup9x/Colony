# UPS

Your uninterruptible power supplies on the dashboard: on mains or on battery, charge,
runtime, load, and a notification when the power goes out.

- **UPS page:** add each UPS, and see them all.
- **Widgets:** _UPS_ (one UPS: state, charge, runtime, load, input voltage) and _UPS history_
  (charge and load over 24 hours, 7 days or 30 days).
- **Device page → UPS:** the UPSes that device reads or runs on, and the last 24 hours.
- **When the power goes out:** a notification when a UPS goes on battery, another when its
  battery runs low (both name the devices it powers), and one when it is back on mains with
  how long it was out. Also the events `power.lost`, `battery.depleted` and `power.restored`,
  and a status per UPS (`ups:<id>`: degraded on battery, down on low battery) for alert rules.

## Adding a UPS

A Colony agent reads the program that already watches the UPS: **NUT** (`upsd`, port 3493) or
**apcupsd** (its network information server, port 3551). Only one device per UPS does this;
one jump host can read them all.

On the **UPS** page, choose **Add UPS** and fill in:

- **Read by:** the device whose agent reads it.
- **Address of that program:** empty if NUT or apcupsd runs on that same device. Otherwise its
  name or IP, like `nas` or `nas:3493`.
- **Name on the NUT server:** only if that server has several UPSes.
- **Devices it powers:** named in the alerts.

What the other program needs:

- NUT listens on localhost by default. To read it from another device, add a `LISTEN` line for
  its LAN address in `upsd.conf` and allow port 3493 from the reading device.
- apcupsd needs `NETSERVER on` in `apcupsd.conf` (the default), and `NISIP 0.0.0.0` or its LAN
  address to be read from another device.
- The agent in Docker has its own localhost: always give an address, also for the same host.

The agent only reads: it never logs in to the program, changes a setting or sends the UPS a
command. A host can refuse to be used for this: `sudo colony-agent settings --ups off`
(`-e COLONY_UPS=0` for the Docker agent). An agent older than this feature has to be updated
first.

`sudo colony-agent settings --ups on` (or `-e COLONY_UPS=1`) on a host still reads every UPS of
its own daemon without adding it here. Such a UPS has the id and status
`ups:<agent>:<name>`. Adding it on the page replaces it, with a new history.

A UPS with its own network card isn't read directly. NUT can read most of them (`snmp-ups`,
`netxml-ups`): run NUT on one host and add it here.

## Settings

- **Notify when a UPS goes on battery, runs low or is back on mains** (default on). Turn it
  off if you'd rather use alert rules (kind _status_, scope _module: UPS_, or _event_ rules).

## Limits

- Read-only: no shutdown, beeper or self-test commands, and Colony does not shut hosts down
  when the battery runs out (NUT's `upsmon` and apcupsd do that).
- A reading every 30 seconds; up to 16 UPSes per reading device and 32 in all.
- What a UPS doesn't report stays empty (many small ones have no power or output voltage).
- History is kept as metrics: `ups.charge`, `ups.load`, `ups.runtime` (minutes),
  `ups.input_v`, `ups.power` and `ups.on_mains` (1 or 0), tagged with the UPS's id (`ups`), or for one
  that wasn't added with the agent and the UPS's name.
