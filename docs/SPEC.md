# Colony v1 — Specification

> Source of truth for the v1 build. This is the original build prompt, saved verbatim
> (formatting normalized to Markdown). Changes to scope are recorded as decisions in
> `docs/PROGRESS.md`, not by editing this file.

You are building Colony: a self-hosted, modular homelab dashboard. It replaces tools like Homarr, Uptime Kuma, Beszel and Notifiarr with small modules that plug into one shared core. The repo is `Soup9x/Colony`. It's private for now and will go public later, so write it to public-repo standards from the start: no secrets, no hardcoded hostnames, `.env.example` only.

This is a homelab-only, single-tenant app. Do not build multi-tenancy.

## How to work

1. Read this whole prompt first. Then write `docs/ARCHITECTURE.md` and a phased plan, and stop for my approval before writing app code.
2. Build one phase at a time. At the end of each phase, run it, test it and summarize what works and what's left. Then stop and wait for me.
3. Create and maintain a `CLAUDE.md` at the repo root that explains the module contract, folder layout, naming, and how to add a module. Keep it current, since future modules will be written from it.
4. Use current, stable versions of every library. Check docs rather than guessing APIs.
5. Prefer boring, well-maintained dependencies. Don't add a dependency for something that takes 20 lines.
6. Save this prompt as `docs/SPEC.md` and treat it as the source of truth. Keep a `docs/PROGRESS.md` updated at the end of every session: what's done, what's in progress, decisions made and why, and known issues. This build will span many sessions, so a new session must be able to pick up from these two files alone.
7. Phases 2 and 3 are large. Split each into smaller sub-steps in your plan, each one runnable and testable on its own.
8. Work on a branch per phase, commit in small logical steps with clear messages, and keep `main` always runnable.
9. If something in this spec is unclear, contradictory or a bad idea once you're in the code, stop and ask me rather than guessing.

## Stack (decided)

- Core backend: TypeScript on Node (LTS). Use Fastify or Hono for HTTP and WebSockets.
- Frontend: React + TypeScript + Vite, with a drag-and-drop grid (react-grid-layout or similar).
- Database: PostgreSQL with TimescaleDB for metrics. Use a migration tool (Drizzle or Kysely + migrations). Use Timescale hypertables, retention policies and continuous aggregates for downsampling.
- Agent: Go, a single static binary. Build targets: Linux amd64/arm64, Windows amd64, FreeBSD amd64 (for appliances). Proxmox hosts use the Linux build.
- Deployment (v1): Docker Compose only (`colony` + `postgres/timescaledb`). The core must be stateless apart from the DB and a `/data` volume, so a Helm chart can be added in v2.
- CI: GitHub Actions. Lint, typecheck and test on PRs. On tags: build and push the image to GHCR, build agent binaries as release assets with goreleaser, and package modules as release assets.

## Easy first deployment (hard requirement)

Getting Colony running must take one command and no file editing. Ship an interactive installer script, `deploy/install.sh`:

```
curl -fsSL https://raw.githubusercontent.com/Soup9x/Colony/main/deploy/install.sh | bash
```

What the installer does, in order:

1. Checks that Docker and Docker Compose v2 are installed. If not, it says so clearly and exits without changing anything.
2. Asks for an install folder (default `/opt/colony`).
3. Asks for the web port (default `8080`). It checks the port is free; if it's taken, it says so and asks again.
4. Writes `docker-compose.yml` and a `.env` containing the chosen port. Generates the database password and secrets master key into `.env` with strict file permissions.
5. Pulls the images and starts the stack, then waits until Colony reports healthy.
6. Prints the result in the terminal: the URL (`http://<detected-LAN-IP>:<port>`) and the one-time setup code, clearly boxed so it's easy to copy.

Requirements for the installer:

