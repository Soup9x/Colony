# Installing Colony

You need Docker with Compose v2 (`docker compose version`). Colony runs on amd64 and arm64.

## One command

```sh
curl -fsSL https://raw.githubusercontent.com/Soup9x/Colony/main/deploy/install.sh | bash
```

It asks for an install folder (default `/opt/colony`) and a port (default `8080`), starts
Colony, and prints the URL and a **one-time setup code**. Open the URL, enter the code, and
the setup wizard does the rest. Add `sudo` (`| sudo bash`) if your user can't write to `/opt`
or use Docker.

Without questions: `... | bash -s -- --dir /opt/colony --port 9000 --yes`

**While the repo is private:** clone it and run `./deploy/install.sh --build` (builds the
Colony image, and the Docker agent's image `ghcr.io/soup9x/colony-agent:local`, locally), or run `docker login ghcr.io` with a GitHub token that can read packages and then use
the installer as normal.

## Manual (Docker Compose)

```sh
mkdir colony && cd colony
curl -fsSLO https://raw.githubusercontent.com/Soup9x/Colony/main/deploy/docker-compose.yml
docker compose up -d
docker logs colony        # shows the setup code
```

Optional: put `COLONY_PORT=9000` (and other settings from
[`.env.example`](../deploy/.env.example)) in a `.env` file next to `docker-compose.yml`.

## Everyday tasks

| Task                  | How                                                                            |
| --------------------- | ------------------------------------------------------------------------------ |
| Show the setup code   | `docker exec colony colony setup-code` (also in `/data/setup-code.txt`)        |
| Change the port       | Edit `COLONY_PORT` in `.env`, then `docker compose up -d`, or re-run installer |
| Upgrade               | See [Upgrading](#upgrading) below                                              |
| Forgot admin password | `docker exec colony colony reset-admin`                                        |
| Start without modules | Set `COLONY_SAFE_MODE=1` in `.env`, then `docker compose up -d`                |
| HTTPS / reverse proxy | See [REVERSE_PROXY.md](REVERSE_PROXY.md)                                       |

## Checking for updates

**Admin → Updates** compares this Colony with GitHub every 6 hours (or on **Check now**) and
shows what changed: for a build from a clone, how many commits it is behind `main` with the
merged pull requests; for a published image, the newer release and its notes. A badge in the
top bar tells admins when there is one. The page also shows the exact upgrade command for
your install (with your folders) and the backup command; **Admin → About** shows the commit
the running image was built from.

While the repository is private, the check needs a **GitHub token**: create a
[fine-grained personal access token](https://github.com/settings/personal-access-tokens/new)
with access to only the `Soup9x/Colony` repository and the repository permission
**Contents: Read-only** (nothing else), and paste it under Admin → Updates. Colony stores it
encrypted and never shows it again. If a check fails, the page says why (no token, token
rejected, no access, rate limit, GitHub unreachable). Colony never upgrades itself; you run
the command.

## Upgrading

Colony keeps everything in its Docker volumes and `.env`; an upgrade only replaces the
`colony` image. On start, the new version takes its own database backup (`pg_dump`, in the
data volume under `/data/backups`) before applying any new migrations, and migrates nothing
if that backup fails. It doesn't restore anything by itself, so take your own backup first.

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

**Published images (GHCR)**, the default:

```sh
cd /opt/colony && docker compose pull && docker compose up -d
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

Keep the dump and the `.env` (or recovery kit) and don't delete any volumes. A tested restore
procedure comes with the backup and restore feature (Phase 6); until then, ask for help in
an issue with the `docker logs colony` output.
