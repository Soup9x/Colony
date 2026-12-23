# Changelog

## 1.0.3

- Newer versions of Colony leave the Disks section off the page of a device that reports no
  drives, when its agent doesn't read them or it runs Windows. Drive health still shows for a
  Windows machine that reports it.

## 1.0.2

- Newer agents read disks as soon as this module is installed, unless their host refuses. The
  hints no longer show a command to run.

## 1.0.1

- A virtual machine's disk is shown as virtual instead of being given a verdict it can't
  have, and no longer sets a status or writes history.
- A host without smartmontools gets the command that installs it.

## 1.0.0

- First version: drive health from SMART (verdict, temperature, wear, bad sectors), ZFS
  pools and Linux RAID arrays, read by the agent's `disks` collector; widgets _Drives_,
  _Storage pools_ and _Drive temperature_; a device section; notifications and events when a
  drive or pool gets worse, goes missing or recovers.
