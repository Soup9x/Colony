# Colony core image. Build from the repo root:
#   docker build -f deploy/Dockerfile -t ghcr.io/soup9x/colony:local .
# Multi-arch (CI): docker buildx build --platform linux/amd64,linux/arm64 ...

ARG NODE_IMAGE=node:26-alpine
ARG GO_IMAGE=golang:1.27-alpine

# ---- agents: every agent build Colony serves to hosts (install + self-update) ----------
FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS agents
ARG COLONY_VERSION=0.0.0-dev
WORKDIR /src
COPY agent/go.mod agent/go.sum agent/
RUN cd agent && go mod download
COPY agent agent
COPY deploy/build-agents.sh deploy/
# The signing key comes as a BuildKit secret (never stored in a layer). Release builds pass
# the release key and COLONY_REQUIRE_SIGNED=1. A build from a clone passes the key of that
# install and COLONY_AGENT_KEY_ID (which key: a new one rebuilds the agents), and its public
# half is compiled into the agents; COLONY_AGENT_VERSION then numbers the agent builds, so
# a later one counts as newer. With no key the builds are unsigned and agents don't self-update.
ARG COLONY_REQUIRE_SIGNED=0
ARG COLONY_AGENT_VERSION=
ARG COLONY_AGENT_KEY_ID=
RUN --mount=type=secret,id=agent_signing_key \
    if [ -s /run/secrets/agent_signing_key ]; then \
      export COLONY_AGENT_SIGNING_KEY_FILE=/run/secrets/agent_signing_key; \
    fi; \
    COLONY_REQUIRE_SIGNED="$COLONY_REQUIRE_SIGNED" COLONY_AGENT_LOCAL_KEY="$COLONY_AGENT_KEY_ID" \
      sh deploy/build-agents.sh /out/agent "${COLONY_AGENT_VERSION:-$COLONY_VERSION}"

# ---- build: install deps, compile TypeScript, build the web UI --------------------------
FROM ${NODE_IMAGE} AS build
RUN npm install -g pnpm@12.29.0
WORKDIR /src
# Manifests first so the dependency layer is cached between source changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY core/package.json core/
COPY updater/package.json updater/
COPY sdk/package.json sdk/
COPY web/package.json web/
COPY modules/apps/package.json modules/apps/
COPY modules/essentials/package.json modules/essentials/
COPY modules/attention/package.json modules/attention/
COPY modules/riskwatch/package.json modules/riskwatch/
COPY modules/docker/package.json modules/docker/
COPY modules/hosts/package.json modules/hosts/
COPY modules/speedtest/package.json modules/speedtest/
COPY modules/pulse/package.json modules/pulse/
COPY modules/media/package.json modules/media/
COPY modules/stratum/package.json modules/stratum/
COPY modules/ups/package.json modules/ups/
COPY modules/disks/package.json modules/disks/
COPY modules/local-ai/package.json modules/local-ai/
COPY modules/spotify/package.json modules/spotify/
COPY modules/unifi/package.json modules/unifi/
COPY modules/planner/package.json modules/planner/
COPY modules/ford/package.json modules/ford/
COPY modules/cloudflare/package.json modules/cloudflare/
COPY modules/home-assistant/package.json modules/home-assistant/
COPY modules/vms/package.json modules/vms/
COPY modules/github/package.json modules/github/
COPY modules/steam/package.json modules/steam/
COPY modules/severe-weather/package.json modules/severe-weather/
COPY modules/brief/package.json modules/brief/
COPY modules/bambu/package.json modules/bambu/
COPY modules/claude-code/package.json modules/claude-code/
COPY modules/commute/package.json modules/commute/
COPY modules/xbox/package.json modules/xbox/
COPY modules/playtime/package.json modules/playtime/
COPY modules/news/package.json modules/news/
COPY modules/markets/package.json modules/markets/
COPY modules/amp/package.json modules/amp/
COPY modules/pitwall/package.json modules/pitwall/
COPY modules/palworld/package.json modules/palworld/
COPY modules/tailscale/package.json modules/tailscale/
RUN pnpm install --frozen-lockfile --filter @colony/core... --filter @colony/web... \
      --filter @colony/updater... \
      --filter colony-module-apps... --filter colony-module-essentials... \
      --filter colony-module-attention... \
      --filter colony-module-riskwatch... --filter colony-module-docker... \
      --filter colony-module-hosts... --filter colony-module-speedtest... \
      --filter colony-module-pulse... --filter colony-module-media... \
      --filter colony-module-ups... --filter colony-module-disks... \
      --filter colony-module-stratum... --filter colony-module-local-ai... \
      --filter colony-module-spotify... \
      --filter colony-module-unifi... --filter colony-module-planner... \
      --filter colony-module-ford... --filter colony-module-cloudflare... --filter colony-module-home-assistant... --filter colony-module-vms... \
      --filter colony-module-github... --filter colony-module-steam... \
      --filter colony-module-severe-weather... \
      --filter colony-module-brief... --filter colony-module-bambu... \
      --filter colony-module-claude-code... \
      --filter colony-module-commute... --filter colony-module-xbox... \
      --filter colony-module-playtime... \
      --filter colony-module-news... \
      --filter colony-module-markets... \
      --filter colony-module-amp... \
      --filter colony-module-pitwall... \
      --filter colony-module-palworld... \
      --filter colony-module-tailscale...
