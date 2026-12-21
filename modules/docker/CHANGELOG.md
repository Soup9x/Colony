# Changelog

## 1.1.1

- Freshness goes by Colony's clock, not the host's: a host whose clock is off no longer
  looks stale.
- Bars below their warning level are neutral grey (the meter color), not the accent.

## 1.1.0

- CPU and memory are bars (like Beszel), amber from 80% and red from 95%; hover for the
  exact figures. CPU is of one core; memory is of the container's limit (the host's memory
  unless one is set).
- A Disk column: what each container wrote to its own layer (volumes not included), as a
  bar against the host's biggest container; hover for its image's size. Needs an agent with
  this release; measured every 10 minutes.
- A container you stop, start or restart shows its new state at once, without waiting for the
  next sample.
- The containers summary widget has more sizes.

## 1.0.0

- Containers on every host with an agent, grouped by host: state, health, image, uptime, CPU,
  memory and published ports, from the agent's `docker` collector (every 15 seconds).
- Start, stop and restart, confirmed in Colony, on hosts whose agent allows actions.
- Widgets: containers running/stopped (all hosts or one), a host card.
- The Containers page (filter, show stopped), a Containers section on device pages, search.
- Events: `container.created`, `container.started`, `container.stopped`,
  `container.restarted`, `container.removed`.
