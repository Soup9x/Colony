# Changelog

## 1.3.0

- **Needs attention** (the new widget) lists disks from 85% full, in red from 95%.

## 1.2.2

- Windows devices show their page file, with how much of it is in use, instead of "Swap". The
  old reading counted memory that programs had only reserved, so it could say 100% with an
  almost empty page file. It appears once the device's agent is updated; until then neither
  is shown. A device without a page file has no such meter.

## 1.2.1

- Newer versions of Colony leave the System section off the page of a device without an agent.

## 1.2.0

- The System section on a device's page takes the full width, with a separate, larger graph
  for CPU, memory, disk space and network. Each says what it shows and what it reads now.
- CPU, memory and disk graphs run up to all the host has (every CPU busy, its memory, a full
  disk) instead of up to the highest reading, so a line's height is the share in use.
- The last hour, 24 hours or 7 days. On a host with several disks each has its own line (the
  fullest four); that history starts with this version.
- Needs a Colony with module API revision 4.

## 1.1.1

- Freshness and history go by Colony's clock, not the host's: a host whose clock is off no
  longer looks stale (greyed out), and its charts line up with the others. Its device page
  says when its clock is a minute or more off.
- Bars below their warning level are neutral grey (the meter color), not the accent.

## 1.1.0

- The stats are columns in the Devices list (CPU, memory and disk bars, network); the
  separate Hosts page is gone. Needs a Colony core with device columns.

## 1.0.0

- Hosts page and widget: CPU, memory and disk bars, network, load and uptime per host.
- Host widget and a System section on device pages, with 24-hour charts.
