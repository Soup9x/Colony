#!/bin/sh
# `colony` admin CLI inside the container, e.g. `docker exec colony colony setup-code`.
exec node /app/dist/cli/index.js "$@"
