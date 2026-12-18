# Docker

Containers on every host that runs a Colony agent: state, health, image, uptime, CPU, memory
and published ports, grouped by host. Start, stop and restart them after you confirm.

## Set up

1. Install the module (Admin → Modules). It asks to read the agents' `docker` collector and
   to offer actions.
2. On each host that runs Docker, add an agent (Devices → **Add an agent**):
   - **Linux service**: nothing else to do; the agent runs as root and reaches Docker through
     `/var/run/docker.sock` (or `$DOCKER_HOST` if it's a `unix://` address).
   - **Docker version of the agent**: the generated command mounts the Docker socket once
     this module is installed. Agents started before that need to be recreated with the new
     command.
   - **Windows**: not supported (Docker Desktop's API is on a named pipe).
3. To start, stop and restart from Colony, tick **Allow actions** when you generate the
   command (`--allow-actions`). Without it the host is **read-only**: Colony shows its
   containers and the agent refuses every action.

## What it adds

- **Containers page** (in the menu): totals, a filter, **Show stopped**, and each host's
  containers with **Start**, **Stop** (Docker waits 10 seconds before killing) and
  **Restart**, each after a confirmation. Admins only; the buttons don't show for read-only
  hosts or offline agents.
- **Widget "Containers running"**: running and stopped, on all hosts or one, with a badge
  when some are unhealthy.
- **Widget "Docker host"**: one host's containers with CPU and memory.
- **Device pages**: a **Containers** section for the device's agent.
- **Search**: containers by name, image or Compose project.
- **Events** (for automations and the activity log): `container.created`,
  `container.started`, `container.stopped`, `container.restarted` (by Docker's restart
  policy or from Colony), `container.removed`, with the host, name, image and state. Subject:
  `container:<agent>/<name>`.

## What it can't do

There is no exec, logs, create, remove or image pull: the agent's collector only lists
containers and starts, stops or restarts one, and Colony can't send it anything else.

CPU is a percentage of one CPU (200% = two busy CPUs). Memory is what `docker stats` shows
(without the page cache). Readings older than a minute are marked stale.
