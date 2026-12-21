#!/usr/bin/env bash
# End-to-end test of "Update now" on a build from a clone (install.sh --build) against the
# real Docker daemon. CI runs it; it creates containers named colony*, so it refuses to run
# next to an existing Colony.
#
#   ./deploy/test-update-source.sh [port]
#
# A throwaway git repository stands in for the GitHub repository: the clone's origin is
# https://github.com/Soup9x/Colony.git, and url.*.insteadOf sends git to a local bare
# repository instead. A small server answers the update check (GitHub's compare API).
#   1. install.sh --build from the clone (commit A); the updater runs and sees the clone
#   2. commit B lands on main: Update now → the clone moves to B, B is built and runs
#   3. commit C (never starts) lands; the clone has a local change → refused at once, before
#      any backup, nothing changed
#   4. the change undone: Update now → C keeps stopping → back on B, clone back on B, the
#      pre-update backup restored, all by itself
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Before anything is created or a cleanup is armed: never on a machine with a real Colony.
# shellcheck source=deploy/test-guard.sh
. "$ROOT/deploy/test-guard.sh"
colony_test_guard
PORT="${1:-18092}"
WORK="$(mktemp -d)"
SRC="$WORK/src"
ORIGIN="$SRC/.git/test-origin.git"
DEV="$WORK/dev"
DIR="$WORK/colony"
URL="http://localhost:$PORT"
JAR="$WORK/cookies"
CSRF=""
export COLONY_IMAGE=colony-test/colony COLONY_UPDATER_IMAGE=colony-test/colony-updater
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.org
export GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.org

pass() { printf '  \e[32m✓\e[0m %s\n' "$*"; }
fail() {
  printf '  \e[31m✗\e[0m %s\n' "$*"
  echo "--- docker ps"; docker ps -a --format '{{.Names}} {{.Image}} {{.Status}}' || true
  echo "--- colony-updater logs"; docker logs --tail 80 colony-updater 2>&1 || true
  echo "--- colony logs"; docker logs --tail 60 colony 2>&1 || true
  exit 1
}
cleanup() {
  [ -f "$DIR/docker-compose.yml" ] &&
    docker compose --project-directory "$DIR" -f "$DIR/docker-compose.yml" down -v >/dev/null 2>&1
  docker rm -f colony-test-feed colony-updater-refresh >/dev/null 2>&1 || true
  docker rmi "$COLONY_IMAGE:local" "$COLONY_IMAGE:local-previous" "$COLONY_UPDATER_IMAGE:local" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

command -v jq >/dev/null || { echo "jq is needed" >&2; exit 1; }

echo "Update test, build from a clone (port $PORT)"
start=$(date +%s)

# ---- the clone (commit A), its stand-in origin, and a second clone to push from ---------------
mkdir -p "$SRC"
git -C "$ROOT" archive HEAD | tar -x -C "$SRC"
git -C "$SRC" init --quiet -b main
git -C "$SRC" add -A
git -C "$SRC" commit --quiet -m "Colony (A)"
git clone --quiet --bare "$SRC" "$ORIGIN"
git -C "$SRC" remote add origin https://github.com/Soup9x/Colony.git
git -C "$SRC" config "url.$ORIGIN.insteadOf" https://github.com/Soup9x/Colony.git
git -C "$SRC" fetch --quiet origin
git -C "$SRC" branch --quiet --set-upstream-to=origin/main main
git clone --quiet "$ORIGIN" "$DEV"
A="$(git -C "$SRC" rev-parse HEAD)"
push() { git -C "$DEV" commit --quiet -am "$1" && git -C "$DEV" push --quiet origin HEAD:main && git -C "$DEV" rev-parse HEAD; }

# ---- 1. install --build ------------------------------------------------------------------------
out="$("$SRC/deploy/install.sh" --build --yes --dir "$DIR" --port "$PORT" 2>&1)" || { echo "$out"; fail "install failed"; }
code="$(grep -oE '[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}' <<<"$out" | head -1)"
[ -n "$code" ] || { echo "$out"; fail "no setup code"; }
grep -qx 'COMPOSE_PROFILES=updater' "$DIR/.env" || fail "the updater isn't turned on in .env"
grep -qx "COLONY_SOURCE_DIR=$SRC" "$DIR/.env" || fail "COLONY_SOURCE_DIR isn't the clone"
[ "$(docker inspect -f '{{.State.Running}}' colony-updater 2>/dev/null)" = true ] || fail "colony-updater isn't running"
pass "install --build starts the updater with the clone ($(($(date +%s) - start))s)"

# The agent builds are signed with this install's own key, and numbered by the commits that
# changed the agent (one so far), so agents update themselves to the next build.
agent_builds() { docker exec colony cat /app/agent/builds.json; }
signed_as() {
  local b
  b="$(agent_builds)" || return 1
  [ "$(jq -r .version <<<"$b")" = "$1" ] && [ "$(jq '[.files[] | select(.signature)] | length' <<<"$b")" = 5 ]
}
[ "$(stat -c %a "$DIR/agent-signing.key")" = 600 ] || fail "no private agent signing key in the install folder"
signed_as 0.0.0-dev.1 || { agent_builds; fail "the agent builds of install --build aren't signed as 0.0.0-dev.1"; }
key_before="$(sha256sum <"$DIR/agent-signing.key")"
pass "install --build signs its agent builds with the install's own key"

# Like an install from before COLONY_INSTALL_DIR: the updater has this folder at /install.
# Updating must still bring the updater back with the real folder (it once got an empty one).
grep -q "^COLONY_INSTALL_DIR=$DIR\$" "$DIR/.env" || fail "install.sh didn't set COLONY_INSTALL_DIR"
sed -i '/^COLONY_INSTALL_DIR=/d' "$DIR/.env"
docker compose --project-directory "$DIR" -f "$DIR/docker-compose.yml" up -d --no-deps updater >/dev/null 2>&1 ||
  fail "couldn't recreate the updater the old way"
updater_mount() { docker inspect -f '{{range .Mounts}}{{if eq .Source "'"$DIR"'"}}{{.Destination}}{{end}}{{end}}' colony-updater; }
[ "$(updater_mount)" = /install ] || fail "the updater isn't set up like an old install"

# GitHub's compare API, answered from the stand-in origin's history.
mkdir -p "$WORK/feed"
cat >"$WORK/feed/server.mjs" <<'EOF'
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
createServer((req, res) => {
  const ok = req.url.startsWith('/repos/Soup9x/Colony/compare/');
  res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' });
  res.end(ok ? readFileSync('/feed/compare.json') : '{"message":"Not Found"}');
}).listen(8080);
EOF
feed() { # feed BASE: main compared with BASE
  raw() { git -C "$DEV" log -1 --format='%H%x00%s%x00%cI' "$1" | jq -R 'split("\u0000") | {sha: .[0], commit: {message: .[1], author: {name: "test", date: .[2]}}}'; }
  local commits=() c
  for c in $(git -C "$DEV" rev-list --reverse "$1..origin/main"); do commits+=("$(raw "$c")"); done
  jq -n --argjson base "$(raw "$1")" --argjson commits "$(printf '%s\n' "${commits[@]}" | jq -s .)" \
    '{status: (if ($commits | length) > 0 then "ahead" else "identical" end), ahead_by: ($commits | length),
      behind_by: 0, base_commit: $base, merge_base_commit: $base, commits: $commits}' >"$WORK/feed/compare.json"
}
git -C "$DEV" fetch --quiet origin
feed "$A"
docker run -d --name colony-test-feed --network colony_default --network-alias fake-github \
  -v "$WORK/feed:/feed:ro" node:26-alpine node /feed/server.mjs >/dev/null