- Reads input from `/dev/tty`, so prompts work even when piped from curl.
- Supports non-interactive use with flags, for example `--port 9000 --dir /opt/colony --yes`.
- Running it again on an existing install doesn't overwrite anything. It offers to show the setup code again (if setup isn't finished), change the port, or exit.
- Short, readable, commented. No hidden steps.

While the repo is private: `raw.githubusercontent.com` and the GHCR images aren't publicly reachable. So the installer must also work from a local clone (`./deploy/install.sh`), with a `--build` flag that builds the images locally instead of pulling them. Document `docker login ghcr.io` as the other option. The curl one-liner becomes the main path once the repo is public.

Manual Compose path still works: download `docker-compose.yml`, optionally set `COLONY_PORT` in `.env`, and run `docker compose up -d`. In that case the setup code appears in `docker logs colony`, and also in `/data/setup-code.txt`.

- Setup code: until the admin account exists, the web wizard requires the one-time setup code. That way someone else on the LAN can't claim the instance first. The code expires once setup completes. A CLI command shows it again if needed: `docker exec colony colony setup-code`.
- Changing the port later: edit `COLONY_PORT` in `.env` and run `docker compose up -d`, or rerun the installer. Document both in `docs/INSTALL.md`.
- The first-run wizard in the browser handles everything else, in order:
  1. Enter the setup code, then create the admin account (username + password). 2FA is not part of setup. It's an optional toggle under the user's security settings later (TOTP, and passkeys as a stretch goal). Add an admin setting to require 2FA for all accounts, off by default.
  2. Show and offer to download a recovery kit (master key + recovery code). Explain plainly that without it, encrypted secrets can't be restored from a backup.
  3. Set time zone and units
  4. Pick a starter board: empty, or a sample layout with Essentials widgets
  5. Optionally enroll the first agent, with a copy-paste install command
- Multi-arch images (amd64 + arm64) on GHCR, so it also runs on a Pi.
- Compose includes health checks and `depends_on: condition: service_healthy`, so Colony waits for the database instead of crash-looping. Named volumes, `restart: unless-stopped`.
- The database is created and migrated automatically on startup. No manual SQL, ever.
- Upgrades: `docker compose pull && docker compose up -d`. Migrations run automatically, a backup is taken right before any migration, and the UI shows release notes after an upgrade.
- Works plain over HTTP on the LAN out of the box. `docs/REVERSE_PROXY.md` covers HTTPS behind Nginx Proxy Manager, Traefik, Caddy and Cloudflare Tunnel, including WebSocket settings.
- Agent install is one copy-paste line per OS, generated in the UI with the enrollment token already filled in (bash for Linux/Proxmox/FreeBSD, PowerShell for Windows). There's also a Docker version of the agent for container-only hosts.
- A `docs/INSTALL.md` that fits on one screen.

Treat "a new user goes from nothing to signed in on a dashboard in under 5 minutes" as a test for the end of phase 1. Keep it passing for every phase after that.

## Repo layout

```
colony/
  core/       backend: API, auth, scheduler, event bus, module loader, agent gateway
  web/        frontend + design system
  agent/      Go agent + built-in collectors
  sdk/        module SDK (types, helpers) + CLI (`colony module create|build|pack`)
  modules/    official modules, each in its own folder
  registry/   registry.json (module index)
  deploy/     install.sh, docker-compose.yml, .env.example
  docs/       SPEC.md, PROGRESS.md, ARCHITECTURE.md, INSTALL.md, MODULES.md (authoring guide),
              AGENT.md, THEMING.md, REVERSE_PROXY.md
  CLAUDE.md
```

## Core services (every module gets these through the SDK)