COPY tsconfig.base.json ./
COPY sdk sdk
COPY core core
COPY updater updater
COPY web web
COPY registry registry
COPY modules/apps modules/apps
COPY modules/essentials modules/essentials
COPY modules/attention modules/attention
COPY modules/riskwatch modules/riskwatch
COPY modules/docker modules/docker
COPY modules/hosts modules/hosts
COPY modules/speedtest modules/speedtest
COPY modules/pulse modules/pulse
COPY modules/media modules/media
COPY modules/stratum modules/stratum
COPY modules/ups modules/ups
COPY modules/disks modules/disks
COPY modules/local-ai modules/local-ai
COPY modules/spotify modules/spotify
COPY modules/unifi modules/unifi
COPY modules/planner modules/planner
COPY modules/ford modules/ford
COPY modules/cloudflare modules/cloudflare
COPY modules/home-assistant modules/home-assistant
COPY modules/vms modules/vms
COPY modules/github modules/github
COPY modules/steam modules/steam
COPY modules/severe-weather modules/severe-weather
COPY modules/brief modules/brief
COPY modules/bambu modules/bambu
COPY modules/claude-code modules/claude-code
COPY modules/commute modules/commute
COPY modules/xbox modules/xbox
COPY modules/playtime modules/playtime
COPY modules/news modules/news
COPY modules/markets modules/markets
COPY modules/amp modules/amp
COPY modules/pitwall modules/pitwall
COPY modules/palworld modules/palworld
COPY modules/tailscale modules/tailscale
COPY deploy/bundle-modules.mjs deploy/
# "@colony/core..." builds core's workspace dependencies (the SDK) first. The official
# modules are packed into the bundled registry and installed on first boot.
RUN pnpm --filter "@colony/core..." --filter @colony/updater build \
 && node deploy/bundle-modules.mjs registry \
 && pnpm --filter @colony/web build \
 && pnpm --filter @colony/core deploy --prod --legacy /out \
 && cp -r web/dist /out/web \
 && cp -r registry /out/registry

# ---- updater: the colony-updater sidecar (docker build --target updater) ----------------
# Only the Docker CLI with Compose and Buildx, git, and the updater's own code (no
# dependencies). It runs as root because it needs the Docker socket; it runs one fixed
# procedure per kind of install (updater/). git and Buildx are for builds from a clone.
FROM ${NODE_IMAGE} AS updater
ARG COLONY_VERSION=0.0.0-dev
RUN apk add --no-cache docker-cli docker-cli-compose docker-cli-buildx git tini
WORKDIR /app
COPY updater/package.json /app/package.json
COPY --from=build /src/updater/dist /app/dist
ENV NODE_ENV=production \
    COLONY_BUILD_VERSION=${COLONY_VERSION}
LABEL org.opencontainers.image.version=${COLONY_VERSION}
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8090/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--", "node", "/app/dist/main.js"]
CMD ["serve"]

# ---- runtime (the default target) -------------------------------------------------------
FROM ${NODE_IMAGE}
ARG COLONY_VERSION=0.0.0-dev
# pg_dump/pg_restore for pre-migration and scheduled backups; tini reaps child processes
# (module workers) and forwards signals.
RUN apk add --no-cache postgresql18-client tini tar \
 && mkdir -p /data && chown node:node /data
WORKDIR /app
COPY --from=build --chown=node:node /out /app
COPY --from=agents /out/agent /app/agent
COPY --chmod=755 deploy/colony-cli.sh /usr/local/bin/colony
# 1 when built by `install.sh --build`: the UI then points Docker agents at the image that
# script builds next to it (ghcr.io/soup9x/colony-agent:local) instead of a release tag.
ARG COLONY_LOCAL_BUILD=0
ENV NODE_ENV=production \
    COLONY_BUILD_VERSION=${COLONY_VERSION} \
    COLONY_LOCAL_BUILD=${COLONY_LOCAL_BUILD} \
    COLONY_DATA_DIR=/data \
    COLONY_WEB_DIR=/app/web \
    COLONY_REGISTRY_DIR=/app/registry \
    COLONY_AGENT_DIR=/app/agent \
    COLONY_LISTEN_PORT=8080
USER node
VOLUME /data
EXPOSE 8080
# Build info (Admin -> About, /api/v1/version, the update check). Last, so a new commit
# doesn't invalidate the layers above. install.sh --build and the release workflow set them.
ARG COLONY_BUILD_SHA= \
    COLONY_BUILD_BRANCH= \
    COLONY_BUILD_COMMIT_DATE= \
    COLONY_BUILD_TIME= \
    COLONY_BUILD_REPO= \
    COLONY_BUILD_DIRTY=0 \
    COLONY_BUILD_SOURCE_DIR= \
    COLONY_BUILD_INSTALL_DIR=
ENV COLONY_BUILD_SHA=${COLONY_BUILD_SHA} \
    COLONY_BUILD_BRANCH=${COLONY_BUILD_BRANCH} \
    COLONY_BUILD_COMMIT_DATE=${COLONY_BUILD_COMMIT_DATE} \
    COLONY_BUILD_TIME=${COLONY_BUILD_TIME} \
    COLONY_BUILD_REPO=${COLONY_BUILD_REPO} \
    COLONY_BUILD_DIRTY=${COLONY_BUILD_DIRTY} \
    COLONY_BUILD_SOURCE_DIR=${COLONY_BUILD_SOURCE_DIR} \
    COLONY_BUILD_INSTALL_DIR=${COLONY_BUILD_INSTALL_DIR}
LABEL org.opencontainers.image.revision=${COLONY_BUILD_SHA} \
      org.opencontainers.image.created=${COLONY_BUILD_TIME} \
      org.opencontainers.image.version=${COLONY_VERSION}
HEALTHCHECK --interval=10s --timeout=3s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "/app/dist/main.js"]
