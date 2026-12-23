# The Colony agent

The agent is a small program (one static Go binary) that runs on a host and reports what its
built-in collectors see to Colony. One agent serves every module: modules ask Colony for the
collectors they need, and Colony turns those on.

- **Connects outward only.** The agent dials Colony. It never listens on a port.
- **Encrypted without setting up HTTPS.** Colony makes its own self-signed certificate on first
  start and serves agents TLS on the same port as the web UI. The install command carries that
  certificate's fingerprint, always, whichever address it uses. The agent (and the install
  scripts) accept exactly that certificate, or one the host already trusts for the server's
  name, such as a reverse proxy's real certificate (see
  [REVERSE_PROXY.md](REVERSE_PROXY.md#agents)). Nothing in Colony turns verification off.
- **Read-only by default.** Actions (such as restarting a container, from the Docker module)
  only run if you allowed actions when installing the agent, the module has the `actions`
  permission, **and** you confirm in the UI. Without the opt-in the agent refuses every action.
  It never runs arbitrary commands.
- **No code from modules.** Collectors are compiled into the agent. Modules can only switch
  them on or off and set their interval.
- **Revocable.** Each agent has its own credential. Revoking it in the UI cuts it off at once.

Collectors in v1:

- `heartbeat` (always on): online, OS, agent version, uptime.
- `docker` (on while the Docker module is installed; Linux, FreeBSD and the Docker agent, not
  Windows): every 15 seconds, the containers with their state, health, image, start time,
  restart count and policy, ports, networks, Compose project and service, CPU, memory, network
  and block I/O rates (never the environment or the command), and (measured
  in the background every 10 minutes, since Docker walks the files to do it) the size of each
  container's own layer and of its image, from the
  Docker Engine API on `/var/run/docker.sock` (or `$DOCKER_HOST` when it's `unix://`). On a
  host without Docker it reports "not available" instead of failing. Its actions are
  `start`, `stop` (10 seconds before Docker kills) and `restart` of one container by id or
  name, and nothing else: no exec, logs, create, remove or pulls.
- `system` (on while the Host stats module is installed; Linux, Windows, FreeBSD and the
  Docker agent): every 15 seconds, CPU use (share of all CPU time since the last reading),
  CPU count, load average (not on Windows), memory and swap (on Windows, the page files
  added up: their current size and what is in them), disks and network receive/send rates, plus uptime. Disks are local filesystems (on
  Windows, fixed drives); a filesystem mounted twice counts once, and a ZFS pool is one disk
  named after the pool (its datasets' data added up, plus the pool's free space). Network
  leaves out loopback and the virtual interfaces of containers, VMs, bridges, VLANs and
  tunnels, whose traffic also passes a real interface. Linux reads `/proc` and `statfs`;
  Windows uses `GetSystemTimes`, `GlobalMemoryStatusEx`, `EnumPageFiles`, `GetDiskFreeSpaceEx` and
  `GetIfTable`; FreeBSD reads sysctl (`kern.cp_time`, `vm.loadavg`, the interface MIB) and
  `getfsstat`. In the Docker agent, CPU, memory and load are the host's, disks are `/` only,
  and network is the container's own unless it runs with `--network host`. Agents older
  than this collector keep working; their hosts just don't show up in Host stats until
  they're updated.
- `speedtest` (on for the hosts where you turned it on, in Colony or on the host; off by
  default; used while the Speed test module is
  installed): every three hours, or on the schedule set in Colony (below), the internet connection's ping and jitter (a few empty
  requests), download and upload (four connections, each half for up to 8 seconds or 250 MB
  down and 100 MB up, whichever comes first), against Cloudflare's public speed test
  (`speed.cloudflare.com`, or the server in `COLONY_SPEEDTEST_URL` on the host). It is off by
  default because every run moves real data. A reconnect reports the last run again (if it is under
  30 minutes old) instead of measuring again.
  An admin can turn it on or off, change the interval (1 hour to 7 days) or pick times of day on the
  device's page, under **What this agent reads**. That works with every agent that has the
  collector: Colony lists `speedtest` in the agent's config only while a run is due. A set time missed while the host was offline is
  caught up within the hour, or skipped.
- `ups` (on the devices chosen to read a UPS on the UPS module's page, unless the host refuses
  it; no other host is involved): every 30 seconds, the UPSes added there. Colony sends the
  agent a list of what to read: NUT's `upsd` (`LIST UPS`, `LIST VAR`, port 3493) or apcupsd's
  network information server (`status`, port 3551), on the agent's own host or at a
  `host:port`, and for NUT the UPS's name if the server has several. The agent checks the list
  again before it connects anywhere, and takes at most 16. It only reads: it never logs in to
  the daemon, sets a variable or sends a UPS command, and UPS names from the daemon are
  checked before they are used in a request. `colony-agent settings --ups on` also reads every
  UPS of the daemons on that host without adding them; `COLONY_UPS_NUT` and
  `COLONY_UPS_APCUPSD` on the host say where those are, if not on `127.0.0.1`. The Docker
  agent's own localhost isn't the host's, so give an address there.
- `disks` (on while the Disks module is installed, unless the host refuses it): every five minutes, the health of the host's drives
  and storage pools. Drives come from smartmontools 7 or later (`smartctl --scan -j`, then
  `smartctl -j -n standby,255 -i -H -A -d <type> <device>` per drive: verdict, temperature,
  power-on hours, bad-sector counts, wear); ZFS pools from
  `zpool list -H -p -o name,health,size,allocated`; Linux RAID arrays from `/proc/mdstat`.
  This is the one collector that runs other programs. It runs exactly these, found in the
  system folders, with these arguments: nothing Colony sends reaches a command line, and
  the device names from smartctl's scan are checked before they are passed back to it. It
  only reads: no self-tests, no settings, no pool commands, and a drive that is spun down is
  not woken (`-n standby`). Without smartctl it still reports pools; a host with neither
  reports an empty reading, or an error if disks was turned on there. Turning the collector
  on at the host says when smartctl is missing and how to install it. Not in the Docker agent.

## Install

In Colony, open **Admin → Agents → Add an agent** (or **Install an agent** on a device page, or
the last step of the setup wizard). Pick the platform, copy the command and run it on the
host. The command contains a one-time enrollment code that works once, for 15 minutes. The
dialog shows when the agent has connected and links to its device page.

**Address agents connect to**: the host must be able to reach it. The dialog offers this
page's address and the LAN address the installer recorded (`COLONY_LAN_URL` in the install
folder's `.env`), or one you type. Colony checks the chosen address from the server (DNS, then
its own `/readyz`) and warns when it doesn't resolve or respond: a public name that works in
your browser through a hosts file, or isn't in DNS yet, won't work for agents. On the LAN,
prefer the LAN address. (Installs from before this change have no `COLONY_LAN_URL`: add
`COLONY_LAN_URL=http://<this host's IP>:<port>` to `.env`, put
`COLONY_LAN_URL: ${COLONY_LAN_URL:-}` under the `colony` service's `environment:` in
`docker-compose.yml`, and run `docker compose up -d`; or type the address in the dialog.)