- Device inventory: one shared list of hosts/devices (name, address, icon, tags, parent device, linked agent). Modules attach data to devices rather than keeping their own host lists. This is what makes modules integrate with each other: a device card shows status, stats and app info from every module that knows about it. Parent/child links are used later for alert suppression.
- Time-series storage: `sdk.metrics.write(deviceId, key, value, tags)` and query helpers backed by Timescale.
- Key/value + module-owned tables: each module ships its own migrations under its own schema/prefix. Uninstalling a module can remove its data.
- Event bus: modules publish and subscribe to typed events (for example `device.down`, `container.stopped`).
- Scheduler: interval and cron jobs registered by modules.
- Notification hub: one place for channels (Discord webhook and email in v1). Any module can call `sdk.notify(...)`. Include maintenance windows.
- Secrets: encrypted at rest with a master key from env. Never returned to the frontend after saving.
- Live updates: a WebSocket channel pushes widget data to the browser. Avoid per-widget polling.
- Config as code: export and import the full setup (layout, devices, module settings, minus secrets) as YAML.

## The core is the heart of Colony

The core is the admin and hub for every module. Modules never talk to each other, to agents, or to the database directly. Everything goes through the core, so the core can enforce permissions, track health, and keep things consistent. When in doubt, a shared concern belongs in the core, not in a module.

### Shared standards every module uses

- One status model: every module, integration, device and widget reports `up | degraded | down | unknown`, plus a reason and a timestamp. The core rolls status up per device, per board, and globally ("media-01: 1 problem"). Tiles, cards and headers all show status the same way.
- Freshness: every value carries a "last updated" time, and widgets show a stale state when data is old.
- Global settings: time zone, 12/24h, units (°F/°C, MB vs MiB), date format, applied consistently through SDK formatting helpers.

### Alerting (core-owned)

- General rules engine: "metric X is above/below Y for Z minutes" and "when event E happens (optionally matching filters)" → notify channel(s). Scope rules to all devices, a tag, a device, or a module.
- Built-in deduplication, cooldowns, recovery notices, maintenance windows, and parent/child suppression (a down switch silences the devices behind it).
- Modules don't write alert logic. They report metrics and events, and the core does the rest.

### Actions (core-owned registry)

- Modules register actions: id, name, icon, target type (device/container/integration), the permission needed, and whether it needs confirmation.
- The same action can be run from widget buttons, device pages, Ctrl+K search and the API, and later from automations. Every run is logged.
- Design the action and event registries so a v2 automations feature ("when event → run action → notify") can be added without changing modules.

### Activity log

- Records every action, settings change, install/upgrade, sign-in, agent connect/disconnect and status change: who, what, when and the result.
- Searchable and filterable in the UI. Device pages show a history timeline from it. Retention is configurable.

### Backups and safe mode

- Scheduled database + `/data` backups to a local path or a mounted share. Retention count. One-click restore. Backup health appears in the status model.
- Safe mode: env var `COLONY_SAFE_MODE=1` starts the core with all modules disabled, so a bad module can be rolled back or removed from the UI.

### Module lifecycle (so modules don't hurt you later)

- Clear lifecycle hooks: install, enable, disable, upgrade (with data and settings migrations between versions), uninstall (with optional data export first). Failed upgrades roll back automatically.
- Dependencies: a manifest can require a core API version, an agent collector + minimum version, or another module. The core checks these before install or upgrade and explains anything missing.
- Provides/consumes: a module can publish a named data service (for example `host-metrics`) that other modules consume through the core, never by importing each other. That way modules can be swapped later (for example a different stats module) without breaking the ones that depend on it.
- Permission changes on upgrade require re-approval before the new version is enabled.
- Resource limits per module worker: memory cap, timeouts on every SDK call and job, and rate limits on outgoing requests. Misbehaving modules are throttled, then disabled, and that's shown in the status model.

### Background jobs

- A persistent job queue with retries, backoff and visible progress for long tasks (backups, module/agent updates, imports). It's separate from the simple scheduler and survives restarts.

### Agent capability negotiation

- On connect, the agent reports its OS, version and available collectors with their versions. The core matches these against what installed modules need, enables only those collectors, and flags agents that need an update.

### Extensible device model

- Modules can register device types (for example "Docker host", "Plex server") and add typed custom fields to devices. Device pages are made of sections contributed by modules.

### API and observability

