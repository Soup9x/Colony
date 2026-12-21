#!/usr/bin/env bash
# End-to-end test of deploy/install.sh against the real Docker daemon.
# Builds the image locally (--build), so it works while the repo is private.
#
#   ./deploy/test-install.sh [port] [second-port]
#
# Covers: missing Docker, fresh non-interactive install, .env permissions, setup code in the
# output, build info in the image, re-run changes nothing, port change via --port, port-in-use
# refusal, a second install in another folder refused, teardown.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Before anything is created or a cleanup is armed: never on a machine with a real Colony.
# shellcheck source=deploy/test-guard.sh
. "$ROOT/deploy/test-guard.sh"
colony_test_guard
P1="${1:-18080}"
P2="${2:-18081}"
WORK="$(mktemp -d)"
DIR="$WORK/colony"
pass() { printf '  \e[32m✓\e[0m %s\n' "$*"; }
fail() { printf '  \e[31m✗\e[0m %s\n' "$*"; exit 1; }

LISTENER=""
cleanup() {
  [ -z "$LISTENER" ] || kill "$LISTENER" 2>/dev/null || true
  [ -f "$DIR/docker-compose.yml" ] &&
    docker compose --project-directory "$DIR" -f "$DIR/docker-compose.yml" down -v >/dev/null 2>&1
  rm -rf "$WORK"
}
trap cleanup EXIT


echo "Installer test (ports $P1, $P2)"
start=$(date +%s)

# 1. No Docker on PATH -> clear message, nothing created.
fakebin="$WORK/fakebin"; mkdir -p "$fakebin"
for c in bash dirname cat head od tr base64 grep; do ln -s "$(command -v "$c")" "$fakebin/$c"; done
if out="$(PATH="$fakebin" "$ROOT/deploy/install.sh" --yes --dir "$DIR" 2>&1)"; then fail "should fail without docker"; fi
grep -q "Docker is not installed" <<<"$out" || fail "missing-docker message: $out"
[ ! -e "$DIR" ] || fail "created $DIR without docker"
pass "missing Docker: clear message, nothing changed"

# 1b. Port already in use -> refused, before anything is written.
command -v python3 >/dev/null || fail "python3 is needed (it holds a port for the busy-port check)"
python3 -m http.server "$P1" --bind 127.0.0.1 >/dev/null 2>&1 &
LISTENER=$!
for _ in $(seq 1 50); do (exec 3<>"/dev/tcp/127.0.0.1/$P1") 2>/dev/null && break; sleep 0.2; done
if out="$("$ROOT/deploy/install.sh" --yes --dir "$DIR" --port "$P1" 2>&1)"; then fail "accepted a busy port"; fi
grep -q "already in use" <<<"$out" || fail "busy-port message: $out"
[ ! -e "$DIR/.env" ] || fail "wrote .env although the port was busy"
kill "$LISTENER" 2>/dev/null || true; wait "$LISTENER" 2>/dev/null || true; LISTENER=""
rm -rf "$DIR"
pass "busy port is refused with a clear message"

# 2. Fresh, non-interactive install.
out="$("$ROOT/deploy/install.sh" --build --yes --dir "$DIR" --port "$P1" 2>&1)" || { echo "$out"; fail "install failed"; }
code="$(grep -oE '[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}' <<<"$out" | head -1)"
[ -n "$code" ] || { echo "$out"; fail "no setup code in output"; }
grep -q "http://.*:$P1" <<<"$out" || fail "no URL with port $P1 in output"
grep -q "Upgrade later with: cd $ROOT && git pull && ./deploy/install.sh --build --dir $DIR" <<<"$out" ||
  fail "fresh --build install should print the build upgrade hint"
pass "fresh install prints URL and setup code ($code)"

docker image inspect ghcr.io/soup9x/colony-agent:local >/dev/null 2>&1 ||
  fail "--build didn't build the agent image ghcr.io/soup9x/colony-agent:local"
[ "$(docker compose --project-directory "$DIR" -f "$DIR/docker-compose.yml" exec -T colony printenv COLONY_LOCAL_BUILD)" = 1 ] ||
  fail "the --build image doesn't know it's a local build (COLONY_LOCAL_BUILD)"
