# Host stats

CPU, memory, disks and network of every host with a Colony agent, at a glance (like
Beszel), and their history on each device's page.

- **Devices list:** CPU, Memory, Disk and Network columns, with bars that turn amber and
  red as they fill (hover for details: CPUs and load, memory used, every disk). Devices
  without an agent, or whose agent has no `system` collector, show "—".
- **Widgets:** _Hosts_ (one row per host with bars, network, load and uptime) and _Host_
  (one host's meters).
- **Device page → System:** meters for CPU, memory, swap (the page file on Windows) and every disk, and charts of the
  last 24 hours (a point a minute).

**Alerts:** the module records `host.cpu`, `host.mem`, `host.disk` (the fullest disk, %),
`host.net.rx` and `host.net.tx` (bytes/s) for each host once a minute. Admin → Alerts
suggests rules for a full disk, low memory and a busy CPU once they have data; any metric
rule can use them.

Readings come from the agent's `system` collector (agent 1.1 or later) every 15 seconds:
Linux (`/proc`), Windows (Win32: CPU times, memory, page files, fixed drives, network adapters) and
FreeBSD (sysctl and `getfsstat`). It only reads the operating system's counters.

In the Docker image of the agent, CPU, memory and load are the host's; disks are the
root filesystem only, and network is the container's unless it runs with
`--network host`.