- A versioned REST API (`/api/v1`) with scoped API keys and an OpenAPI spec, plus incoming webhooks that turn into events. Plan a deprecation policy for API changes.
- Per-module logs and errors viewable in the admin UI. The core reports its own metrics (queue depth, WebSocket clients, module restarts, DB size).

### Testing the contract

- The SDK ships a fake core test harness so modules can be unit-tested without a running Colony.
- Contract tests in CI verify the SDK API doesn't break existing modules. A reference module exercises every SDK feature and must pass on every core change.

## Dashboard engine (core, not a module)

Colony's front page is a full, highly customizable dashboard: the one-stop home for everything in my lab. It should match Homarr's feature set and beat it on customization. The board system is part of the core. Modules supply the widgets, integrations, pages and search results that live on it.

### Boards and layout

- Multiple boards (for example "Home", "Media", "Network", a wall-display board). Each has its own name, icon, layout and theme overrides. One board is the default.
- Drag-and-drop editing with mouse and touch, plus an "edit mode" toggle. Free resizing on a grid with snap.
- Sections: titled, collapsible groups of items. Sections can nest widgets and apps, and can be reordered.
- Responsive layouts: separate saved layouts per breakpoint (desktop, tablet, phone). The phone layout is generated automatically at first, then editable.
- Undo/redo while editing. Duplicate items. Copy items between boards.
- Everything is configured in the UI, never by editing YAML (YAML export/import exists only for backup and moving boards around).

### Customization

- Themes: the default is clean dark minimal. Also ship a light theme. Users can change the accent color, background color, card color, opacity, border radius, spacing, font, and density. Save as named themes.
- Backgrounds: solid color, gradient, or uploaded image/URL, with blur, dim and fit options, per board.
- Per-item appearance: show/hide title, icon size, transparent or solid card, border on/off, custom accent per item, and a status badge style.
- Custom CSS field (global and per board) for advanced tweaks, with stable class names documented in `docs/THEMING.md`.
- Icons: built-in search across the homarr-labs `dashboard-icons` library (and other open icon sets), plus uploads and icon-by-URL.
- Board-level options: page title, favicon, column count, header on/off, clock in header.

### Widgets are the main unit on a board

- Any module can register widgets. Each widget declares an options schema, and Colony auto-generates its settings panel (just like module settings).
- Each widget declares the integration types it can bind to (see below) and its supported sizes.
- Widgets get live data over the WebSocket feed, and show loading, error and stale states consistently.

### Integrations (Homarr-style)

- An integration is a configured connection to a service: a URL plus credentials, for example "Plex on plex-01" or "Sonarr on media-01". Modules define integration types. I create integrations once, in a central Integrations page, then bind widgets to them.
- Credentials are stored with the core's encrypted secrets. Widgets never see raw secrets.
- Each integration has a "Test connection" button and a health status.
- Integrations can be linked to a device in the inventory, so a device page shows everything about that host.

### Global search (Ctrl/Cmd+K)

- Searches apps, boards, devices, containers, and anything modules expose through a `searchProvider` hook.
- Supports quick actions (for example "restart container sonarr") and web-search shortcuts (for example `!g` for Google).

### Access