grep -qx "COLONY_SOURCE_DIR=$ROOT" "$DIR/.env" || fail "a --build install doesn't record its clone"
[ "$(docker inspect -f '{{.State.Running}}' colony-updater 2>/dev/null)" = true ] ||
  fail "a --build install doesn't start the updater"
pass "--build also builds the agent image and starts the updater, and the core knows it's a local build"

# Its agent builds are signed with a key of its own, private, in the install folder.
[ "$(stat -c %a "$DIR/agent-signing.key")" = 600 ] || fail "no private agent signing key in the install folder"
builds="$(docker compose --project-directory "$DIR" -f "$DIR/docker-compose.yml" exec -T colony cat /app/agent/builds.json)"
grep -Eq '"version":"0\.0\.0-dev\.[0-9]+"' <<<"$builds" || { echo "$builds"; fail "the agent builds have no build number"; }
[ "$(grep -o '"signature"' <<<"$builds" | wc -l)" -eq 5 ] || { echo "$builds"; fail "the agent builds aren't signed"; }
pass "--build signs its agent builds with the install's own key"

# The image carries what it was built from (Admin -> About, the update check).
env_of() { docker compose --project-directory "$DIR" -f "$DIR/docker-compose.yml" exec -T colony printenv "$1"; }
[ "$(env_of COLONY_BUILD_SHA)" = "$(git -C "$ROOT" rev-parse HEAD)" ] ||
  fail "the image doesn't carry the clone's commit (COLONY_BUILD_SHA)"
[ "$(env_of COLONY_BUILD_SOURCE_DIR)" = "$ROOT" ] || fail "COLONY_BUILD_SOURCE_DIR isn't the clone"
[ "$(env_of COLONY_BUILD_INSTALL_DIR)" = "$(cd "$DIR" && pwd)" ] ||
  fail "COLONY_BUILD_INSTALL_DIR isn't the install folder"
grep -qE '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' <<<"$(env_of COLONY_BUILD_TIME)" || fail "no build time"
pass "the image records its commit, build time, clone and install folder"

[ "$(stat -c %a "$DIR/.env")" = 600 ] || fail ".env is not mode 600"
grep -qE '^COLONY_MASTER_KEY=.{40,}' "$DIR/.env" || fail "master key not generated"
grep -qE '^COLONY_DB_PASSWORD=[0-9a-f]{48}$' "$DIR/.env" || fail "db password not generated"
pass ".env is 600 with generated secrets"
grep -qE "^COLONY_LAN_URL=http://[^ ]+:$P1$" "$DIR/.env" || fail "LAN URL for agent commands not recorded"

grep -q ready <<<"$(curl -fsS "http://127.0.0.1:$P1/readyz")" || fail "readyz not ready on $P1"
pass "Colony answers /readyz on $P1"

# 3. Re-run: changes nothing, shows the same code again.
before="$(sha256sum "$DIR/.env" "$DIR/docker-compose.yml")"
out="$("$ROOT/deploy/install.sh" --yes --dir "$DIR" 2>&1)" || { echo "$out"; fail "re-run failed"; }
[ "$before" = "$(sha256sum "$DIR/.env" "$DIR/docker-compose.yml")" ] || fail "re-run modified files"
grep -q "$code" <<<"$out" || fail "re-run didn't show the setup code again"
pass "re-run changes nothing and shows the setup code again"

# 4. A second install in another folder -> refused before anything is written: it would put
#    new secrets on the first one's containers and volumes and lock it out of its database.
if out="$("$ROOT/deploy/install.sh" --yes --dir "$WORK/other" --port "$P2" 2>&1)"; then fail "installed a second Colony next to the first"; fi
grep -q "already a Colony on this machine" <<<"$out" || fail "second-install message: $out"
grep -qF "$DIR" <<<"$out" || fail "the refusal doesn't say where the existing install is: $out"
[ ! -e "$WORK/other" ] || fail "created $WORK/other for an install that was refused"
[ "$before" = "$(sha256sum "$DIR/.env" "$DIR/docker-compose.yml")" ] || fail "the refusal modified the existing install"
grep -q ready <<<"$(curl -fsS "http://127.0.0.1:$P1/readyz")" || fail "the existing Colony stopped answering"
pass "a second install in another folder is refused, the first one untouched"

