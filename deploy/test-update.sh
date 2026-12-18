#!/usr/bin/env bash
# End-to-end test of "Update now" (Phase 6) against the real Docker daemon. CI runs it; it
# creates containers named colony*, so it refuses to run next to an existing Colony.
#
#   ./deploy/test-update.sh [port]
#
# A local registry stands in for GHCR and a small server for GitHub's release feed. Three
# versions are built from this checkout: 1.0.0, 1.1.0, and 1.2.0, which crashes on start.
#   1. install.sh installs "1" from the registry and pins it to 1.0.0; the updater runs
#   2. the feed says 1.1.0: Update now → backup, new version up, the updater refreshed itself
#   3. the feed says 1.2.0: Update now → it never comes up → rolled back to 1.1.0 and the
#      pre-update backup restored, all by itself
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${1:-18090}"
REG=localhost:5555
WORK="$(mktemp -d)"
DIR="$WORK/colony"
URL="http://localhost:$PORT"
JAR="$WORK/cookies"
CSRF=""
pass() { printf '  \e[32m✓\e[0m %s\n' "$*"; }
fail() {
  printf '  \e[31m✗\e[0m %s\n' "$*"
  echo "--- docker ps"; docker ps -a --format '{{.Names}} {{.Image}} {{.Status}}' || true
  echo "--- colony-updater logs"; docker logs --tail 60 colony-updater 2>&1 || true
  echo "--- colony logs"; docker logs --tail 60 colony 2>&1 || true
  exit 1
}

