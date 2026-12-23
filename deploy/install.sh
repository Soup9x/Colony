#!/usr/bin/env bash
# Colony installer.
#
#   curl -fsSL https://raw.githubusercontent.com/Soup9x/Colony/main/deploy/install.sh | bash
#   ./deploy/install.sh                      # from a clone
#   ./deploy/install.sh --build              # from a clone, build the newest code locally
#   ./deploy/install.sh --dir /opt/colony --port 9000 --yes   # non-interactive
#
# What it does, in order (nothing else, no hidden steps):
#   1. checks Docker + Compose v2 are installed (changes nothing if not)
#   2. asks for an install folder and a free web port
#   3. writes docker-compose.yml and .env (generated DB password + master key, mode 600)
#   4. pulls (or builds) the images and starts the stack, then waits until healthy. A
#      version alias such as "1" is pinned to the exact version it pulled (e.g. 1.4.2).
#   5. prints the URL and the one-time setup code
# One Colony per machine: every install is the Compose project "colony", with the same
# containers and volumes. If one is already there under another folder, this stops before
# changing anything (a second .env would lock the first out of its database).
# Re-running it on an existing install changes nothing unless you pick an option, except:
#   ./deploy/install.sh --build --dir DIR    on an existing local-build install upgrades it:
#   rebuilds the images from this clone and restarts. The data volumes stay; .env and
#   docker-compose.yml only change to set up the updater ("Update now") if they predate it
#   (the old docker-compose.yml is kept next to it as docker-compose.yml.bak).
set -euo pipefail

REPO_RAW="${COLONY_RAW_BASE:-https://raw.githubusercontent.com/Soup9x/Colony/main}"
DEFAULT_DIR=/opt/colony
DEFAULT_PORT=8080
HEALTH_TIMEOUT=240 # seconds

DIR="" PORT="" ASSUME_YES=0 BUILD=0 VERSION=1

usage() {
  cat <<EOF
Usage: install.sh [options]
  --dir DIR        install folder (default $DEFAULT_DIR)
  --port PORT      web port (default $DEFAULT_PORT)
  --yes            don't ask questions; use flags and defaults
  --build          build images from this clone instead of pulling them
                   (on an existing --build install: rebuild and restart = upgrade)
  --version TAG    version to install (default 1 = the latest 1.x, pinned in .env to
                   the exact version pulled; or an exact one such as 1.4.2)
Environment: COLONY_IMAGE / COLONY_UPDATER_IMAGE pull from another registry (a mirror).
  -h, --help       show this help
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) DIR="${2:?--dir needs a value}"; shift 2 ;;
    --port) PORT="${2:?--port needs a value}"; shift 2 ;;
    --yes | -y) ASSUME_YES=1; shift ;;
    --build) BUILD=1; shift ;;
    --version) VERSION="${2:?--version needs a value}"; shift 2 ;;
    -h | --help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

# ---- output helpers ------------------------------------------------------------------
if [ -t 1 ]; then B=$'\e[1m' R=$'\e[31m' G=$'\e[32m' Y=$'\e[33m' N=$'\e[0m'; else B="" R="" G="" Y="" N=""; fi
info() { printf '%s\n' "${B}==>${N} $*"; }
warn() { printf '%s\n' "${Y}!${N} $*" >&2; }
die() { printf '%s\n' "${R}✗ $*${N}" >&2; exit 1; }

# Prompts read from /dev/tty so they work when this script is piped from curl.
TTY_OK=0
if [ "$ASSUME_YES" -eq 0 ] && { : </dev/tty; } 2>/dev/null; then TTY_OK=1; fi

# ask "Question" "default" -> prints the answer (or the default with --yes / no terminal).
ask() {
  local answer
  if [ "$TTY_OK" -eq 0 ]; then printf '%s' "$2"; return; fi
  read -r -p "$1 [$2]: " answer </dev/tty
  printf '%s' "${answer:-$2}"
}

