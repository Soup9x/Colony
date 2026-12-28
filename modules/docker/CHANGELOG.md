# Changelog

## 1.5.0

- Automations can start, stop and restart a container, and start when one container on one host
  stops, starts or restarts.

## 1.4.2

- A container you stop or start no longer goes back to its old state for up to 15 seconds when the
  host's report from just before arrives late.

## 1.4.1

- The Docker host widget shows each container's CPU and memory again, and how long ago a stopped one
  exited. It showed "[object HTMLDivElement]" instead.

## 1.4.0

- **Needs attention** (the new widget) lists containers that keep restarting, are unhealthy, stopped with an error,
  or are stopped although their restart policy says they should run.

## 1.3.1

- A container you stop, start or restart shows its new state at once, also when the host reported
  while it was still stopping. It could show the old state for up to 15 seconds.

## 1.3.0

- Fold a host's containers on the Containers page by its name, or all hosts at once. Your browser
  remembers what is folded, a folded host still shows its counts and problems, and a filter
  opens every host.

## 1.2.1

- Newer versions of Colony leave the Containers section off the page of a device without Docker.

## 1.2.0

- Select a container, on a device's page or the Containers page, to see its details: image,
  ports, networks, restart policy, restarts and disk use, with start, stop and restart.
- Graphs of its CPU, memory and network over the last hour, 24 hours or 7 days, up to all it
  may use or zoomed in to what it does use. History is kept from this version on.
- Network and disk activity, networks, restart policy and the number of CPUs need an agent of
  this release; the rest works with older ones.
- The Containers section takes the full width of a device's page.
- Needs a Colony with module API revision 4.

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
