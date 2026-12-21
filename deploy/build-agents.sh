#!/bin/sh
# Build the agent for every platform Colony serves, plus builds.json with their checksums.
# Used by deploy/Dockerfile (the core image bundles them under /app/agent) and for testing.
#   deploy/build-agents.sh <out-dir> [version]
# Signs them when COLONY_AGENT_SIGNING_KEY_FILE names the release key (CI);
# COLONY_REQUIRE_SIGNED=1 fails without one.
# A build from a clone (install.sh --build, "Update now") has its own key instead:
# COLONY_AGENT_LOCAL_KEY set (to anything) compiles that key's public half into the agents,
# so they update themselves to later builds of the same install (docs/AGENT.md#updates).
set -eu

OUT=$1
VERSION=${2:-0.0.0-dev}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
cd "$ROOT/agent"

KEY=${COLONY_AGENT_SIGNING_KEY_FILE:-}
[ -n "$KEY" ] && [ -s "$KEY" ] || KEY=''
LOCAL=internal/update/keys/local-install.pem
rm -f "$LOCAL"
if [ -n "${COLONY_AGENT_LOCAL_KEY:-}" ] && [ -n "$KEY" ]; then
  # Releases only trust the keys in the repository.
  [ "${COLONY_REQUIRE_SIGNED:-0}" != 1 ] || {
    echo "COLONY_AGENT_LOCAL_KEY is for builds from a clone, not for releases" >&2
    exit 1
  }
  COLONY_AGENT_SIGNING_KEY_FILE=$KEY go run ./cmd/colony-sign -pubkey >"$LOCAL.tmp"
  mv "$LOCAL.tmp" "$LOCAL"
fi

json="{\"version\":\"$VERSION\",\"files\":["
sep=''
for target in linux/amd64 linux/arm64 linux/arm windows/amd64 freebsd/amd64; do
  os=${target%/*}
  arch=${target#*/}
  ext=''
  [ "$os" = windows ] && ext=.exe
  file="colony-agent-$os-$arch$ext"
  CGO_ENABLED=0 GOOS=$os GOARCH=$arch GOARM=7 \
    go build -trimpath -ldflags "-s -w -X main.version=$VERSION" -o "$OUT/$file" ./cmd/colony-agent
  sum=$(sha256sum "$OUT/$file" | cut -d' ' -f1)
  size=$(wc -c <"$OUT/$file" | tr -d ' ')
  json="$json$sep{\"os\":\"$os\",\"arch\":\"$arch\",\"file\":\"$file\",\"sha256\":\"$sum\",\"size\":$size}"
  sep=','
done
printf '%s]}\n' "$json" >"$OUT/builds.json"

# Signatures for self-update (docs/AGENT.md#updates). The release key exists only as a
# release-workflow secret, an install's own key only in its install folder; without a key
# the builds are unsigned and agents won't self-update to them (they still install fine).
if [ -n "$KEY" ]; then
  COLONY_AGENT_SIGNING_KEY_FILE=$KEY go run ./cmd/colony-sign "$OUT"
elif [ "${COLONY_REQUIRE_SIGNED:-0}" = 1 ]; then
  echo "COLONY_REQUIRE_SIGNED=1 but no signing key (COLONY_AGENT_SIGNING_KEY_FILE)" >&2
  exit 1
fi
echo "agent $VERSION built into $OUT"
