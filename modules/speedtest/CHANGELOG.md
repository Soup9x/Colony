# Changelog

## 1.0.4

- Newer versions of Colony leave the Internet speed section off the page of a device without an
  agent.

## 1.0.3

- The hints for turning the test on point to the device's page instead of a command: newer
  versions of Colony turn it on and off there.

## 1.0.2

- Texts no longer say every three hours: newer versions of Colony let you change the schedule
  and pause the test on the device's page.

## 1.0.1

- The "turn it on" hint gives the host's own command: on Windows, `colony-agent.exe` in an
  administrator PowerShell (it isn't on the PATH and there's no sudo), not `sudo …`.

## 1.0.0

- First version: the connection's download, upload, ping and jitter, measured by the agent's
  `speedtest` collector on the hosts where it is turned on; a widget with the last run, a
  history chart, and a section on the device's page.
