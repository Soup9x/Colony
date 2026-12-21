# Changelog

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
