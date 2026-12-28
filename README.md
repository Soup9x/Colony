# Colony

A self-hosted dashboard for your homelab. Colony is a small core (boards, devices, alerts,
users, backups, updates) plus **modules** you install at runtime. A lightweight **agent**
reports from each host. One command installs it, and your first board is up within five
minutes.

![A Colony board: clocks, search, app tiles, what needs attention, hosts, a calendar, to-dos and notes](docs/images/board.png)

## Install

You need a Linux machine (amd64 or arm64) with [Docker](https://docs.docker.com/engine/install/)
and Compose v2.

**1. Run the installer.** It asks for a folder (`/opt/colony`) and a port (`8080`), starts
Colony, and prints its address and a one-time **setup code**.

```sh
curl -fsSL https://raw.githubusercontent.com/Soup9x/Colony/main/deploy/install.sh | sudo bash
```

**2. Open the address** in your browser and enter the setup code. The wizard creates your
admin account, gives you a recovery kit (keep it: without it, the passwords and keys in a
backup can't be restored) and fills a first board.

**3. Add your hosts.** Go to **Devices → Add an agent**, pick the platform, and run the command
it shows on that host. Then pick more modules under **Admin → Marketplace**.

| To…                   | Do this                                                                           |
| --------------------- | --------------------------------------------------------------------------------- |
| Update                | **Admin → Updates → Update now**. It backs up first, and rolls back if it fails   |
| See the setup code    | `docker exec colony colony setup-code`                                            |
| Reset a lost password | `docker exec colony colony reset-admin`                                           |
| Use HTTPS             | Put a reverse proxy or tunnel in front: [REVERSE_PROXY.md](docs/REVERSE_PROXY.md) |

<details>
<summary><b>Install with Docker Compose instead</b></summary>

```sh
mkdir colony && cd colony
curl -fsSLO https://raw.githubusercontent.com/Soup9x/Colony/main/deploy/docker-compose.yml
docker compose up -d
docker logs colony        # shows the setup code
```

Then open `http://<this-machine>:8080`. "Update now" needs a few lines in `.env`:
[INSTALL.md](docs/INSTALL.md#with-docker-compose).

</details>

<details>
<summary><b>Run the newest code instead of the latest release</b></summary>

The installer above installs the latest release. To follow `main`, build from a clone. "Update now"
then fetches and builds the newest commit.

```sh
git clone https://github.com/Soup9x/Colony.git && cd Colony
sudo ./deploy/install.sh --build
```

</details>

Everything else (settings, updates, backups, uninstalling, troubleshooting) is in
[docs/INSTALL.md](docs/INSTALL.md).

## What it does

- **Boards** you arrange in the browser: drag, resize, sections, per-board themes and
  backgrounds, undo and revision history, a phone layout, full screen for a second
  monitor, playlists that show boards in turn, a phone remote for them, and public kiosk links for wall displays. Choose
  who sees and who edits each board. A Homarr configuration can be imported.
- **Devices and agents:** one inventory of hosts and devices, with a page for each. The Go agent
  (Linux, Windows, FreeBSD, or a container) connects outward only, and runs nothing but the
  built-in actions a host allows, after you confirm them. It never runs arbitrary commands.
- **Alerts and notifications:** rules on metrics, status and events, with maintenance windows,
  and quiet for whatever sits behind a device that is down. They go to Microsoft Teams, Slack,
  Discord, email or your phone (ntfy).
- **Search everything** with Ctrl/Cmd+K: boards, devices, containers, and actions with
  parameters.
- **Sign-in your way:** passwords with two-factor codes and passkeys, or Cloudflare Access,
  LDAP / Active Directory and RADIUS ([SIGN_IN.md](docs/SIGN_IN.md)). Session limits, and a log
  of who signed in from where.
- **Safe to run:** setup needs a one-time code and there's never a default password. Secrets are
  encrypted at rest and never sent back to the browser. Modules run sandboxed, each in its own
  process, with only the network access and data you approve.
- **Easy to keep:** scheduled backups with restore from the UI, one-click updates with
  rollback, and release notes after every upgrade.
- **Automations:** when something happens, do something about it. A game server that fails is
  restarted and you hear about it, or a screen switches to another board when a race starts.
- **API:** a REST API with scoped keys and an OpenAPI description, incoming webhooks that
  become events, and configuration export and import as YAML ([API.md](docs/API.md)).

| Devices                                                                        | Calendar and reminders                                         |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| ![The device list with CPU, memory, disk and network](docs/images/devices.png) | ![A month with to-dos and reminders](docs/images/calendar.png) |

| Editing a board                                     | On a phone                                           |
| --------------------------------------------------- | ---------------------------------------------------- |
| ![Edit mode on a board](docs/images/board-edit.png) | ![The same board on a phone](docs/images/mobile.png) |

| Containers                                                 | Alert rules                            |
| ---------------------------------------------------------- | -------------------------------------- |
| ![Containers on a Docker host](docs/images/containers.png) | ![Alert rules](docs/images/alerts.png) |

## Modules

Apps, Essentials and Needs attention are installed for you. The rest are one click away under
**Admin → Marketplace**, which also brings new versions, signed, between Colony releases.

| Module                                    | What it adds                                                                        |
| ----------------------------------------- | ----------------------------------------------------------------------------------- |
| [Apps](modules/apps)                      | Tiles for your services, with a live status dot                                     |
| [Essentials](modules/essentials)          | Clock, weather, search, bookmarks, notes, web page, RSS, calendar feeds, image      |
| [Needs attention](modules/attention)      | One list of everything that is wrong right now                                      |
| [Host stats](modules/hosts)               | CPU, memory, disk and network of every host, with history                           |
| [Docker](modules/docker)                  | Containers on every host; start, stop and restart them                              |
| [Virtual machines](modules/vms)           | Virtual machines on Proxmox and VMware ESXi: load, problems, start and shut down    |
| [Disks](modules/disks)                    | Drive health (SMART), ZFS pools and Linux RAID                                      |
| [Pulse](modules/pulse)                    | Uptime of your services: web, ping, port and DNS                                    |
| [Speed test](modules/speedtest)           | Your internet connection, measured on a schedule                                    |
| [UPS](modules/ups)                        | Battery, runtime and load, from NUT or apcupsd                                      |
| [UniFi](modules/unifi)                    | Your UniFi network and cameras: what is offline, clients, traffic, live video       |
| [Cloudflare](modules/cloudflare)          | Whether your tunnels are up, and when certificates and domains expire               |
| [Tailscale](modules/tailscale)            | Which machines are online, whose key expires, and the networks and exit nodes       |
| [Stratum](modules/stratum)                | Switches, firewalls and Wi-Fi, from a Stratum server                                |
| [Media](modules/media)                    | Plex, Jellyfin, Tautulli, Tracearr, Sonarr, Radarr, Seerr, Prowlarr and qBittorrent |
| [Riskwatch](modules/riskwatch)            | Live games and server health from a Riskwatch server                                |
| [Player for Spotify](modules/spotify)     | What is playing, with playback buttons                                              |
| [Steam](modules/steam)                    | What your friends are playing, and which wishlist games are on sale                 |
| [Xbox](modules/xbox)                      | Which friends are online, and what they are playing                                 |
| [Playtime](modules/playtime)              | Your hours by game and by week, across Steam and Xbox                               |
| [News](modules/news)                      | Headlines from the news sites and blogs you choose, in one list                     |
| [Stocks and crypto](modules/markets)      | A watchlist with the day's moves, and the crypto in your Robinhood account          |
| [AMP game servers](modules/amp)           | Your game servers in AMP: who is playing, with start, stop and restart              |
| [Palworld](modules/palworld)              | A Palworld server: frame rate, who is playing and where, with announce and save     |
| [Pitwall](modules/pitwall)                | Formula 1: countdown to the next session and the standings, from a Pitwall server   |
| [Ford car](modules/ford)                  | Gas, range, mileage, tires and status of your Ford                                  |
| [Commute](modules/commute)                | The drive to work with traffic right now, next to your car's gas level              |
| [Home Assistant](modules/home-assistant)  | Lights you can switch and dim, room temperatures, doors, batteries and more         |
| [Morning brief](modules/brief)            | Weather, your day, the car and what broke overnight, on one card                    |
| [Severe weather](modules/severe-weather)  | Official US weather warnings for your area, on the board and as notifications       |
| [Bambu Lab](modules/bambu)                | 3D printers: progress, time left, filament and the camera                           |
| [Claude Code](modules/claude-code)        | Which agents are working or need you, tokens per project, and your plan's limits    |
| [Calendar and reminders](modules/planner) | Calendar, to-dos and notes per person, with Google Calendar both ways               |
| [GitHub](modules/github)                  | Open pull requests, failed checks and new releases of your projects                 |
| [Local AI](modules/local-ai)              | Ask your own model: Ollama or any OpenAI-compatible server                          |

## Write a module

A module is a zip with a manifest, a backend that runs in a sandboxed worker, and web
components built from Colony's design system. The SDK has a test harness that enforces the
same rules as the core, plus live reload against a running Colony. In a clone:

```sh
./dev pnpm install && ./dev sh -c 'pnpm --filter @colony/sdk build'   # once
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

[CLAUDE.md](CLAUDE.md) lists the commands and conventions.

## Documentation

| For running Colony                                                  | For working on it                                      |
| ------------------------------------------------------------------- | ------------------------------------------------------ |
| [Install, update, back up](docs/INSTALL.md)                         | [Architecture](docs/ARCHITECTURE.md)                   |
| [Agents](docs/AGENT.md)                                             | [Writing a module](docs/MODULES.md)                    |
| [Reverse proxy, HTTPS and Cloudflare Tunnel](docs/REVERSE_PROXY.md) | [Progress and decisions](docs/PROGRESS.md)             |
| [Ways to sign in](docs/SIGN_IN.md)                                  | [Specification](docs/SPEC.md) and [plan](docs/PLAN.md) |
| [Themes and custom CSS](docs/THEMING.md)                            | [v1 checklist and releasing](docs/V1_CHECKLIST.md)     |
| [API and webhooks](docs/API.md)                                     | [iPhone and CarPlay widget](docs/PHONE_WIDGET.md)      |

## License

[MIT](LICENSE)
