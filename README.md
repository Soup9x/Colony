# Colony

A self-hosted dashboard for your homelab. Colony is a small core (boards, devices, alerts,
users, backups, updates) plus **modules** you install at runtime. A lightweight **agent**
reports from each host. One container, one database, and your first board within five
minutes of `docker compose up`.

![A Colony board: clocks, a search bar, app tiles, notes and bookmarks](docs/images/board.png)

## What it does

- **Boards** you arrange in the browser: drag, resize, sections, per-board themes and
  backgrounds, undo and revision history, a phone layout, and public kiosk links for wall
  displays.
- **Widgets from modules:** the bundled ones cover clocks, weather, search, bookmarks, notes,
  RSS, calendars, web pages, app tiles with live status, Docker containers, and one list of
  everything that needs attention. Modules run
  sandboxed, each in its own process with its own database schema, and only get the network
  access and data you approve.
- **Devices and agents:** one inventory of hosts and devices. The Go agent (Linux, Windows,
  FreeBSD; amd64/arm64) sends metrics and runs only the built-in actions you allow, after you
  confirm them. It never runs arbitrary commands.
- **Alerts and notifications:** rules on metrics, status and events, with maintenance windows
  and dependency-aware suppression. Alerts go to Microsoft Teams, Slack, Discord, email or your phone (ntfy).
- **Search everything** with Ctrl/Cmd+K: boards, devices, containers, and actions with
  parameters.
- **Safe to run:** setup needs a one-time code and there's never a default password.
  Optional TOTP 2FA, plus passkeys. Secrets are encrypted at rest and never sent back to the
  browser. A CSP blocks inline scripts. The full activity log records who did what.
- **Easy to keep:** scheduled backups with restore from the UI, a one-click update that rolls
  back if the new version doesn't come up, and release notes after every upgrade.
- **Automation:** a REST API with scoped API keys and an OpenAPI description, incoming
  webhooks that become events, and configuration export/import as YAML. See
  [docs/API.md](docs/API.md).

| Editing a board                                     | On a phone                                           |
| --------------------------------------------------- | ---------------------------------------------------- |
| ![Edit mode on a board](docs/images/board-edit.png) | ![The same board on a phone](docs/images/mobile.png) |

| Devices                                          | Alert rules                            |
| ------------------------------------------------ | -------------------------------------- |
| ![The device inventory](docs/images/devices.png) | ![Alert rules](docs/images/alerts.png) |

![Admin → System: Colony's own health](docs/images/system.png)

## Install

You need Docker with Compose v2.

```sh
curl -fsSL https://raw.githubusercontent.com/Soup9x/Colony/main/deploy/install.sh | bash
```

The installer starts Colony and prints its address and a **one-time setup code**. Open the
address, enter the code and create your account; the setup wizard does the rest. To use
Docker Compose directly, or for upgrades, backups, HTTPS and the everyday commands, see
[docs/INSTALL.md](docs/INSTALL.md) and [docs/REVERSE_PROXY.md](docs/REVERSE_PROXY.md). Signing in with
Cloudflare Access, Active Directory or RADIUS: [docs/SIGN_IN.md](docs/SIGN_IN.md).

Add hosts from **Devices → Add an agent**: Colony shows a one-line install command for each
platform ([docs/AGENT.md](docs/AGENT.md)).

## Write a module

A module is a zip with a manifest, a backend that runs in a sandboxed worker, and web
components built from Colony's design system. The SDK has a test harness that enforces the
same rules as the core, plus live reload against a running Colony.

```sh
./dev sh -c 'cd modules && node ../sdk/bin/colony.js module create my-module'
```

Start with [docs/MODULES.md](docs/MODULES.md); `modules/hello` uses every SDK feature.

## Develop

Everything runs in containers, so Docker is the only thing you need on your machine.

```sh
./dev pnpm install
./dev db up
./dev pnpm lint && ./dev pnpm typecheck && ./dev pnpm test
```

[CLAUDE.md](CLAUDE.md) lists the commands and conventions,
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains how it fits together, and
[docs/PROGRESS.md](docs/PROGRESS.md) says where things stand.

## License

[MIT](LICENSE)