echo "COLONY_GITHUB_API_URL=http://fake-github:8080" >>"$DIR/.env"
docker compose --project-directory "$DIR" -f "$DIR/docker-compose.yml" up -d >/dev/null 2>&1

# ---- the API, as the browser uses it -----------------------------------------------------------
api() { # api METHOD PATH [JSON]
  local body=("${@:3}")
  [ "$1" = GET ] || [ "${#body[@]}" -gt 0 ] || body=('{}')
  curl -sS -b "$JAR" -c "$JAR" -X "$1" "$URL/api/v1$2" -H "origin: $URL" -H "x-colony-csrf: $CSRF" \
    -H 'content-type: application/json' ${body:+--data "${body[0]}"}
}
wait_for() { # wait_for SECONDS DESCRIPTION COMMAND...
  local limit="$1" what="$2"; shift 2
  local t=0
  until "$@" >/dev/null 2>&1; do
    [ "$t" -lt "$limit" ] || fail "timed out after ${limit}s waiting for: $what"
    sleep 3; t=$((t + 3))
  done
}
ready() { grep -q ready <<<"$(curl -fsS "$URL/readyz")"; }
sha_is() { [ "$(api GET /version | jq -r .sha)" = "$1" ]; }
last_is() { [ "$(api GET /updates | jq -r '.install.last.target // empty') $(api GET /updates | jq -r '.install.last.result // empty')" = "$1 $2" ]; }
offered() { [ "$(api POST /updates/check | jq -r .install.available)" = true ]; }

wait_for 240 "Colony ready" ready
api POST /setup/verify-code "{\"code\":\"$code\"}" >/dev/null
CSRF="$(api POST /setup/admin "{\"code\":\"$code\",\"username\":\"admin\",\"password\":\"correct horse battery staple 9\"}" | jq -r .csrfToken)"
[ -n "$CSRF" ] && [ "$CSRF" != null ] || fail "couldn't create the admin account"
sha_is "$A" || fail "Colony doesn't know it was built from $A"
api PATCH /updates/settings '{"updateCheckHours":12}' >/dev/null
v="$(api POST /updates/check)"
[ "$(jq -r .install.reason <<<"$v")" = no_update ] || { echo "$v"; fail "expected nothing to update to"; }
pass "Colony runs A, reaches the updater, and main has nothing newer"

