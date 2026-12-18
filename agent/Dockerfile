# Colony agent, Docker build: for hosts where you'd rather not install a service (and for
# the Colony host itself). Build from the repo root:
#   docker build -f agent/Dockerfile -t ghcr.io/soup9x/colony-agent:local .
# The container enrolls itself from COLONY_SERVER / COLONY_TOKEN / COLONY_FINGERPRINT on
# first start and keeps its credential in the /var/lib/colony-agent volume. It doesn't
# update itself: pull a new image instead.

ARG GO_IMAGE=golang:1.27-alpine

FROM --platform=$BUILDPLATFORM ${GO_IMAGE} AS build
ARG TARGETOS TARGETARCH TARGETVARIANT
ARG VERSION=0.0.0-dev
WORKDIR /src
COPY agent/go.mod agent/go.sum ./
RUN go mod download
COPY agent/ ./
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH GOARM=${TARGETVARIANT#v} \
    go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" -o /out/colony-agent ./cmd/colony-agent

FROM alpine:3
# CA certificates for Colony behind a reverse proxy with a real certificate.
RUN apk add --no-cache ca-certificates && mkdir -p /var/lib/colony-agent && chmod 700 /var/lib/colony-agent
COPY --from=build /out/colony-agent /usr/local/bin/colony-agent
ENV COLONY_AGENT_CONTAINER=1 \
    COLONY_AGENT_CONFIG=/var/lib/colony-agent/agent.json
VOLUME /var/lib/colony-agent
ENTRYPOINT ["/usr/local/bin/colony-agent"]
CMD ["run"]
