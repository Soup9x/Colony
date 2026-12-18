# Dev toolchain image used by ./dev — Node LTS + pnpm + Postgres client.
# Nothing is installed on the host; every build/test command runs in this image.
FROM node:26-alpine
RUN apk add --no-cache bash git postgresql18-client \
 && npm install -g pnpm@12.29.0 \
 && npm cache clean --force
ENV CI=true