# ---- 1. prerequisites ----------------------------------------------------------------
command -v docker >/dev/null 2>&1 ||
  die "Docker is not installed. Install it first: https://docs.docker.com/engine/install/"
docker compose version >/dev/null 2>&1 ||
  die "Docker Compose v2 is not installed (the 'docker compose' plugin). See https://docs.docker.com/compose/install/"
docker info >/dev/null 2>&1 ||
  die "Can't talk to Docker. Is it running, and are you allowed to use it? Try again with sudo, or add your user to the 'docker' group."

# Running from a clone? Then use its files instead of downloading them.
SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  [ -f "$SCRIPT_DIR/docker-compose.yml" ] || SCRIPT_DIR=""
fi
if [ "$BUILD" -eq 1 ]; then
  [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/Dockerfile" ] ||
    die "--build only works from a clone of the repository: ./deploy/install.sh --build"
  VERSION=local
fi

# ---- helpers ---------------------------------------------------------------------------
valid_port() { [[ "$1" =~ ^[0-9]+$ ]] && [ "$1" -ge 1 ] && [ "$1" -le 65535 ]; }

port_in_use() {
  if command -v ss >/dev/null 2>&1; then
    [ -n "$(ss -Hltn "sport = :$1" 2>/dev/null)" ]
  else
    (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
  fi
}

# choose_port DEFAULT -> keeps asking until the port is valid and free.
choose_port() {
  local p="${PORT:-$(ask "Web port" "$1")}"
  while :; do
    if ! valid_port "$p"; then
      [ "$TTY_OK" -eq 1 ] || die "Invalid port: $p"
      warn "'$p' is not a valid port (1-65535)."
    elif port_in_use "$p"; then
      [ "$TTY_OK" -eq 1 ] || die "Port $p is already in use. Pick another with --port."
      warn "Port $p is already in use by another program."
    else
      printf '%s' "$p"; return
    fi
    p="$(ask "Web port" "$1")"
  done
}

random_hex() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }
random_b64() { head -c "$1" /dev/urandom | base64 | tr -d '\n'; }

lan_ip() {
  local ip=""
  command -v ip >/dev/null 2>&1 &&
    ip="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i = 1; i < NF; i++) if ($i == "src") { print $(i + 1); exit }}')"
  [ -n "$ip" ] || ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  printf '%s' "${ip:-localhost}"
}

# How to upgrade this install later (printed at the end).
upgrade_hint() {
  if [ "$BUILD" -eq 1 ]; then
    # Run the installer with sudo only if this run needed it; git pull stays as the user.
    local sudo=""; [ "$(id -u)" -eq 0 ] && sudo="sudo "
    printf '%s' "cd $(dirname "$SCRIPT_DIR") && git pull && ${sudo}./deploy/install.sh --build --dir $DIR"
  else
    # The version is pinned in .env, so a plain "docker compose pull" would change nothing.
    printf '%s' "Admin -> Updates -> Update now (by hand: docs/INSTALL.md, \"Upgrading\")"
  fi
}

compose() { docker compose --project-directory "$DIR" -f "$DIR/docker-compose.yml" "$@"; }

# Every install is the Compose project "colony" (docker-compose.yml names it), whatever its
# folder. These list what is left of one on this machine: containers, running or not, and
# volumes (the database keeps the password it was created with).
PROJECT_LABEL=com.docker.compose.project=colony
project_containers() { docker ps -a --filter "label=$PROJECT_LABEL" --format '{{.Names}}' 2>/dev/null || true; }
project_volumes() { docker volume ls -q --filter "label=$PROJECT_LABEL" 2>/dev/null || true; }
# The folder those containers were started from, if any are left.
project_dir() {
  { docker ps -a --filter "label=$PROJECT_LABEL" \
    --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null || true; } |
    grep -v '^$' | sort -u | head -1 || true
}

# A fresh install writes a new .env with new secrets. With another install's containers or
# volumes still there, Compose would recreate that install's containers with those secrets
# on its old database volume, which keeps its old password: Colony could no longer get in.
refuse_second_install() {
  local containers volumes where
  containers="$(project_containers)"
  volumes="$(project_volumes)"
  [ -n "$containers$volumes" ] || return 0
  where="$(project_dir)"
  {
    printf '%s\n' "${R}✗ There is already a Colony on this machine${where:+, installed in $where}.${N}"
    echo "  Installing into $DIR would start a second one with new secrets on the same containers"
    echo "  and data volumes, and the existing Colony could no longer open its database."
    echo "  Nothing was changed. Found:"
    [ -z "$containers" ] || echo "    containers: $(echo "$containers" | tr '\n' ' ')"
    [ -z "$volumes" ] || echo "    volumes:    $(echo "$volumes" | tr '\n' ' ')"
    echo "  - To use or upgrade that install, run the installer with its folder:"
    echo "      --dir ${where:-<its folder>}"
    echo "  - To move it: move its folder (docker-compose.yml and .env) to the new place, then"
    echo "    run the installer with --dir on the new folder."
    echo "  - To start again from nothing (this DELETES its database and data): remove those"
    echo "    containers and volumes first (docker rm -f ..., docker volume rm ...)."
  } >&2
  exit 1
}
env_value() { { grep -E "^$1=" "$DIR/.env" || true; } | tail -1 | cut -d= -f2-; }

# COLONY_VERSION=1 follows the latest 1.x; pin it to the exact version just pulled, so an
# upgrade is a deliberate change of that one value (Admin -> Updates does it for you).
pin_version() {
  local tag image uimage exact
  tag="$(env_value COLONY_VERSION)"
  [[ "$tag" =~ ^[0-9]+(\.[0-9]+)?$ ]] || return 0
  image="$(env_value COLONY_IMAGE)"; image="${image:-ghcr.io/soup9x/colony}"
  exact="$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$image:$tag" 2>/dev/null || true)"
  if ! [[ "$exact" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    warn "Couldn't tell which exact version $image:$tag is; leaving COLONY_VERSION=$tag."
    return 0
  fi
  docker tag "$image:$tag" "$image:$exact"
  uimage="$(env_value COLONY_UPDATER_IMAGE)"; uimage="${uimage:-ghcr.io/soup9x/colony-updater}"
  if docker image inspect "$uimage:$tag" >/dev/null 2>&1; then docker tag "$uimage:$tag" "$uimage:$exact"; fi
  sed -i.bak -e "s/^COLONY_VERSION=.*/COLONY_VERSION=$exact/" "$DIR/.env" && rm -f "$DIR/.env.bak"
  info "Pinned to Colony $exact (COLONY_VERSION in $DIR/.env)."
}

wait_healthy() {
  info "Waiting for Colony to report healthy (up to $((HEALTH_TIMEOUT / 60)) minutes)..."
  local id status waited=0
  while [ "$waited" -lt "$HEALTH_TIMEOUT" ]; do
    id="$(compose ps -q colony 2>/dev/null || true)"
    status="$( [ -n "$id" ] && docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null || echo starting)"
    [ "$status" = healthy ] && return 0
    sleep 3; waited=$((waited + 3))
  done
  die "Colony did not become healthy in time. Check the logs: docker logs colony"
}

# Prints the final box with the URL and, if setup isn't finished yet, the setup code.
show_result() {
  local port code url
  port="$(grep -E '^COLONY_PORT=' "$DIR/.env" | cut -d= -f2)"
  url="http://$(lan_ip):${port:-$DEFAULT_PORT}"
  code=""
  if [ "$(compose exec -T colony colony setup-code --status 2>/dev/null || true)" = pending ]; then
    code="$(compose exec -T colony colony setup-code --plain)"
  fi
  local lines=("Colony is running." "" "Open:        $url")
  if [ -n "$code" ]; then
    lines+=("Setup code:  $code" "" "Enter the code in your browser to create the admin account.")
  else
    lines+=("" "Setup is complete. Sign in with your admin account.")
  fi
  local w=0 l
  for l in "${lines[@]}"; do [ "${#l}" -gt "$w" ] && w=${#l}; done
  local bar; bar="$(printf '%*s' $((w + 4)) '' | tr ' ' '-')"
  printf '\n%s\n' "${G}+${bar}+${N}"
  for l in "${lines[@]}"; do printf '%s  %-*s  %s\n' "${G}|${N}" "$w" "$l" "${G}|${N}"; done
  printf '%s\n\n' "${G}+${bar}+${N}"
}

# Build args describing the clone's commit (empty when git isn't there or it isn't a clone).
build_info=()
origin_ssh=0 # the clone fetches over SSH: the updater (no SSH keys) can't
collect_build_info() {
  local src="$1" sha="" branch="" date="" repo="" dirty=0 url
  if command -v git >/dev/null 2>&1 && sha="$(git -C "$src" rev-parse HEAD 2>/dev/null)"; then
    branch="$(git -C "$src" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
    date="$(git -C "$src" log -1 --format=%cI 2>/dev/null || true)"
    [ -z "$(git -C "$src" status --porcelain --untracked-files=no 2>/dev/null)" ] || dirty=1
    # owner/name of a GitHub remote; nothing else (a URL may carry credentials).
    # As configured: a url.*.insteadOf mirror still counts as the GitHub repository.
    url="$(git -C "$src" config --get remote.origin.url 2>/dev/null || true)"
    case "$url" in
      "" | /* | ./* | ../* | *://*) case "$url" in ssh://* | git+ssh://*) origin_ssh=1 ;; esac ;;
      *:*) origin_ssh=1 ;; # git@host:path
    esac
    repo="$(printf '%s\n' "$url" | sed -nE 's#^(https://([^/@]+@)?github\.com/|git@github\.com:|ssh://git@github\.com/)([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+)$#\3#p' | sed 's/\.git$//')"
  fi
  build_info=(
    --build-arg "COLONY_BUILD_SHA=$sha" --build-arg "COLONY_BUILD_BRANCH=$branch"
    --build-arg "COLONY_BUILD_COMMIT_DATE=$date" --build-arg "COLONY_BUILD_REPO=$repo"
    --build-arg "COLONY_BUILD_DIRTY=$dirty"
    --build-arg "COLONY_BUILD_TIME=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  )
}

# A build from a clone signs its agent builds with a key of its own, so that agents update
# themselves to the next build (docs/AGENT.md "Updates"). The key stays in this folder, which
# the Colony container never sees; the updater image creates it (as "Update now" does) and
# the build reads it as a secret. The agent's version counts the commits that changed it.
agent_signing=()
setup_agent_signing() {
  local src="$1" uimage="$2" key="$DIR/agent-signing.key" n="" id=""
  n="$(git -C "$src" rev-list --count --full-history HEAD -- agent deploy/build-agents.sh 2>/dev/null || true)"
  id="$(docker run --rm -v "$DIR:$DIR" -e "COLONY_INSTALL_DIR=$DIR" "$uimage" agent-key 2>/dev/null | tail -1 || true)"
  case "$n" in '' | *[!0-9]*) n="" ;; esac
  case "$id" in *[!0-9a-f]*) id="" ;; esac
  if [ -z "$n" ] || [ "${#id}" -ne 16 ] || [ ! -r "$key" ]; then
    warn "Couldn't set up the agent signing key ($key), so the agents of this build
  won't update themselves; update them with a new install command from Admin -> Agents.
  (It needs git, and a key file this user can read: run the installer the way you first did.)"
    return 0
  fi
  agent_signing=(
    --secret "id=agent_signing_key,src=$key"
    --build-arg "COLONY_AGENT_VERSION=0.0.0-dev.$n" --build-arg "COLONY_AGENT_KEY_ID=$id"
  )
  info "Agent builds are signed with this install's own key ($key). Keep it private."
}

start_stack() {
  if [ "$BUILD" -eq 1 ]; then
    collect_build_info "$(dirname "$SCRIPT_DIR")"
    # What was built, from where, for where: Admin -> About shows it, and the update check
    # compares the commit with GitHub and prints the upgrade command with these folders.
    local src image uimage
    src="$(dirname "$SCRIPT_DIR")"
    image="$(env_value COLONY_IMAGE)"
    image="${image:-ghcr.io/soup9x/colony}"
    uimage="$(env_value COLONY_UPDATER_IMAGE)"
    uimage="${uimage:-ghcr.io/soup9x/colony-updater}"
    # The updater first: it makes this install's agent signing key. From now on
    # "Update now" builds the newest main from this clone.
    info "Building the updater image..."
    docker build -f "$SCRIPT_DIR/Dockerfile" --target updater -t "$uimage:local" "$src"
    setup_agent_signing "$src" "$uimage:local"
    info "Building the Colony image from $src..."
    docker build -f "$SCRIPT_DIR/Dockerfile" --build-arg COLONY_LOCAL_BUILD=1 \
      "${build_info[@]}" ${agent_signing[@]+"${agent_signing[@]}"} \
      --build-arg "COLONY_BUILD_SOURCE_DIR=$src" --build-arg "COLONY_BUILD_INSTALL_DIR=$DIR" \
      -t "$image:local" "$src"
    # The Docker agent's image, for the install command Colony shows (Admin -> Agents).
    info "Building the Colony agent image..."
    docker build -f "$(dirname "$SCRIPT_DIR")/agent/Dockerfile" \
      -t ghcr.io/soup9x/colony-agent:local "$(dirname "$SCRIPT_DIR")"
    compose pull db
    [ "$origin_ssh" -eq 0 ] || warn "This clone's origin is an SSH address. \"Update now\" in Admin -> Updates can't fetch
  over SSH (the updater has no SSH keys) and will say so; to use it, let the clone fetch over
  HTTPS: git -C $src remote set-url origin https://github.com/<owner>/<name>.git
  (git remote set-url --push origin <the SSH address> keeps pushing over SSH).
  Upgrading with git pull and install.sh --build works either way."
  else
    info "Pulling images..."
    compose pull || die "Couldn't pull the images. Check that this machine can reach ghcr.io (Docker's
  message is above) and that the version exists, then run the installer again."
    pin_version
  fi
  info "Starting Colony..."
  compose up -d
  wait_healthy
}

# Installs from before COLONY_INSTALL_DIR: the updater mounts this folder at that path, the
# same as on the host, so that what it runs with `docker compose` sees the same paths.
ensure_install_dir() {
  [ "$(env_value COLONY_INSTALL_DIR)" = "$DIR" ] && return 0
  if grep -q '^COLONY_INSTALL_DIR=' "$DIR/.env"; then
    sed -i.bak -e "s|^COLONY_INSTALL_DIR=.*|COLONY_INSTALL_DIR=$DIR|" "$DIR/.env" && rm -f "$DIR/.env.bak"
  else
    printf '%s\n' "# This folder, at the same path inside the updater." "COLONY_INSTALL_DIR=$DIR" >>"$DIR/.env"
  fi
}

# A local-build install from before the updater handled builds from a clone: add what
# "Update now" needs. Appends to .env and replaces a docker-compose.yml without the clone
# mount (keeping the old one as .bak). Changes nothing when it's all there already.
ensure_source_updater() {
  local src
  src="$(dirname "$SCRIPT_DIR")"
  if ! grep -q '^COLONY_UPDATER_TOKEN=' "$DIR/.env"; then
    info "Setting up the updater, for \"Update now\" in Admin -> Updates."
    local profiles=1
    grep -q '^COMPOSE_PROFILES=' "$DIR/.env" || profiles=0
    {
      echo "# The updater: \"Update now\" in Admin -> Updates builds the newest main from the"
      echo "# clone, with a backup first and an automatic rollback. Remove COMPOSE_PROFILES to turn it off."
      [ "$profiles" -eq 1 ] || echo "COMPOSE_PROFILES=updater"
      echo "COLONY_UPDATER_TOKEN=$(random_hex 32)"
    } >>"$DIR/.env"
  fi
  if ! grep -q '^COLONY_SOURCE_DIR=' "$DIR/.env"; then
    printf '%s\n' "# The clone \"Update now\" builds from." "COLONY_SOURCE_DIR=$src" >>"$DIR/.env"
  elif [ "$(env_value COLONY_SOURCE_DIR)" != "$src" ]; then
    sed -i.bak -e "s|^COLONY_SOURCE_DIR=.*|COLONY_SOURCE_DIR=$src|" "$DIR/.env" && rm -f "$DIR/.env.bak"
  fi
  if ! grep -q 'COLONY_SOURCE_DIR' "$DIR/docker-compose.yml"; then
    cp "$DIR/docker-compose.yml" "$DIR/docker-compose.yml.bak"
    cp "$SCRIPT_DIR/docker-compose.yml" "$DIR/docker-compose.yml"
    chmod 644 "$DIR/docker-compose.yml"
    info "Updated $DIR/docker-compose.yml for the updater (the old one is docker-compose.yml.bak)."
  fi
}

# ---- 2. install folder -------------------------------------------------------------------
DIR="${DIR:-$(ask "Install folder" "$DEFAULT_DIR")}"

# ---- existing install: change nothing unless asked -------------------------------------
if [ -f "$DIR/docker-compose.yml" ]; then
  DIR="$(cd "$DIR" && pwd)"
  info "Colony is already installed in $DIR."
  [ -f "$DIR/.env" ] || die "$DIR/.env is missing; not touching anything."
  [ -r "$DIR/.env" ] || die "Can't read $DIR/.env (it's private to its owner). Run with sudo."

  # --build on an existing install = upgrade from this clone. Settings and data stay.
  if [ "$BUILD" -eq 1 ]; then
    installed="$(grep -E '^COLONY_VERSION=' "$DIR/.env" | cut -d= -f2 || true)"
    [ "$installed" = local ] || die "This install uses published images (COLONY_VERSION=${installed:-1}), not a local build.
  Upgrade it in Admin -> Updates -> Update now (by hand: docs/INSTALL.md, \"Upgrading\")."
    [ -z "$PORT" ] || warn "--port is ignored while upgrading; run again with only --port to change it."
    [ -w "$DIR/.env" ] || die "Can't write $DIR/.env (it's private to its owner). Run the installer with sudo."
    info "Upgrading Colony in $DIR from $(dirname "$SCRIPT_DIR")."
    info "On start, Colony backs up its database before applying any new migrations."
    ensure_install_dir
    ensure_source_updater
    start_stack
    show_result
    echo "Upgraded. From now on: Admin -> Updates -> Update now (or: $(upgrade_hint))"
    exit 0
  fi
  current_port="$(grep -E '^COLONY_PORT=' "$DIR/.env" | cut -d= -f2)"
  if [ -n "$PORT" ] && [ "$PORT" != "$current_port" ]; then
    choice=port # --port on an existing install means "change the port"
  elif [ "$TTY_OK" -eq 1 ]; then
    echo "  1) Show the URL and setup code (if setup isn't finished)"
    echo "  2) Change the web port (now ${current_port:-$DEFAULT_PORT})"
    echo "  3) Exit"
    case "$(ask "Choose" 1)" in 1) choice=show ;; 2) choice=port ;; *) choice="exit" ;; esac
  else
    choice=show
  fi
  case "$choice" in
    show)
      # Make sure it's running (no-op if it already is), then print the result.
      compose up -d >/dev/null 2>&1 || true
      wait_healthy
      show_result ;;
    port)
      PORT="${PORT:-}"
      new_port="$(choose_port "${current_port:-$DEFAULT_PORT}")"
      sed -i.bak -e "s/^COLONY_PORT=.*/COLONY_PORT=$new_port/" \
        -e "s|^COLONY_LAN_URL=.*|COLONY_LAN_URL=http://$(lan_ip):$new_port|" "$DIR/.env" && rm -f "$DIR/.env.bak"
      info "Port changed to $new_port. Restarting Colony..."
      compose up -d
      wait_healthy
      show_result ;;
    *) echo "Nothing changed." ;;
  esac
  exit 0
fi

# ---- 3. fresh install ------------------------------------------------------------------------
refuse_second_install
mkdir -p "$DIR" 2>/dev/null ||
  die "Can't create $DIR. Run with sudo, or choose another folder with --dir."
[ -w "$DIR" ] || die "Can't write to $DIR. Run with sudo, or choose another folder with --dir."
DIR="$(cd "$DIR" && pwd)"

PORT="$(choose_port "${PORT:-$DEFAULT_PORT}")"

info "Writing $DIR/docker-compose.yml and $DIR/.env"
if [ -n "$SCRIPT_DIR" ]; then
  cp "$SCRIPT_DIR/docker-compose.yml" "$DIR/docker-compose.yml"
else
  curl -fsSL "$REPO_RAW/deploy/docker-compose.yml" -o "$DIR/docker-compose.yml" ||
    die "Couldn't download docker-compose.yml from $REPO_RAW"
fi
chmod 644 "$DIR/docker-compose.yml"

# .env holds secrets: create it readable by the owner only.
(
  umask 077
  cat >"$DIR/.env" <<EOF
# Colony settings, written by install.sh on $(date -u +%Y-%m-%d).
# Change the port: edit COLONY_PORT, then run "docker compose up -d" in this folder.
COLONY_PORT=$PORT
# This host's address on the LAN, offered for agent install commands (Admin -> Agents).
COLONY_LAN_URL=http://$(lan_ip):$PORT
COLONY_VERSION=$VERSION
# This folder, for the upgrade command Colony shows (Admin -> Updates).
COLONY_INSTALL_DIR=$DIR
# Generated secrets. Keep this file private; back up your recovery kit from the web UI.
COLONY_DB_PASSWORD=$(random_hex 24)
COLONY_MASTER_KEY=$(random_b64 32)
EOF
  cat >>"$DIR/.env" <<EOF
# The updater: "Update now" in Admin -> Updates, with a backup first and an automatic
# rollback. Remove the COMPOSE_PROFILES line (then docker compose up -d) to turn it off.
COMPOSE_PROFILES=updater
COLONY_UPDATER_TOKEN=$(random_hex 32)
EOF
  if [ "$BUILD" -eq 1 ]; then
    printf '%s\n' "# The clone \"Update now\" builds the newest main from." \
      "COLONY_SOURCE_DIR=$(dirname "$SCRIPT_DIR")" >>"$DIR/.env"
  fi
  # A registry mirror, if one was asked for (COLONY_IMAGE=... ./install.sh).
  [ -z "${COLONY_IMAGE:-}" ] || echo "COLONY_IMAGE=$COLONY_IMAGE" >>"$DIR/.env"
  [ -z "${COLONY_UPDATER_IMAGE:-}" ] || echo "COLONY_UPDATER_IMAGE=$COLONY_UPDATER_IMAGE" >>"$DIR/.env"
)

# ---- 4. start --------------------------------------------------------------------------------------
start_stack

# ---- 5. result ---------------------------------------------------------------------------------------
show_result
echo "Installed in $DIR. Upgrade later with: $(upgrade_hint)"
