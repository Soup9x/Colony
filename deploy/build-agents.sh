#!/bin/sh
# Build the agent for every platform Colony serves, plus builds.json with their checksums.
# Used by deploy/Dockerfile (the core image bundles them under /app/agent) and for testing.
#   deploy/build-agents.sh <out-dir> [version]
# Signs them when COLONY_AGENT_SIGNING_KEY_FILE names the release key (CI);
# COLONY_REQUIRE_SIGNED=1 fails without one.
set -eu

OUT=$1
VERSION=${2:-0.0.0-dev}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
cd "$ROOT/agent"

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

# Release signatures for self-update (docs/AGENT.md#updates). The private key exists only
# as a release-workflow secret; without it the builds are unsigned and agents won't
# self-update to them (they still install fine).
if [ -n "${COLONY_AGENT_SIGNING_KEY_FILE:-}" ] && [ -s "$COLONY_AGENT_SIGNING_KEY_FILE" ]; then
  go run ./cmd/colony-sign "$OUT"
elif [ "${COLONY_REQUIRE_SIGNED:-0}" = 1 ]; then
  echo "COLONY_REQUIRE_SIGNED=1 but no signing key (COLONY_AGENT_SIGNING_KEY_FILE)" >&2
  exit 1
fi
echo "agent $VERSION built into $OUT"
