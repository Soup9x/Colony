#!/usr/bin/env bash
# Two Docker hosts for the Docker module's e2e test (e2e/tests/docker.spec.ts): real agents
# (the colony-agent image install.sh --build made) on this machine's Docker, one allowing
# actions and one read-only, plus two test containers. Run by e2e/first-run.sh:
#
#   e2e/docker-hosts.sh up <port> <state-dir>   # after first-run.spec.ts saved the admin session
#   e2e/docker-hosts.sh check <state-dir>       # after the specs: the restart really happened
#   e2e/docker-hosts.sh down
#
# It only touches containers named colony-e2e-*. CI runs it; on a machine with other
# containers, the agents would list those too (read-only, but don't run it next to a real
# install).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AUTH="$ROOT/e2e/.auth/admin.json"
WORKLOAD_IMAGE=busybox:1
NAMES=(colony-e2e-agent-a colony-e2e-agent-b colony-e2e-web colony-e2e-done)

fail() { echo "docker-hosts: $*" >&2; exit 1; }

down() {
  docker rm -f -v "${NAMES[@]}" >/dev/null 2>&1 || true
}

up() {
  local port="$1" state="$2" url cookie csrf
  command -v jq >/dev/null || fail "needs jq"
  [ -f "$AUTH" ] || fail "no admin session in $AUTH (run the first-run project first)"
  url="http://localhost:$port"
  cookie="$(jq -r '[.cookies[] | "\(.name)=\(.value)"] | join("; ")' "$AUTH")"
  api() { # api METHOD PATH [curl args]
    local m="$1" p="$2"
    shift 2
    curl -fsS -X "$m" "$url/api/v1$p" -H "cookie: $cookie" -H "origin: $url" \
      -H "x-colony-csrf: ${csrf:-}" "$@"
  }
  csrf="$(api GET /auth/me | jq -r .csrfToken)"

  echo "    installing the Docker module"
  local zip
  zip="$ROOT/modules/docker/docker-$(jq -r .version "$ROOT/modules/docker/manifest.json").zip"
  [ -f "$zip" ] || fail "modules/docker isn't packed"
  if ! api GET /modules/docker >/dev/null 2>&1; then
    api POST '/modules/upload?approve=1' -H 'content-type: application/zip' --data-binary "@$zip" >/dev/null
  fi
  for _ in $(seq 60); do
    [ "$(api GET /modules/docker | jq -r .run.state)" = running ] && break
    sleep 1
  done

  echo "    starting two agents and two test containers"
  down
  docker pull -q "$WORKLOAD_IMAGE" >/dev/null
  docker run -d --init --name colony-e2e-web --label colony-e2e=1 "$WORKLOAD_IMAGE" sleep 86400 >/dev/null
  docker run --name colony-e2e-done --label colony-e2e=1 "$WORKLOAD_IMAGE" true >/dev/null
  docker inspect -f '{{.State.StartedAt}}' colony-e2e-web >"$state/web-started"

  local conn image fp server
  conn="$(api GET /agents/connection)"
  image="$(jq -r .dockerImage <<<"$conn")"
  fp="$(jq -r '.fingerprint // empty' <<<"$conn")"
  docker image inspect "$image" >/dev/null 2>&1 || fail "no agent image $image (install.sh --build makes it)"
  grep -qx docker <<<"$(jq -r '.collectors[]' <<<"$conn")" || fail "Colony doesn't ask agents for docker"
  server="https://localhost:$port" # Colony's own port also answers TLS for agents
  agent() { # agent NAME HOSTNAME ALLOW
    local token
    token="$(api POST /agents/tokens -H 'content-type: application/json' --data '{}' | jq -r .token)"
    docker run -d --name "$1" --network host \
      -e COLONY_SERVER="$server" -e COLONY_TOKEN="$token" ${fp:+-e COLONY_FINGERPRINT="$fp"} \
      ${3:+-e COLONY_ALLOW_ACTIONS=1} -e COLONY_AGENT_HOSTNAME="$2" \
      -v /var/run/docker.sock:/var/run/docker.sock "$image" >/dev/null
  }
  agent colony-e2e-agent-a e2e-dock-a 1
  agent colony-e2e-agent-b e2e-dock-b ''

  echo "    waiting for both hosts' containers in Colony"
  local data=''
  for _ in $(seq 90); do
    data="$(api GET /pages/docker.containers/data 2>/dev/null || true)"
    if [ "$(jq '[.data.hosts[]? | select(.at != null) | select(any(.containers[]; .name == "colony-e2e-web"))] | length' <<<"${data:-{\}}")" = 2 ]; then
      echo "    both hosts report their containers"
      return 0
    fi
    sleep 1
  done
  echo "$data" | head -c 2000 >&2
  docker logs colony-e2e-agent-a 2>&1 | tail -20 >&2
  fail "the agents' containers didn't show up in Colony"
}

check() {
  local state="$1" before after
  before="$(cat "$state/web-started")"
  after="$(docker inspect -f '{{.State.StartedAt}} {{.State.Running}}' colony-e2e-web)"
  [ "${after#* }" = true ] || fail "colony-e2e-web isn't running after the test ($after)"
  [ "${after% *}" != "$before" ] || fail "colony-e2e-web wasn't restarted from Colony"
  echo "    colony-e2e-web was restarted from Colony and runs again"
}

case "${1:-}" in
  up) up "${2:?port}" "${3:?state dir}" ;;
  check) check "${2:?state dir}" ;;
  down) down ;;
  *) fail "usage: $0 up <port> <state-dir> | check <state-dir> | down" ;;
esac