- One or more admins (the owner's change, 2026-12-23; v1 had a single one), plus optional viewer accounts and an optional public/kiosk mode per board (no sign-in, read-only, actions hidden) for a wall display. There is always at least one admin.
- Per board, an admin chooses who sees it (everyone signed in, or only people they pick) and which viewers may edit it. Enforced by the core, not only hidden in the UI. No complex role system beyond this.

## Authentication (built in, no external IdP)

- Local accounts with Argon2id password hashing and secure HTTP-only session cookies.
- Optional TOTP two-factor that each user turns on in their security settings (not part of first-run setup), with passkeys (WebAuthn) as a stretch goal. Admin toggle to require 2FA for everyone, off by default.
- First-run setup wizard creates the admin. There's never a default password.
- Recovery CLI: `docker exec colony colony reset-admin`.
- Rate-limit login attempts. Add CSRF protection on state-changing routes.

## Module system (the most important part; get this right)

Modules must be installable at runtime without rebuilding Colony, because a GitHub-based marketplace comes in v2. v1 must load its own official modules through the same package loader the marketplace will use.

A module package is a versioned `.zip` containing:

- `manifest.json`:
  - `id`, `name`, `version`, `description`, `icon`, `author`, `repo`
  - `colonyApi`: the SDK major version it targets
  - `permissions`: network, secrets, agentCollectors, actions
  - `settingsSchema`: JSON Schema
  - `widgets`: id, name, sizes, data source
  - `pages`
- `backend.js`: a bundled module backend
- `frontend.js`: a bundled ES module that registers web components for its widgets and pages
- `icon.svg`, `README.md`, `CHANGELOG.md`

Runtime rules:

- Each module backend runs in its own worker process. A crash or hang can't take down the core. Restart with backoff, and show a failed state in the UI.
- Modules talk to the core only through the SDK over IPC. The core enforces the manifest permissions: no permission, no access.
- The settings UI is auto-generated from `settingsSchema`. Module authors write no settings UI.
- Frontend widgets render in standard sizes (1x1 icon tile, 2x1 stat, 2x2 card, full page) and receive data from the core's WebSocket feed. They must use the design system tokens so every module looks native.
- Installed packages live on the `/data/modules` volume, with version pinning and one-step rollback.
- The install screen shows the permission list before enabling (like app permissions on a phone).
- Checksum-verify every package. Leave hooks for signature verification (cosign/minisign) to switch on before going public.

Developer experience:

- `colony module create <name>` scaffolds a working module from a template.
- `colony module dev` loads a module from a local folder with hot reload.
- A mock data mode lets widgets be designed without live services.
- `docs/MODULES.md` is a complete authoring guide, short enough to read in 10 minutes.

Registry: `registry/registry.json` lists modules (repo, latest version, download URL, sha256, icon, description, `colonyApi` range). v1 reads it only for the official modules. Design it so v2 can add extra registry URLs (HACS-style) and a marketplace UI. Cache GitHub responses, and allow an optional GitHub token to avoid rate limits.

## Agent (one agent shared by all modules)

- Go binary that runs as a systemd service on Linux, a Windows service, and an rc.d service on FreeBSD.
- Connects outbound only to Colony over WebSocket. Endpoints never open ports.
- Encrypted even without HTTPS set up: Colony runs out of the box on plain HTTP on the LAN, so the agent connection must not depend on the user configuring HTTPS. On first start, Colony generates its own self-signed certificate for the agent endpoint. The enrollment command includes that certificate's fingerprint, and the agent pins it. If Colony is behind a reverse proxy with a real certificate, normal TLS verification is used instead.
- Install the agent on the Colony host too (or run the Docker version of the agent there), so the Colony server's own containers appear like any other host. The first-run wizard's agent step should suggest this.
- Enrollment uses a one-time token generated in the UI; the agent then gets its own long-lived credential, which can be revoked from the UI.
- Collectors are compiled into the agent. Modules can't push code to agents. Collectors are enabled or disabled remotely, based on which installed modules request them.
- v1 collectors: `heartbeat` (agent online, OS, version, uptime) and `docker` (container list, state, image, ports, health, basic CPU/mem per container, start/stop/restart actions). Actions only run when the requesting module has the `actions` permission and I confirm in the UI.
- Self-update from Colony with a version compatibility range between agent and core.
- Read-only by default. No arbitrary command execution, now or later.
- Install one-liners shown in the UI for each OS.

## v1 modules

Together with the dashboard engine, these modules fully replace Homarr in v1.

1. **Apps**: app tiles with name, URL, icon, description, and "open in new tab / same tab / iframe". Optional status dot (simple HTTP check run by the core) and optional ping time. Optional link to a device and an integration (so a Sonarr tile can show its queue count). Bulk-add apps, and import from a Homarr export if practical.
2. **Essentials**: the everyday widgets:
   - Clock/date (time zones, 12/24h)
   - Weather with forecast (Open-Meteo, no API key)
   - Search bar
   - Bookmarks list
   - Notes (Markdown, editable in place)
   - Iframe/embed
   - RSS feed
   - Calendar (iCal URL)
   - Image/logo
   - Spacer/divider
3. **Docker**: containers across all hosts with agents. Group by host, show state, image, uptime, CPU and memory. Start, stop and restart with confirmation. Includes a "containers running/stopped" stat widget, a per-host card widget, and a full page.

## Self-monitoring

- Colony sends a configurable outbound heartbeat URL (for example Healthchecks.io), so I'm alerted if Colony itself dies.
- `/healthz` and `/readyz` endpoints.
- Each module's health (running / crashed / restarting) is visible in an admin page.

## Design

- The default theme is clean dark minimal: flat dark cards, restrained color, small rounded corners, generous spacing, one accent color, and color used mainly for status (green/amber/red). It should look better than Homarr out of the box.
- Build the design system first, entirely on CSS variables/tokens (color, spacing, radius, typography, opacity). Components: card, tile, stat, meter, badge, table, chart, modal. The theme editor and custom CSS work by changing tokens, and modules must use the components, so every module re-themes automatically.
- Smooth but restrained motion: hover states, live value transitions, drag feedback. Respect `prefers-reduced-motion`.
- Responsive, and installable as a PWA so it works well on a phone.
- Drag-and-drop dashboard editing, with layouts saved per board.

## Phases

1. Foundation: repo layout, Compose, installer script (with `--build` for the private-repo period), setup code, DB + migrations, auth + first-run wizard, design system, empty dashboard grid, CI.
2. Core hub + module system:
   - SDK and worker-process loader with resource limits
   - permission enforcement, lifecycle hooks with migrations, dependencies, provides/consumes
   - status model, action registry, activity log, job queue, safe mode
   - package format, CLI (create/dev/pack), auto-generated settings, registry.json, module admin page with logs
   - fake-core test harness and contract tests

   Prove it with a reference "hello" module that uses every SDK feature.
3. Dashboard engine: boards, sections, drag-and-drop grid with responsive layouts, widget framework with auto-generated options, integrations framework, theme editor, backgrounds, custom CSS, global search, kiosk/viewer access.
4. Apps + Essentials modules, installed through the package loader. At this point Colony should be able to replace Homarr.
5. Agent + gateway: enrollment, heartbeat, the device inventory linked to agents, self-update.
6. Docker module using the agent's docker collector.
7. Hardening: notification hub + alert rules engine, self-heartbeat, scheduled backups + restore, REST API with API keys + webhooks, YAML export/import, tests on the module loader and auth, README with screenshots.

v1 is done when Colony installs with the one-line installer (port chosen, setup code shown in the terminal), I can sign in and turn on 2FA from settings, I've rebuilt my Homarr board in Colony (apps, widgets, sections, my own theme and background) and turned Homarr off, a kiosk board works on a wall display, the Docker page shows containers from at least two agent hosts, and a new module can go from `colony module create` to a visible widget in under 10 minutes by following `docs/MODULES.md`.

## Out of scope for v1 (design for it, don't build it)

- Marketplace UI and third-party registries
- Automations (event → action), beyond the registries that make them possible (added after v1: ARCHITECTURE.md §5.11a)
- Uptime/ping module (Pulse), system stats module (Beszel-style), Plex/*arr integrations
- Helm chart, OIDC, fine-grained roles beyond admin/viewer and board access, auto-discovery (network scan, Proxmox API)
- Interface translations (keep all UI strings in an i18n layer so they can be added later)

Start with step 1 under "How to work": write `docs/ARCHITECTURE.md` and the phased plan, then stop for my review.