# ---- 2. commit B on main → Update now ---------------------------------------------------------
echo "B" >>"$DEV/README.md"
echo "// B" >>"$DEV/agent/cmd/colony-agent/main.go" # the agent changed too: its next build
B="$(push "Say B (#7)")"
feed "$A"
wait_for 60 "Update now offered for B" offered
r="$(api POST /updates/install "{\"version\":\"$B\"}")"
[ "$(jq -r .install.job.target <<<"$r")" = "$B" ] || { echo "$r"; fail "the update to B didn't start"; }
wait_for 1200 "Colony on B" sha_is "$B"
wait_for 120 "the result recorded" last_is "$B" updated
[ "$(git -C "$SRC" rev-parse HEAD)" = "$B" ] || fail "the clone wasn't moved to B"
[ -z "$(git -C "$SRC" status --porcelain --untracked-files=no)" ] || fail "the clone has changes after the update"
[ "$(stat -c %U "$SRC/README.md")" = "$(id -un)" ] || fail "the updater changed who owns the clone's files"
[ "$(api GET /updates | jq -r '.install.last.changes[0].title')" = "#7 Say B" ] || fail "no list of what changed"
pass "Update now: A → B, built from the clone, clone moved to B ($(($(date +%s) - start))s)"
signed_as 0.0.0-dev.2 || { agent_builds; fail "Update now didn't sign the next agent build as 0.0.0-dev.2"; }
[ "$key_before" = "$(sha256sum <"$DIR/agent-signing.key")" ] || fail "Update now replaced the agent signing key"
pass "Update now signs the next agent build with the same key"

# ---- 3. a commit that never starts; the clone has a local change → refused ---------------------
sed -i '1i if (process.env.COLONY_BUILD_SHA) { console.error("C: broken on purpose"); process.exit(1); }' "$DEV/core/src/main.ts"
C="$(push "Break on purpose")"
feed "$B"
echo "mine" >>"$SRC/README.md"
wait_for 180 "the updater back after refreshing itself, and C offered" offered
[ "$(updater_mount)" = "$DIR" ] || fail "the refreshed updater doesn't have the install folder at its own path"
[ "$(docker inspect -f '{{.RestartCount}}' colony-updater)" = 0 ] || fail "the refreshed updater keeps restarting"
pass "the updater refreshed itself with the real install folder (also on an old install)"
pre_update_backups() { grep -c pre-update <<<"$(docker exec colony colony backup list)" || true; }
backups_before="$(pre_update_backups)"
r="$(api POST /updates/install "{\"version\":\"$C\"}")"
[ "$(jq -r .error <<<"$r")" = dirty ] || { echo "$r"; fail "a clone with local changes wasn't refused"; }
grep -q 'uncommitted changes' <<<"$(jq -r .message <<<"$r")" || { echo "$r"; fail "no reason for the refusal"; }
# Refused before anything began: no job, no failed update on record, no backup made for it.
u="$(api GET /updates)"
[ "$(jq -r '.install.job // empty' <<<"$u")" = "" ] || { echo "$u"; fail "a refused update left a job"; }
last_is "$B" updated || { echo "$u"; fail "the refusal was recorded as an update"; }
[ "$(pre_update_backups)" = "$backups_before" ] || fail "a backup was made for an update that was refused"
sha_is "$B" || fail "Colony isn't on B any more"
[ "$(git -C "$SRC" rev-parse HEAD)" = "$B" ] || fail "the clone moved"
grep -qx mine <<<"$(tail -1 "$SRC/README.md")" || fail "the local change was lost"
pass "a clone with local changes is refused before the backup, nothing changed"

# ---- 4. the change undone → C never starts → automatic rollback --------------------------------
git -C "$SRC" checkout --quiet -- README.md
wait_for 60 "C offered" offered
api POST /updates/install "{\"version\":\"$C\"}" >/dev/null
wait_for 1500 "the rollback recorded" last_is "$C" rolled-back
sha_is "$B" || fail "not back on B"
[ "$(git -C "$SRC" rev-parse HEAD)" = "$B" ] || fail "the clone wasn't put back on B"
u="$(api GET /updates)"
grep -q 'keeps stopping' <<<"$(jq -r .install.last.error <<<"$u")" || { echo "$u"; fail "no reason for the rollback"; }
[ "$(jq -r .intervalHours <<<"$u")" = 12 ] || fail "settings didn't survive the rollback"
[ "$(api GET '/activity?action=backup.restore' | jq '.items | length')" -ge 1 ] ||
  fail "the pre-update backup wasn't restored"
pass "Update now: B → broken C rolled back to B, clone back on B, backup restored"

echo "PASS in $(($(date +%s) - start))s"
