# Changelog

## 1.1.1

- Newer versions of Colony show the UPS section only on the page of the device that reads a UPS
  and of the devices it powers.

## 1.1.0

- Add a UPS once on the new UPS page and choose the one device that reads it, also when NUT or
  apcupsd runs somewhere else. Nothing has to be turned on on that device, and one device can
  read several UPSes. Its agent has to be updated first.
- Say which devices a UPS powers: outage alerts name them, and it shows on the pages of those with an agent.
- Needs two more permissions: actions (adding and removing) and reading the device list.
- UPSes a host already reads (`--ups on`) keep working.

## 1.0.0

- First version: UPSes read by the agent's `ups` collector from NUT or apcupsd; state,
  charge, runtime and load, history, a device section, and notifications and events when a
  UPS goes on battery, runs low or is back on mains.
