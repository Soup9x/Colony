# shellcheck shell=bash
# Sourced by the test scripts before they install anything.
#
# They install into a temporary folder, but under the Compose project name every install
# uses ("colony"), and they end with `down -v`. On a machine with a real Colony that would
# delete its database and data volumes, running or stopped. So: refuse if anything of a
# "colony" project is there, containers or volumes.
colony_test_guard() {
  local found
  found="$(
    docker ps -a --format '{{.Names}}' | grep -x -e colony -e colony-db -e colony-updater
    docker volume ls -q --filter label=com.docker.compose.project=colony
  )" || true
  [ -z "$found" ] && return 0
  {
    echo "This machine has a Colony install (or leftovers of one):"
    while IFS= read -r name; do echo "  $name"; done <<<"$found"
    echo "This test would delete its data: it ends with 'docker compose down -v' for the same"
    echo "project name. Run it on a machine without Colony (CI does). If these are leftovers of"
    echo "an earlier test run, and only then, remove them first:"
    echo "  docker rm -f colony colony-db colony-updater"
    echo "  docker volume rm \$(docker volume ls -q --filter label=com.docker.compose.project=colony)"
  } >&2
  exit 1
}
