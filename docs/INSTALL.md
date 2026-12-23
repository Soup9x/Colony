# Installing Colony

You need a Linux machine (amd64 or arm64) with
[Docker](https://docs.docker.com/engine/install/) and Compose v2 (`docker compose version`).

| Way                                       | Choose it when                                                |
| ----------------------------------------- | ------------------------------------------------------------- |
| [Installer](#installer) (recommended)     | You want the latest release, with updates from the web UI     |
| [Docker Compose](#with-docker-compose)    | You prefer to manage the Compose file yourself                |
| [From a clone](#from-a-clone-newest-code) | You want the newest code on `main`, or you're changing Colony |

Also here: [first steps](#first-steps), [everyday tasks](#everyday-tasks),
[updating](#updating-from-the-web-ui), [upgrading by hand](#upgrading), [backups](#backups),
[uninstalling](#uninstalling) and [troubleshooting](#troubleshooting).

## Installer

```sh
curl -fsSL https://raw.githubusercontent.com/Soup9x/Colony/main/deploy/install.sh | sudo bash
```

It asks for an install folder (default `/opt/colony`) and a port (default `8080`), starts
Colony, and prints the URL and a **one-time setup code**. You can leave out `sudo` if your user
can use Docker and write to the install folder. With it, `.env` belongs to root, so put `sudo`
in front of the `docker compose` commands on this page too.

Without questions: `... | sudo bash -s -- --dir /opt/colony --port 9000 --yes`

| Option          | What it does                                                         |
| --------------- | -------------------------------------------------------------------- |
| `--dir DIR`     | Install folder                                                       |
| `--port PORT`   | Web port. On an existing install: change the port                    |
| `--version TAG` | An exact version such as `1.1.0` instead of the latest 1.x           |
| `--build`       | Build from this clone, see [From a clone](#from-a-clone-newest-code) |
| `--yes`         | Ask nothing: use the options given and the defaults                  |

Running it again on an existing install changes nothing by itself: it offers to show the setup
code or change the port.

**One Colony per machine.** Every install is the same Compose project (`colony`: the
containers `colony`, `colony-db`, `colony-updater` and their volumes), whatever its folder.
If one is already there, the installer stops before changing anything when you give it
another folder, and says where the existing install is: a second `.env` with new secrets
would lock the first Colony out of its database. Run it with `--dir <that folder>` instead.
To move an install, move its folder (`docker-compose.yml`, `.env` and, for a build from a
clone, `agent-signing.key`) and use `--dir` with the new place.

## With Docker Compose

```sh
mkdir colony && cd colony
curl -fsSLO https://raw.githubusercontent.com/Soup9x/Colony/main/deploy/docker-compose.yml
docker compose up -d
docker logs colony        # shows the setup code
```

Then open `http://<this-machine>:8080`. No `.env` is needed: Colony makes its own master key in
its data volume, and the database is reachable only from Colony. For another port or other
settings, put them in a `.env` file next to `docker-compose.yml` (all of them are in
[`.env.example`](../deploy/.env.example)) and run `docker compose up -d` again. Choose
`COLONY_DB_PASSWORD` and `COLONY_MASTER_KEY` before the first start or not at all: the database
and the stored secrets keep the ones they were made with.

**Update now** in the web UI needs the updater, which is off until you add this to `.env`. Run
it once, in the folder with `docker-compose.yml`, with the version you run:

```sh
cat >> .env <<EOF
COLONY_VERSION=1.1.0
COLONY_INSTALL_DIR=$PWD
COMPOSE_PROFILES=updater
COLONY_UPDATER_TOKEN=$(openssl rand -hex 32)
EOF
docker compose up -d
```

Without `COLONY_VERSION`, Colony follows the latest 1.x, and this upgrades it:
`docker compose pull && docker compose up -d`.

## From a clone (newest code)

```sh
git clone https://github.com/Soup9x/Colony.git && cd Colony
sudo ./deploy/install.sh --build
```

This builds the images on your machine instead of downloading them (Colony's, the updater's, and
the Docker agent's `ghcr.io/soup9x/colony-agent:local`), which takes a few minutes. Keep the
clone: such an install follows `main` instead of the releases, and "Update now" builds from it
([details](#installs-built-from-a-clone-installsh---build)). An install made one way can't be
switched to the other by running the installer again.

## First steps

1. **Open the address and enter the setup code.** It proves that you're the one who installed
   Colony, and works once. The wizard then creates your admin account.
2. **Save the recovery kit** it shows. A backup holds your passwords and keys encrypted; without
   the kit (or the master key in `.env`) they can't be read again.
3. **Add your hosts**, the Colony machine too: **Devices → Add an agent**
   ([AGENT.md](AGENT.md)).
4. **Pick modules** under **Admin → Marketplace**, then add their widgets with **Edit** on a board.
5. **Turn on 2FA** under **Settings → Security**, and set up HTTPS
   ([REVERSE_PROXY.md](REVERSE_PROXY.md)) before you reach Colony from outside your network.
6. **Keep a backup elsewhere:** Colony backs up every night, but on the same machine.
   [Backups](#backups) shows how to copy them to a NAS.

## Everyday tasks

| Task                  | How                                                                            |
| --------------------- | ------------------------------------------------------------------------------ |
| Show the setup code   | `docker exec colony colony setup-code` (also in `/data/setup-code.txt`)        |
| Change the port       | Edit `COLONY_PORT` in `.env`, then `docker compose up -d`, or re-run installer |
| Upgrade               | Admin → Updates → **Update now**, or see [Upgrading](#upgrading) below         |
| Back up / restore     | `docker exec colony colony backup create`, see [Backups](#backups)             |
| Forgot admin password | `docker exec colony colony reset-admin [username]` (also turns its 2FA off)    |
| See the logs          | `docker logs colony`, and per module under Admin → Modules                     |
| Start without modules | Set `COLONY_SAFE_MODE=1` in `.env`, then `docker compose up -d`                |
| HTTPS / reverse proxy | See [REVERSE_PROXY.md](REVERSE_PROXY.md)                                       |
| Other ways to sign in | Cloudflare Access, LDAP, RADIUS: see [SIGN_IN.md](SIGN_IN.md)                  |

## Checking for updates

**Admin → Updates** compares this Colony with GitHub every 6 hours (or on **Check now**) and
shows what changed: for a build from a clone, how many commits it is behind `main` with the
merged pull requests; for a published image, the newer release and its notes. A badge in the
top bar tells admins when there is one. The page also shows the exact upgrade command for
your install (with your folders) and the backup command; **Admin → About** shows the commit
the running image was built from.

The check needs no account. For a **private fork** it needs a **GitHub token**: create a
[fine-grained personal access token](https://github.com/settings/personal-access-tokens/new)
with access to only that repository and the repository permission
**Contents: Read-only** (nothing else), and paste it under Admin → Updates. Colony stores it
encrypted and never shows it again. If a check fails, the page says why (no token, token
rejected, no access, rate limit, GitHub unreachable).

## Updating from the web UI

For installs that run the **published images**, Admin → Updates has **Update now** once a
newer release is out. After you confirm:

1. Colony asks the updater whether it can take the update (if not, the page says why at
   once and nothing has happened), then backs up its database and data files (see
   [Backups](#backups)).
2. The **updater** downloads the new version. If that fails, nothing has changed.
3. It sets `COLONY_VERSION` in `.env` to the new version and restarts Colony on it. Colony is
   unavailable for a minute or two, longer if the database needs changes; the page reconnects
   by itself and then shows the release notes.
4. If the new version doesn't become healthy (it keeps crashing, or isn't ready within 15
   minutes), the updater puts the previous `COLONY_VERSION` back, and the previous version
   restores the backup from step 1 when it starts. The page says what happened and shows the
   last lines of the log.

After an update that worked, the updater removes the previous version's Colony and updater
images (after one that was rolled back: the images of the version that didn't start), so
they don't pile up. It removes only those, by name, never anything else on the machine.

### Installs built from a clone (`install.sh --build`)

Here **Update now** follows `main`: once Colony's update check finds new commits on GitHub,
the button reads "Update now (N new commits)". After you confirm:

1. Colony checks GitHub again (so you get whatever `main` is now), asks the updater whether
   the clone is ready (see below), and backs up.
2. The updater fetches `main` into your clone and fast-forwards it to that commit. If the
   fetch fails, nothing has changed.
3. It builds the new Colony image from the clone (a few minutes; Colony keeps running), then
   the updater's and the Docker agent's images. The agent builds inside the Colony image are
   signed with this install's own key (`agent-signing.key` in the install folder; see
   [AGENT.md](AGENT.md#signed-updates)), so your agents update themselves afterwards. If Colony's build fails, the clone goes back
   to where it was and nothing else has changed.
4. It restarts Colony on the new image and waits for it to become healthy.
5. If it doesn't, the updater tags the previous image as `:local` again, moves the clone back,
   restarts Colony on it, and the backup from step 1 is restored. The page shows what happened.

The updater only ever moves the clone forward along `main`, so it refuses when the clone is
on another branch, has uncommitted changes to tracked files, or isn't at the commit Colony
was built from (for example after a `git pull` by hand). It says so before anything
happens: no backup is made, nothing is changed, Admin → Updates shows why, and the commands
below still work. Untracked files in the clone are left alone. Git runs as the clone's
owner, so file ownership doesn't change. For a private repository it uses the GitHub token
saved for the update check (it needs "Contents: read"); the token is used for that one
fetch and never stored by the updater.

**A clone that fetches over SSH** (`git@github.com:…`) is refused the same way: the updater
has no SSH keys. Let the clone fetch over HTTPS, and keep pushing over SSH if you like:

```sh
git -C <clone> remote set-url origin https://github.com/<owner>/<name>.git
git -C <clone> remote set-url --push origin git@github.com:<owner>/<name>.git
```

The previous image stays as `<image>:local-previous` (what a rollback uses, and what you
can go back to by hand). The images older than that, which no name points at any more, are
removed after the update, as is the image of a build that was rolled back. Docker's build
cache is shared with everything else you build on the machine, so the updater leaves it
alone; `docker builder prune` clears it when it grows.

**Turn it on** for a `--build` install from before the updater: run the upgrade once more by hand
(`cd <clone> && git pull && ./deploy/install.sh --build --dir <install folder>`). The
installer adds `COMPOSE_PROFILES=updater`, `COLONY_UPDATER_TOKEN` and `COLONY_SOURCE_DIR`
(the clone) to `.env`, and replaces `docker-compose.yml` with the version that mounts the
clone into the updater (keeping the old one as `docker-compose.yml.bak`). Fresh `--build`
installs have it on from the start. The installer needs to write `.env`, so run it as the
user who owns the install folder, or with `sudo`.

Every update and its result are in the activity log (`update.install`, `backup.create`,
`backup.restore`).

Upgrading any other way (`docker compose pull && docker compose up -d`, or
`install.sh --build`) is noticed when Colony starts on the new version: admins get the same
"Updated to …" notice in the top bar and on Admin → Updates, with the release notes once
Colony's update check has fetched them (activity: `update.detected`).

**The updater** is a second, small container (`colony-updater`, in the same
`docker-compose.yml`). It's the only container with access to Docker (the socket), so
Colony itself never has it. It has no published port, answers only Colony (with a token they
share through `.env`), and runs one fixed procedure per kind of install: download, switch
`COLONY_VERSION`, wait for health, and roll back; or, for a build from a clone, fetch `main`,
build, switch, wait for health, and roll back. It can't run anything else: it takes only
commit ids and version numbers, never commands, branches or image names. It mounts the install
folder (to edit `COLONY_VERSION` in `.env`), the data volume (backups and the restore
request) and, for builds from a clone, the clone (`COLONY_SOURCE_DIR`).

- It's on when `.env` has `COMPOSE_PROFILES=updater` and a `COLONY_UPDATER_TOKEN`; the
  installer adds both (and `COLONY_SOURCE_DIR` for `--build` installs).
- **Turn it off:** delete the `COMPOSE_PROFILES=updater` line, then
  `docker compose up -d --remove-orphans`. Admin → Updates then shows only the commands.
- **Turn it on** for an install made without the installer: see
  [With Docker Compose](#with-docker-compose).
- If you use **private** images (a fork or a mirror), the updater can't download them (the registry login lives
  in your user's Docker config, not in the container): Update now then stops at step 2 with
  nothing changed, and you upgrade by hand as below.
- **`docker-compose.yml` is yours**: no update replaces it (neither Update now nor the
  commands below), so a change to it in a newer version (a new setting passed to a
  container, a new service) doesn't arrive by itself.
  To take the new file, in the install folder:

  ```sh
  cp docker-compose.yml docker-compose.yml.bak
  curl -fsSL -o docker-compose.yml https://raw.githubusercontent.com/Soup9x/Colony/v<your version>/deploy/docker-compose.yml
  docker compose up -d   # builds from a clone: cp <clone>/deploy/docker-compose.yml . instead of curl
  ```

  Put back anything you had added yourself (a backup share, for example) from the `.bak`.
  `.env` stays as it is.

## Upgrading

Colony keeps everything in its Docker volumes and `.env`; an upgrade only replaces the
`colony` image. On start, the new version takes its own database backup (`pg_dump`, in the
data volume under `/data/backups`) before applying any new migrations, and migrates nothing
if that backup fails. The updater can do all of this for you
([above](#updating-from-the-web-ui)); by hand:

### 1. Back up the database

```sh
docker exec colony-db sh -c 'pg_dumpall -U "$POSTGRES_USER"' > ~/colony-backup-$(date +%F).sql
```

The dump includes secrets, encrypted with the master key from `.env` (also in your recovery
kit). Keep both: the dump is no use without the key.

### 2. Upgrade

Which command depends on how you installed. Admin → Updates shows the right one with your
folders; so does the installer at the end. `COLONY_VERSION=local` in `.env` means you built
from a clone.

**Published images (GHCR):** `.env` pins the exact version (`COLONY_VERSION=1.0.0`; the
installer pins `1`, "the latest 1.x", to the version it pulled), so an upgrade sets the new
one first (`docker compose pull` alone changes nothing). For example, to 1.1.0:

```sh
cd /opt/colony && sed -i 's/^COLONY_VERSION=.*/COLONY_VERSION=1.1.0/' .env && docker compose pull && docker compose up -d
```

**Built from a clone** (`./deploy/install.sh --build`): there is nothing to pull, so update
the clone and run the installer again with `--build` and your install folder:

```sh
cd <your clone> && git pull && ./deploy/install.sh --build --dir /opt/colony
```

On an existing install this rebuilds the image from the clone and restarts Colony. It leaves
`.env`, `docker-compose.yml` and the data volumes as they are. If `.env` belongs to root
(you installed with `sudo`), run the installer part with `sudo`; keep `git pull` as yourself.

### 3. Check

`docker logs colony` shows the backup and migration lines, then `colony ready`. Sign in and
check your boards.

### If something goes wrong

Go back to the previous version (`COLONY_VERSION` in `.env`, or `git checkout` the previous
commit in your clone and `install.sh --build` again) and restore the backup Colony made
before the update ([Backups](#backups)). Keep the dump and the `.env` (or recovery kit), and
don't delete any volumes.

## Backups

A Colony backup is a folder in the data volume, `/data/backups/<id>/`: the database
(`pg_dump`) and the data files that belong with it (installed modules, uploads, the agent
certificate), with a manifest and checksums. The master key is **not** in it: keep your
recovery kit (or `.env`) safe separately. Colony makes one before every update from the web
UI and keeps the last 3 of those.

```sh
docker exec colony colony backup list               # newest first
docker exec colony colony backup create             # one now
docker exec colony colony backup restore <id>       # restored at the next start:
docker compose up -d --force-recreate colony        #   ...which this is
```

A restore replaces the database and those files with the backup; anything newer is lost.
It's done before migrations and before modules start, into a new database that replaces the
current one only if the restore worked; if it fails, Colony doesn't start (the current
database is untouched) and `docker logs colony` says why.

If Colony itself doesn't start (so `docker exec` can't reach it), run the command in a
one-off container from the install folder instead:
`docker compose run --rm --no-deps colony colony backup restore <id>`.

### From the web UI

**Admin → Backups** shows every backup, makes one on demand (**Back up now**) and runs
**scheduled backups**: every day at 03:00 in Colony's time zone by default, keeping the
newest 7 (manual ones: 10, pre-update: 3). The `backup` status turns degraded when a
scheduled backup is overdue and down when one failed, so an alert rule can watch it.

**Restore** asks for your password, makes a backup of the current state first (so the
restore can be undone), then stops Colony; Docker's restart policy (`unless-stopped` in the
Compose file) starts it again, and it restores at that start. The page reloads by itself
when Colony is back. Without a restart policy, start Colony again yourself.

**A copy on another disk or a NAS:** mount the folder into the `colony` container under
`/backups`, `/mnt` or `/media`, then enter it under **Also copy to**. Each backup is copied
there too, with the same retention. The container runs as user `node` (uid 1000), which
must be able to write to it:

```yaml
# docker-compose.yml, service colony:
volumes:
  - colony-data:/data
  - /mnt/nas/colony-backups:/backups # this host's folder : the container's
```

Restores always use the copy in the data folder; to restore from the share, copy the backup
folder back into `/data/backups/` first.

## Uninstalling

This **deletes everything**: boards, settings, history and the backups in the data volume. Copy
out what you want to keep first.

```sh
cd /opt/colony && docker compose down -v
```

Then delete the install folder (and the clone, if you built from one). Without `-v` the
containers go but the data stays, and `docker compose up -d` brings Colony back.

Agents are separate: on each host, run `sudo colony-agent uninstall --purge`
([AGENT.md](AGENT.md#revoke-and-uninstall) has Windows and Docker).

## Troubleshooting

- **The page doesn't open.** `docker ps` should show `colony` as healthy. If it does, check that a
  firewall on the machine lets the port through. If it doesn't, `docker logs colony` says why.
- **"Port … is already in use".** Something else has the port: choose another with `--port`.
- **"There is already a Colony on this machine".** Containers or volumes of an earlier install are
  still there. The message lists them, and how to use that install or start over.
- **Colony didn't become healthy in time.** Look at `docker logs colony`, and `docker logs
colony-db` for the database. On a slow disk the first start can take longer than the installer
  waits; run the installer again to see the address and code.
- **A module keeps Colony from working.** Set `COLONY_SAFE_MODE=1` in `.env`, run
  `docker compose up -d`, and remove the module in Admin → Modules. Then set it back to `0`.
- **"Blocked a cross-site request"** behind a proxy: see
  [REVERSE_PROXY.md](REVERSE_PROXY.md#checking-it).
- **Update now is missing or refused.** Admin → Updates says why, and shows the command to
  upgrade by hand.