Install it on the Colony host too, so Colony's own containers show up like any other host's.

The agent gets its own device in the inventory (a server, or a desktop for Windows), named
after the host. If you started from a device page, it's linked to that device instead.

Running a new install command on a host that is already enrolled with this Colony (to update
the agent by hand, or to change its options) keeps its agent and device: the agent sends the
credential it has along with the new code, and Colony keeps the same agent when that
credential is still good. A new code is always needed. A host whose agent was revoked or
deleted in Colony enrolls as a new agent.

**Allow actions** is off by default. Tick it only for hosts where you want Colony to be able to
start, stop or restart things (always after you confirm).

### Linux, Proxmox, FreeBSD

```sh
curl -fsSLk --pinnedpubkey 'sha256//…' 'https://colony.lan:8080/agent/install.sh' | sudo sh -s -- --server … --token … --fingerprint …
```

The script detects the OS and CPU, downloads the right binary from Colony, checks its SHA-256
against the value built into the script, installs it as `/usr/local/bin/colony-agent` and
runs `colony-agent install`, which enrolls and installs a service:

| System             | Service                                     | Config + credential                      |
| ------------------ | ------------------------------------------- | ---------------------------------------- |
| systemd            | `colony-agent.service` (restarts after 5 s) | `/etc/colony-agent/agent.json` (0600)    |
| OpenRC, SysV, etc. | what kardianos/service picks for the init   | `/etc/colony-agent/agent.json`           |
| FreeBSD            | rc.d `colony-agent`                         | `/usr/local/etc/colony-agent/agent.json` |