# 5. Change the port on the existing install.
out="$("$ROOT/deploy/install.sh" --yes --dir "$DIR" --port "$P2" 2>&1)" || { echo "$out"; fail "port change failed"; }
grep -q "^COLONY_PORT=$P2$" "$DIR/.env" || fail ".env port not updated"
grep -qE "^COLONY_LAN_URL=http://[^ ]+:$P2$" "$DIR/.env" || fail ".env LAN URL didn't follow the port"
grep -q ready <<<"$(curl -fsS "http://127.0.0.1:$P2/readyz")" || fail "readyz not ready on $P2"
pass "port change via --port works ($P1 -> $P2)"

# 6. Upgrade: --build on the existing install rebuilds and restarts, keeping settings and data.
before="$(sha256sum "$DIR/.env" "$DIR/docker-compose.yml")"
out="$("$ROOT/deploy/install.sh" --build --yes --dir "$DIR" 2>&1)" || { echo "$out"; fail "upgrade failed"; }
[ "$before" = "$(sha256sum "$DIR/.env" "$DIR/docker-compose.yml")" ] || fail "upgrade modified .env or compose"
grep -q "$code" <<<"$out" || fail "upgrade lost the instance (setup code changed)"
grep -q "git pull && ./deploy/install.sh --build --dir $DIR" <<<"$out" || fail "no build upgrade hint: $out"
grep -q "Building the Colony image" <<<"$out" || fail "upgrade didn't rebuild the image"
grep -q ready <<<"$(curl -fsS "http://127.0.0.1:$P2/readyz")" || fail "readyz not ready after upgrade"
pass "--build on an existing install upgrades it and keeps .env, compose and data"

# 7. An older --build install (from before the updater built from a clone): the upgrade
#    turns the updater on, once.
compose_old="$WORK/compose-old.yml"
grep -v 'COLONY_SOURCE_DIR' "$DIR/docker-compose.yml" >"$compose_old"
cp "$compose_old" "$DIR/docker-compose.yml"
sed -i -e '/^COMPOSE_PROFILES=/d' -e '/^COLONY_UPDATER_TOKEN=/d' -e '/^COLONY_SOURCE_DIR=/d' "$DIR/.env"
docker compose --project-directory "$DIR" -f "$DIR/docker-compose.yml" up -d --remove-orphans >/dev/null 2>&1
out="$("$ROOT/deploy/install.sh" --build --yes --dir "$DIR" 2>&1)" || { echo "$out"; fail "upgrade of an older install failed"; }
grep -qx 'COMPOSE_PROFILES=updater' "$DIR/.env" || fail "the upgrade didn't turn the updater on"
grep -qE '^COLONY_UPDATER_TOKEN=[0-9a-f]{64}$' "$DIR/.env" || fail "no updater token"
grep -qx "COLONY_SOURCE_DIR=$ROOT" "$DIR/.env" || fail "COLONY_SOURCE_DIR isn't the clone"
[ "$(stat -c %a "$DIR/.env")" = 600 ] || fail ".env lost its mode"
cmp -s "$compose_old" "$DIR/docker-compose.yml.bak" || fail "the old docker-compose.yml wasn't kept as .bak"
grep -q COLONY_SOURCE_DIR "$DIR/docker-compose.yml" || fail "docker-compose.yml wasn't replaced"
[ "$(docker inspect -f '{{.State.Running}}' colony-updater 2>/dev/null)" = true ] || fail "colony-updater isn't running"
[ "$(docker exec colony-updater printenv COLONY_SOURCE_DIR)" = "$ROOT" ] || fail "the updater doesn't see the clone"
before="$(sha256sum "$DIR/.env" "$DIR/docker-compose.yml")"
"$ROOT/deploy/install.sh" --build --yes --dir "$DIR" >/dev/null 2>&1 || fail "second upgrade failed"
[ "$before" = "$(sha256sum "$DIR/.env" "$DIR/docker-compose.yml")" ] || fail "the updater was set up twice"
pass "--build on an older install turns the updater on once (old compose kept as .bak)"

echo "All installer checks passed in $(( $(date +%s) - start ))s."
