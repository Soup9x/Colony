# Disks

Know that a drive is dying before it is dead: every drive's own health verdict, its
temperature, its wear and its bad sectors, plus the state of your ZFS pools and Linux RAID
arrays, with a notification when any of them gets worse.

- **Widgets:** _Drives_ (every drive, worst first: health, temperature, wear or age),
  _Storage pools_ (healthy, degraded or rebuilding, and how full) and _Drive temperature_
  (a host's drives over 24 hours, 7 days or 30 days). Each can show one host or all of them.
- **Device page → Disks:** that host's drives and pools, and the last 24 hours of temperature.
- **Verdict per drive:**
  - **Failing:** the drive's own SMART check says so, or an NVMe drive raised a critical
    warning. Back it up and replace it.
  - **Warning:** reallocated, pending or unreadable sectors, NVMe media errors, spare
    capacity below the drive's own limit, 90% or more of an SSD's rated life used, or too hot.
  - **Healthy** otherwise.
- **Notifications:** when a drive starts failing, shows a warning sign (and again when the
  bad-sector count grows), is no longer there, or is fine again; when a pool or array loses a
  member or fails, and when it is whole again. Also the events `drive.failed`,
  `drive.degraded`, `drive.recovered`, `drive.removed`, `pool.degraded` and `pool.recovered`,
  and a status per drive (`disks:<agent>:<serial>`) and per pool
  (`disks:<agent>:pool:<zfs|md>:<name>`) for alert rules.

## Turning it on

While this module is installed, every Colony agent installed on a host reads that host's drives
and pools. A host can refuse: run `sudo colony-agent settings --disks off` on it (`auto` leaves
it to Colony again). Domain controllers only do it after `--disks on` there. Colony 1.0.0 and
older agents don't turn it on by themselves; run `sudo colony-agent settings --disks on` on
those hosts.

It needs an agent with the `disks` collector (the agent that comes with this version of
Colony, or later), and for drive health **smartmontools 7 or later** on the host:

```
sudo apt install smartmontools      # Debian, Ubuntu, Proxmox
sudo dnf install smartmontools      # Fedora, RHEL
pkg install smartmontools           # FreeBSD
```

On Windows, install smartmontools from its website into its default folder. Pools need
nothing extra: ZFS is read with `zpool`, Linux RAID from `/proc/mdstat`. A host without
smartmontools still shows its pools.

A virtual machine has no drive health to read: its disks are files or volumes on another
machine, and are listed as virtual. Turn the reading on on the machine that has the real
drives instead (Proxmox or another Linux host). ESXi can't run the agent.

What the agent runs, and nothing else:

```
smartctl --scan -j
smartctl -j -n standby,255 -i -H -A -d <type> <device>     # once per drive
zpool list -H -p -o name,health,size,allocated
```

It only reads. It never starts a self-test, changes a drive setting or touches a pool, and
nothing Colony sends ends up on a command line: the device names come from smartctl's own
scan and are checked before they are used.

## Settings

- **Notify when a drive or a pool gets worse, goes missing or recovers** (default on). Turn
  it off if you'd rather use alert rules (kind _status_, scope _module: Disks_, or _event_
  rules).
- **Too hot for a hard disk or SATA SSD** (default 55 °C) and **for an NVMe drive** (default
  70 °C). A drive has to cool three degrees below the limit to count as cool again.

## Limits

- A reading every five minutes; up to 64 drives and 64 pools per host.
- **A drive that is spun down is left asleep.** It keeps its last reading and is read again
  when something else wakes it.
- Drives behind a hardware RAID controller or in some USB enclosures only show up if
  `smartctl --scan` finds them.
- The Docker image of the agent can't read drives; use the agent installed on the host.
- Wear of a SATA SSD comes from the vendor's "life left" attribute (231, 233, 177, 202 or
  169), which not every SSD has and vendors count differently. NVMe wear is standard.
- A few reallocated sectors that never grow can be harmless, but the drive stays on
  _Warning_: the count never goes back down.
- ZFS: pool health and space only (no scrub results, no per-member detail). Linux RAID:
  state, members and rebuild progress.
- History is kept as metrics: `disks.temp`, `disks.wear`, `disks.bad_sectors` and
  `disks.healthy` (1 or 0) per drive, `disks.pool_healthy` and `disks.pool_used` (%) per
  pool, tagged with the agent and the drive or pool.
