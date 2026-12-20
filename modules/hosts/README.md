# Host stats

CPU, memory, disks and network of every host with a Colony agent, at a glance (like
Beszel), and their history on each device's page.

- **Hosts page** (top bar → Hosts): one row per host with CPU, memory and disk bars,
  network rates, load and uptime. Click a host for its device page.
- **Widgets:** _Hosts_ (the same table on a dashboard) and _Host_ (one host's meters).
- **Device page → System:** meters for CPU, memory, swap and every disk, and charts of the
  last 24 hours (a point a minute).

Readings come from the agent's `system` collector (agent 1.1 or later) every 15 seconds:
Linux (`/proc`), Windows (Win32: CPU times, memory, fixed drives, network adapters) and
FreeBSD (CPU, memory, root disk). It only reads the operating system's counters.

In the Docker image of the agent, CPU, memory and load are the host's; disks are the
root filesystem only, and network is the container's unless it runs with
`--network host`.