Builds: Linux amd64, arm64 and armv7; FreeBSD amd64. The agent runs as root, as a system
service does: the Docker collector needs the Docker socket, which is root-equivalent anyway.

The `--pinnedpubkey` makes curl accept only Colony's own key, so the script can't come from
anyone else even over the self-signed certificate (`-k` turns off only the CA check; curl still
enforces the pin). The script downloads the binary the same way, or with normal certificate
checks through a reverse proxy, and then checks its SHA-256. It needs curl 7.44 or newer (any
current distro; on FreeBSD, `pkg install curl`).

### Windows

Run in **Windows PowerShell as Administrator** (Windows 10/11 or Server 2016+, with .NET
Framework 4.8, which current Windows includes):

```powershell
[Net.ServicePointManager]::SecurityProtocol = …; …; iex (New-Object Net.WebClient).DownloadString('https://…/agent/install.ps1'); Install-ColonyAgent -Server … -Token … -Fingerprint …
```

It installs `%ProgramFiles%\Colony Agent\colony-agent.exe` as the **Colony Agent** Windows
service (restarts on failure, no service dependencies) and waits until the service is
running; if it doesn't stay running, the command fails and says where to look. Config:
`%ProgramData%\Colony Agent\agent.json`, with an access list of its own (SYSTEM,
Administrators and the installing user) instead of the folder's, which every user can read;
files from older versions get it when the agent next starts. Build: amd64.

The download is checked twice: the connection must be Colony's certificate (by fingerprint) or
one Windows trusts, and the file must match the SHA-256 in the script.

Rerunning the same command is safe, also after a failed install: an existing service is
removed first, and if the code was already used by the earlier attempt, the enrollment saved
then is kept. A new command (new code) enrolls again and keeps the same agent in Colony.
Tested on Windows PowerShell 5.1 in CI.

### Docker