cleanup() {
  [ -f "$DIR/docker-compose.yml" ] &&
    docker compose --project-directory "$DIR" -f "$DIR/docker-compose.yml" down -v >/dev/null 2>&1
  docker rm -f colony-test-registry colony-test-feed colony-updater-refresh >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

grep -qxE 'colony|colony-updater' <<<"$(docker ps -a --format '{{.Names}}')" &&
  { echo "A Colony container already exists; this test only runs on a machine without one." >&2; exit 1; }
command -v jq >/dev/null || { echo "jq is needed" >&2; exit 1; }

echo "Update test (port $PORT)"
start=$(date +%s)

# ---- images: 1.0.0, 1.1.0 and a broken 1.2.0 in a local registry ------------------------
docker run -d --name colony-test-registry -p 127.0.0.1:5555:5000 registry:3 >/dev/null
for v in 1.0.0 1.1.0; do
  docker build -q -f "$ROOT/deploy/Dockerfile" --build-arg "COLONY_VERSION=$v" -t "$REG/colony:$v" "$ROOT" >/dev/null
  docker build -q -f "$ROOT/deploy/Dockerfile" --target updater --build-arg "COLONY_VERSION=$v" \
    -t "$REG/colony-updater:$v" "$ROOT" >/dev/null
done
# 1.2.0 says it's 1.2.0 and exits at once: a release that never comes up.
docker build -q -t "$REG/colony:1.2.0" - >/dev/null <<EOF
FROM $REG/colony:1.1.0
ENV COLONY_BUILD_VERSION=1.2.0
LABEL org.opencontainers.image.version=1.2.0
CMD ["node", "-e", "console.error('1.2.0: broken on purpose'); process.exit(1)"]
EOF
docker tag "$REG/colony-updater:1.1.0" "$REG/colony-updater:1.2.0"
# "1" is the alias a fresh install asks for.
docker tag "$REG/colony:1.0.0" "$REG/colony:1"
docker tag "$REG/colony-updater:1.0.0" "$REG/colony-updater:1"
for i in colony colony-updater; do
  for v in 1 1.0.0 1.1.0 1.2.0; do docker push -q "$REG/$i:$v" >/dev/null; done
done
# Only the registry has them now, as on a fresh host.
for i in colony colony-updater; do
  for v in 1 1.0.0 1.1.0 1.2.0; do docker rmi "$REG/$i:$v" >/dev/null; done
done
pass "registry with 1.0.0, 1.1.0 and a broken 1.2.0 ($(($(date +%s) - start))s)"

# ---- 1. install "1" → pinned to 1.0.0, updater running ----------------------------------
out="$(COLONY_IMAGE="$REG/colony" COLONY_UPDATER_IMAGE="$REG/colony-updater" \
  "$ROOT/deploy/install.sh" --yes --dir "$DIR" --port "$PORT" 2>&1)" || { echo "$out"; fail "install failed"; }
code="$(grep -oE '[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}' <<<"$out" | head -1)"
[ -n "$code" ] || { echo "$out"; fail "no setup code"; }
grep -qx 'COLONY_VERSION=1.0.0' "$DIR/.env" || { echo "$out"; fail "COLONY_VERSION wasn't pinned to 1.0.0"; }
grep -qx 'COMPOSE_PROFILES=updater' "$DIR/.env" || fail "the updater isn't turned on in .env"
[ "$(stat -c %a "$DIR/.env")" = 600 ] || fail ".env is not mode 600"
[ "$(docker inspect -f '{{.State.Running}}' colony-updater 2>/dev/null)" = true ] || fail "colony-updater isn't running"
pass "install pins \"1\" to 1.0.0 and starts the updater"

# The stand-in for GitHub, on the stack's network; Colony asks it instead of api.github.com.
mkdir -p "$WORK/feed"
cat >"$WORK/feed/server.mjs" <<'EOF'
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
createServer((req, res) => {
  const ok = req.url.startsWith('/repos/Soup9x/Colony/releases/latest');
  res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' });
  res.end(ok ? readFileSync('/feed/latest.json') : '{"message":"Not Found"}');
}).listen(8080);
EOF
feed() {
  printf '{"tag_name":"v%s","name":"Colony %s","body":"Notes for %s","html_url":"https://github.com/Soup9x/Colony/releases/tag/v%s","published_at":"2026-12-20T10:00:00Z"}' \
    "$1" "$1" "$1" "$1" >"$WORK/feed/latest.json"
}
feed 1.0.0
docker run -d --name colony-test-feed --network colony_default --network-alias fake-github \
  -v "$WORK/feed:/feed:ro" node:26-alpine node /feed/server.mjs >/dev/null
echo "COLONY_GITHUB_API_URL=http://fake-github:8080" >>"$DIR/.env"
docker compose --project-directory "$DIR" -f "$DIR/docker-compose.yml" up -d >/dev/null 2>&1

# ---- the API, as the browser uses it ---------------------------------------------------------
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
version_is() { [ "$(api GET /version | jq -r .version)" = "$1" ]; }
last_is() { [ "$(api GET /updates | jq -r '.install.last.result // empty')" = "$1" ]; }

wait_for 240 "Colony ready" ready
api POST /setup/verify-code "{\"code\":\"$code\"}" >/dev/null
CSRF="$(api POST /setup/admin "{\"code\":\"$code\",\"username\":\"admin\",\"password\":\"correct horse battery staple 9\"}" | jq -r .csrfToken)"
[ -n "$CSRF" ] && [ "$CSRF" != null ] || fail "couldn't create the admin account"
# A setting to find again after the rollback.
api PATCH /updates/settings '{"updateCheckHours":12}' >/dev/null
v="$(api GET /updates)"
[ "$(jq -r .install.updaterVersion <<<"$v")" = 1.0.0 ] || { echo "$v"; fail "Colony can't reach the updater"; }
pass "Colony reaches the updater"

# ---- 2. update to 1.1.0 -----------------------------------------------------------------------
feed 1.1.0
v="$(api POST /updates/check)"
[ "$(jq -r .install.available <<<"$v")" = true ] || { echo "$v"; fail "Update now isn't offered for 1.1.0"; }
r="$(api POST /updates/install '{"version":"1.1.0"}')"
[ "$(jq -r .install.job.target <<<"$r")" = 1.1.0 ] || { echo "$r"; fail "the update didn't start"; }
wait_for 600 "Colony 1.1.0" version_is 1.1.0
wait_for 120 "the result recorded" last_is updated
grep -qx 'COLONY_VERSION=1.1.0' "$DIR/.env" || fail ".env wasn't moved to 1.1.0"
[ "$(api GET /updates | jq -r .install.last.release.notes)" = "Notes for 1.1.0" ] || fail "no release notes after the update"
updater_on() {
  [ "$(docker inspect -f '{{.Config.Image}} {{.State.Running}}' colony-updater)" = "$REG/colony-updater:1.1.0 true" ]
}
wait_for 120 "the updater on 1.1.0" updater_on
[ "$(stat -c %a "$DIR/.env")" = 600 ] || fail ".env lost its mode"
pass "Update now: 1.0.0 → 1.1.0, release notes shown, the updater moved to 1.1.0 too"

# ---- 3. update to the broken 1.2.0 → automatic rollback -----------------------------------------
feed 1.2.0
api POST /updates/check >/dev/null
r="$(api POST /updates/install '{"version":"1.2.0"}')"
[ "$(jq -r .install.job.target <<<"$r")" = 1.2.0 ] || { echo "$r"; fail "the update to 1.2.0 didn't start"; }
wait_for 600 "the rollback recorded" last_is rolled-back
version_is 1.1.0 || fail "not back on 1.1.0"
grep -qx 'COLONY_VERSION=1.1.0' "$DIR/.env" || fail ".env wasn't put back to 1.1.0"
u="$(api GET /updates)"
grep -q 'keeps stopping' <<<"$(jq -r .install.last.error <<<"$u")" || { echo "$u"; fail "no reason for the rollback"; }
[ "$(jq -r .intervalHours <<<"$u")" = 12 ] || fail "settings didn't survive the rollback"
[ "$(api GET '/activity?action=backup.restore' | jq '.items | length')" -ge 1 ] ||
  fail "the pre-update backup wasn't restored"
[ "$(api GET '/activity?action=update.install' | jq -r '[.items[].details.result] | join(",")')" = "rolled-back,updated" ] ||
  fail "the activity log doesn't have both updates"
[ "$(grep -c pre-update <<<"$(docker exec colony colony backup list)")" -eq 2 ] ||
  fail "colony backup list doesn't show both pre-update backups"
pass "Update now: 1.1.0 → broken 1.2.0 rolled back to 1.1.0, backup restored, settings kept"

echo "PASS in $(($(date +%s) - start))s"
