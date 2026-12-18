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

**While the repo is private:** clone it and run `./deploy/install.sh --build` (builds the image
locally), or run `docker login ghcr.io` with a GitHub token that can read packages and then use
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
| Upgrade               | `docker compose pull && docker compose up -d` (backup + migrations automatic)  |
| Forgot admin password | `docker exec colony colony reset-admin`                                        |
| Start without modules | Set `COLONY_SAFE_MODE=1` in `.env`, then `docker compose up -d`                |
| HTTPS / reverse proxy | See [REVERSE_PROXY.md](REVERSE_PROXY.md)                                       |
