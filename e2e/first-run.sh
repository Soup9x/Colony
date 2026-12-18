#!/usr/bin/env bash
# The Phase 1 acceptance test, and every later phase's regression test:
# "a new user goes from nothing to signed in on a dashboard in under 5 minutes".
#
#   ./e2e/first-run.sh [port]
#
# From nothing (no install folder, no volumes) it runs the real installer (--build, since
# the repo is private), reads the setup code from the installer's output like a user would,
# drives the wizard in a browser (Playwright, in its container), and fails if the whole thing
# takes 5 minutes or more. Image build time counts, so this is a worst case.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${1:-18080}"
LIMIT=300
WORK="$(mktemp -d)"
DIR="$WORK/colony"

cleanup() {
  [ -f "$DIR/docker-compose.yml" ] &&
    docker compose --project-directory "$DIR" -f "$DIR/docker-compose.yml" down -v >/dev/null 2>&1
  rm -rf "$WORK"
}
trap cleanup EXIT

grep -qx colony <<<"$(docker ps -a --format '{{.Names}}')" &&
  { echo "A container named 'colony' already exists; stop it before running this test." >&2; exit 1; }

# Test fixtures, not part of the timed path: modules packed from source.
echo "==> Packing the hello and apps modules for the module tests"
"$ROOT/dev" sh -c 'pnpm --filter @colony/sdk build >/dev/null && (cd modules/hello && pnpm run pack >/dev/null) && cd modules/apps && pnpm run pack >/dev/null'

start=$(date +%s)
echo "==> Installing Colony (fresh, port $PORT)"
out="$("$ROOT/deploy/install.sh" --yes --build --dir "$DIR" --port "$PORT" 2>&1)" || { echo "$out"; exit 1; }
code="$(grep -oE '[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}' <<<"$out" | head -1)"
[ -n "$code" ] || { echo "$out"; echo "No setup code in the installer output" >&2; exit 1; }
echo "    installed in $(($(date +%s) - start))s, setup code shown"

echo "==> Running the first-run browser test"
COLONY_URL="http://localhost:$PORT" COLONY_SETUP_CODE="$code" "$ROOT/dev" e2e "$@"

total=$(($(date +%s) - start))
if [ "$total" -ge "$LIMIT" ]; then
  echo "FAIL: nothing -> signed in on a dashboard took ${total}s (limit ${LIMIT}s)" >&2
  exit 1
fi
echo "PASS: nothing -> signed in on a dashboard in ${total}s (limit ${LIMIT}s)"
