# Changelog

## 1.0.1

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