For hosts that only run containers (or when you'd rather not install a service):

```sh
docker run -d --name colony-agent --restart unless-stopped \
  -e COLONY_SERVER='https://colony.lan:8080' -e COLONY_TOKEN='cet_…' -e COLONY_FINGERPRINT=… \
  -e COLONY_AGENT_HOSTNAME="$(hostname)" \
  -v colony-agent:/var/lib/colony-agent -v /etc/os-release:/host/etc/os-release:ro \
  ghcr.io/soup9x/colony-agent:<version>
```

It enrolls on first start and keeps its credential in the `colony-agent` volume; the token
variables are ignored after that. The hostname and `os-release` mounts let it report the
host instead of the container.

When an installed module needs the `docker` collector (the Docker module), the command also
has `-v /var/run/docker.sock:/var/run/docker.sock`: the collector lists containers through
the Docker Engine API on that socket, and, if you allowed actions, starts, stops or restarts
them after you confirm. Access to the socket amounts to control of Docker on that host, which
is why Colony only adds it when a module needs it, and why the UI says so.

The image tag is always pinned, never `latest`: a release suggests the agent of its own
version. A Colony installed with `install.sh --build` suggests `ghcr.io/soup9x/colony-agent:local`,
which the same `--build` run builds on that machine. On other hosts, build it from a clone
first: `docker build -f agent/Dockerfile -t ghcr.io/soup9x/colony-agent:local .`
(Published images are private while the repository is.)

### By hand

`colony-agent help` lists the commands:

```
colony-agent install --server URL --token TOKEN [--fingerprint SHA256] [--allow-actions]
colony-agent uninstall [--purge]      # --purge also deletes the saved credential
colony-agent enroll  …                # enroll only, no service
colony-agent run [--config PATH]      # foreground (what the service runs)
colony-agent status
colony-agent version
```

Binaries are served by Colony at `/agent/download/<os>/<arch>` (e.g. `linux/arm64`), and are
release assets on GitHub. `COLONY_AGENT_CONFIG` overrides the config path.

## Updates

Colony bundles the agent builds of its own version. When an older agent connects, Colony
offers it the update: the agent downloads the new binary from Colony, checks its SHA-256,
swaps it in and restarts. If the new version doesn't reconnect within 2 minutes, or crashes
more than 3 times in a row, it rolls back to the previous binary on its next start. The old
binary then tells Colony which version failed when it reconnects (`failedUpdate` in its
hello), Colony shows it as a failed update, and won't offer the same version again for an
hour (the **Update** button still does). Without that the offer would repeat on every
reconnect.

This is automatic by default. Turn off **Update agents automatically** under Admin → Agents
to update each agent with its **Update** button instead.

### Signed updates

An agent installs an update only if the build carries a valid **signature**: Ed25519, over
the version, the platform and the binary's SHA-256, from a key whose public half is compiled
into the agent. The Colony application never holds a signing key, so whoever takes over
Colony itself can offer an update, but not one an agent installs.

An agent refuses, and reports as **rejected**, an update that is unsigned, has a signature
that doesn't match, or isn't newer than what it runs. Colony logs each refusal (Admin →
Activity, `agent.update.rejected`). Colony doesn't offer unsigned builds at all.

There are two kinds of key:

- **Releases** (published images) are signed in CI when a release is tagged. The public keys
  are in the repository (`agent/internal/update/keys/`). The private key lives only in the
  release workflow's `COLONY_AGENT_SIGNING_KEY` secret and in the maintainer's offline
  backup, never on a Colony server. Maintainers: create the key pair once with
  `deploy/agent-signing-key.sh`, on your own machine. It writes the public key for you to
  commit and can store the private key as the repository secret with `gh`. The release
  workflow refuses to publish an image without signed agent builds.
- **A build from a clone** (`install.sh --build`, and its "Update now") signs with a key of
  its own: `agent-signing.key` in the install folder, next to `.env`, readable only by the
  folder's owner. The installer (or the updater, whichever builds first) creates it; nothing
  ever replaces it. The build reads it as a BuildKit secret, so no image contains it, and the
  Colony container never sees that folder. Its public half is compiled into the agents of
  that build, so they accept the next build of the same install and nothing else. Agent
  builds are numbered `0.0.0-dev.<n>`, where `n` counts the commits that changed the agent,
  so an agent only updates when its own code did.

What this means for a build from a clone:

- Whoever is root on the Colony host (or in the `docker` group there) can read that key, and
  so can get a binary onto every agent that updates itself. With published images even they
  can't. If that matters, turn self-update off on those hosts (below).
- Agents installed before the key existed (version `0.0.0-dev`) have no key and refuse
  updates, shown as **rejected**: run a new install command on them once.
- An install that was built before this existed gets its key from the next
  `install.sh --build`, or from the second "Update now" (the first one still runs the old
  updater).
- Keep `agent-signing.key` when you move the install folder. If it is lost, a new one is made
  at the next build, and every agent has to be installed again once to trust it.
- Forks and plain `docker build` runs have no key: their agents are updated with a new
  install command.

### Per-host settings: self-update and actions

Each host decides for itself, and Colony can't change it:

- **Self-update**: on by default. Untick **Let this agent update itself** in the install
  dialog (`--no-self-update`, `-NoSelfUpdate`) to keep an agent at its version until you run
  a new install command.
- **Actions** (like restarting a container): off unless installed with `--allow-actions`.

Change them later on the host (as root/Administrator); the service restarts:

```
colony-agent settings                              # show them
colony-agent settings --self-update off --actions off
colony-agent settings --speedtest off               # never measure the connection here
colony-agent settings --ups off                     # never read a UPS from here
colony-agent settings --disks off                   # never read drive health and pools here
```

- **Speed test, UPS and disks** take `auto`, `on` or `off`. `auto`, the default, leaves it to
  Colony: disks are read while the Disks module is installed, the speed test runs where an
  admin turned it on (device page, **What this agent reads**), and a UPS is read by the
  device chosen on the UPS page. `off` is a
  lock: the agent doesn't have the collector at all, whatever Colony asks. `on` turns it on
  from the host. The Docker agent takes `COLONY_SPEEDTEST` and `COLONY_UPS` as `1` or `0`.
  Installing the agent again keeps these choices. An agent from before `auto` existed didn't
  record an `off`, so set it again after the update on a host that must refuse.

What this allows someone who takes over Colony: reading drive health, running speed tests
(at most one every 30 minutes), and, through the UPS list, making an agent open connections to
addresses it can reach and learning whether something answers there. All of it only on hosts
that don't refuse. An agent sends only NUT's or apcupsd's fixed read requests to such an
address, and passes on only what reads as a UPS or a NUT error. Not running commands: the
programs and arguments stay fixed in the agent.

**Domain controllers**: an agent that finds itself on a domain controller (Windows Server
with the AD DS role, or a Samba AD DC) turns both off, whatever the install command said.
Speed test, UPS and
disks count as refused there until they are set to `on`.
Only `colony-agent settings` on that host turns any of these on. The device page shows the
role and both settings.

The Docker agent doesn't update itself: pull the new image and recreate the container.

Colony and the agent speak a numbered protocol. An agent outside the range Colony supports
shows as **Needs update** (degraded) until it's updated.

## Status, devices and the timeline

An agent reports `agent:<id>` status into the status model: up while connected, down when it
disconnects. Its device shows that status (and any problems below it), the agent's details
(system, uptime, version, service type, whether actions are allowed), sections that modules add
to device pages, and a timeline of what happened to the device and its agent.

### What an agent reads

A device's page is where a host is run from: its Agent card has **Update**, **Reinstall or
change options** and **Revoke**, and next to it **What this agent reads** lists every
collector with where it stands:

- **On:** an installed module uses it, with the time of the last reading and its error if it
  failed (for example "smartctl isn't installed").
- **Available:** the agent can read it, but no installed module uses it, or (UPS) this device
  wasn't chosen to read one.
- **Refused by the host:** the host has it turned off, and Colony can't change that. The panel
  shows the command that allows it.
- **Off on the host:** an agent older than this change, where speedtest, ups and disks are
  switched on from the host itself. The panel shows the command to run there (`colony-agent settings --<name> on`,
  or `-e COLONY_<NAME>=1` for the Docker agent).
- **Agent too old** / **Not available:** update or reinstall the agent, or use the agent on
  the host instead of the Docker one.

A host has one name, its device's. Admin → Agents is the list of all of them: state,
version, what each reads, and what an installed module is still waiting for.

## Revoke and uninstall

- **Revoke** (Admin → Agents): the agent is disconnected and its credential stops working. It
  keeps retrying slowly but can't get back in. The device and its history stay. A revoked agent
  can then be **removed** from the list.
- **Uninstall** on the host: `sudo colony-agent uninstall --purge` (Windows:
  `& "$env:ProgramFiles\Colony Agent\colony-agent.exe" uninstall --purge` as Administrator,
  then delete the folder). For Docker: `docker rm -f colony-agent && docker volume rm colony-agent`.

To move an agent to a new Colony, uninstall with `--purge` and install with a command from the
new one.

## Troubleshooting

- **"certificate doesn't match the pinned fingerprint and isn't trusted by this system"**: the
  agent reached something that is neither this Colony nor a server with a certificate the
  host trusts (a proxy with a self-signed certificate, or Colony's certificate was replaced
  by deleting `<data>/certs`). Reinstall with a fresh command.
- **Colony's log says the agent certificate can't be read or used**: Colony only makes a
  certificate when `<data>/certs/agent.crt` doesn't exist. A damaged or unreadable one is
  never replaced, because every agent pins it: restore `agent.crt` and `agent.key` from a
  backup or fix their permissions. Until then Colony serves plain HTTP only and agents can't
  connect.
- **"x509: certificate signed by unknown authority"** during enrollment: the command had no
  fingerprint (commands from before this fix, or typed by hand). Copy a new command from
  Colony; every generated command carries it.
- **curl exit code 90**: the same thing, during install: curl refused the certificate.
- **"Colony rejected this agent"**: it was revoked, or the enrollment code was used or expired.
  Make a new command.
- **"Couldn't get the installer from …"** or **"this host can't reach …"**: the host can't open a
  connection to the address in the command, before any certificate is checked. A VPN often
  blocks LAN addresses. Pick Colony's public https address under **Address agents connect to**
  (see [REVERSE_PROXY.md](REVERSE_PROXY.md#cloudflare-tunnel)), or allow LAN access in the VPN.
- **"something in front of Colony answered instead of Colony"**: a sign-in page (Cloudflare
  Access) or a bot check sits in front of that address. Let `/agent/` through without it.
- **Stays "Waiting for the agent to connect"**: the host can't reach the address in the
  command. Pick another one under **Address agents connect to** (the dialog warns when Colony
  itself can't reach it) and run the new command.
- **Windows: "The dependency service does not exist"**: an agent installed before this fix
  registered Linux-only dependencies. Rerun a new install command; it replaces the service.
- Logs: `journalctl -u colony-agent` (systemd), `%ProgramData%\Colony Agent\agent.log`
  (Windows), or `docker logs colony-agent`.

## For developers

- Code: `agent/` (`cmd/colony-agent`, `internal/{agent,collectors,config,protocol,transport,update}`).
  Tests: `./dev go test ./...`.
- Gateway: `core/src/agents/` (certificate, TLS sniffing on the web port, enrollment, sessions,
  builds, install scripts) and `core/src/server/routes/agents.ts`.
- Protocol (JSON over WebSocket at `/agent/connect`, `Authorization: Bearer <id>.<secret>`):
  the agent sends `hello` (protocol, version, OS, collectors, `selfUpdate`,
  `domainController`), Colony replies `config`
  (enabled collectors + intervals); then `sample`, `action.request`/`action.result`,
  `update.offer` (with `signature`)/`update.status` (`rejected` when the agent refuses it).
  Types: `agent/internal/protocol`.
- Signing: `agent/internal/update/signature.go` (message format, verification),
  `agent/cmd/colony-sign` (signs `builds.json` in `deploy/build-agents.sh` when
  `COLONY_AGENT_SIGNING_KEY_FILE` is set; `-pubkey` prints the key's public half). A build
  from a clone: `updater/src/agentKey.ts` (the install's key), `COLONY_AGENT_LOCAL_KEY` in
  `deploy/build-agents.sh` (compiles its public half in as `keys/local-install.pem`), and
  the build arguments `COLONY_AGENT_VERSION` / `COLONY_AGENT_KEY_ID` that `install.sh` and
  the updater pass.
- A module asks for a collector with `requires.collectors` (e.g. `{"docker": ">=1"}`) and
  receives samples through the core (`agent.sample` events, only for collectors in its
  `permissions.agentCollectors`). Its action handlers reach agents with `ctx.agents.act`,
  which the core allows only while an action the user confirmed is running.
- Docker collector: `agent/internal/collectors/docker.go` (plain `net/http` over the Unix
  socket; tests run a fake Engine API on a socket).
