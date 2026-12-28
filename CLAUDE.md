# CLAUDE.md — Colony

Colony is a self-hosted, modular, single-tenant homelab dashboard: a core hub plus modules
that are installed at runtime.

**Before doing anything, read:** `docs/SPEC.md` (source of truth) → `docs/PROGRESS.md`
(where we are) → `docs/PLAN.md` (phases) → `docs/ARCHITECTURE.md` (how).

## Working rules

- Work one phase at a time on branch `phase-N-<name>`. Commit in small steps. `main` must
  always run. Stop at the end of each phase for review.
- Update `docs/PROGRESS.md` at the end of every session: done, in progress, decisions + why,
  known issues.
- Use current stable library versions, and check the docs rather than guessing APIs. Prefer
  boring dependencies. Don't add one for ~20 lines of code.
- Public-repo standards: no secrets, hostnames or personal data in the repo. `.env.example` only.
- If the spec is unclear, contradictory or a bad idea, stop and ask.
- Every UI string goes through i18n (`t()`). Every visual uses design-system tokens/components.

## Dev commands (everything runs in containers; only Docker is needed on the host)

```
./dev pnpm install            # install workspace deps
./dev pnpm lint|typecheck|test|build
./dev db up                   # dev TimescaleDB (url: ./dev db url); down / reset / psql
./dev go test ./...           # Go agent (runs in agent/)
./dev shell                   # bash in the Node dev image
./dev e2e                     # Playwright (COLONY_URL, COLONY_SETUP_CODE; COLONY_SCREENSHOTS=dir)
./e2e/first-run.sh            # acceptance test: fresh install -> dashboard in < 5 min (must always pass)
./deploy/test-install.sh      # installer paths
./deploy/test-update.sh       # Update now: local registry, update + rollback (CI; needs no other colony container)
./deploy/test-update-source.sh # Update now on a --build install: throwaway git repo, update + refusal + rollback (CI only)
./deploy/install.sh --build   # run a full local stack from this clone
DEV_PORTS="8080" ./dev ...    # publish ports
```

TypeScript is pinned to 6.0.x (typescript-eslint doesn't support TS 7 yet).
DB integration tests need `COLONY_TEST_DATABASE_URL="$(./dev db url)"`. Without it they skip,
unless `COLONY_REQUIRE_DB_TESTS=1` is set (as CI does).

## Conventions so far

- API: `/api/v1/...`. Errors are `{error, message, retryAfter?}`, where `error` is a stable code
  that the web maps to `errors.<code>` in i18n. `/api/` routes are signed-in-only unless they
  opt out with `config: { access: 'public' }`. Writes need same-origin + `x-colony-csrf`.
- Web: pages in `web/src/app/pages`, API calls through `web/src/app/api.ts`, server state with
  TanStack Query. Use `<colony-*>` elements and `.colony-*` utility classes, never raw colors.

## Folder layout

```
core/      backend (Fastify): API, auth, services, module supervisor, agent gateway, `colony` CLI
updater/   colony-updater sidecar: upgrades the colony container and rolls back (no dependencies)
web/       React shell + design system (web/src/design-system)
sdk/       @colony/sdk: module types, worker runtime, fake-core test harness, `colony module` CLI
modules/   official modules, one folder each
agent/     Go agent + collectors
registry/  registry.json
deploy/    install.sh, docker-compose.yml, .env.example, Dockerfiles
docs/      SPEC, PLAN, PROGRESS, ARCHITECTURE, INSTALL, SIGN_IN, MODULES, AGENT, THEMING, REVERSE_PROXY, API, PHONE_WIDGET
e2e/       Playwright tests (incl. the 5-minute first-run test)
```

## Module contract (summary; full details in ARCHITECTURE.md §6 and docs/MODULES.md)

- A package is a zip: `manifest.json`, `backend.js`, `frontend.js`, `icon.svg`, `README.md`,
  `CHANGELOG.md`, optional `migrations/*.sql`.
- The backend runs in its own sandboxed worker process and talks to the core **only** through
  the SDK over IPC. It has no direct network, file writes, child processes or DB connection.
  Outbound HTTP uses `sdk.http.fetch` (allowlisted in `permissions.network`).
- The frontend registers custom elements named `colony-<moduleId>-*`, built from design-system
  components and tokens.
- Module tables live in schema `mod_<id>`. Migrations are numbered SQL files.
- Modules never import each other. Shared data uses `provides`/`consumes` named services.
- Modules report metrics, events, status and what needs attention (`attention` hook). The core owns alerting, notifications and actions
  execution.

## Agent (details: docs/AGENT.md, ARCHITECTURE.md §8)

- Gateway code: `core/src/agents/` (cert, TLS sniffing on the web port, service, builds,
  install scripts); routes in `core/src/server/routes/agents.ts` (`/agent/*` use access
  level `agent`). Protocol types live in both `agent/internal/protocol` and
  `core/src/agents/service.ts`: change them together and bump `AGENT_PROTOCOL` only when
  old agents can't cope.
- Agents only install updates signed by a key compiled into them. The core must never hold
  a signing key: releases are signed in CI, a build from a clone with `agent-signing.key` in
  the install folder (`updater/src/agentKey.ts`, passed to the build as a secret only).
- Collectors are compiled into the agent. Never add a way to run commands or ship code to
  agents. The `disks` collector is the only one that runs programs (`smartctl`, `zpool`):
  fixed programs and arguments, nothing from Colony on a command line; keep it that way. Actions need the agent's `--allow-actions` opt-in plus the user's confirmation.
- Modules reach agents only through the core (`core/src/modules/manager.ts`): `agent.sample`
  per approved `agentCollectors`, `sdk.agents.list()`, and `ctx.agents.act` only with the
  grant `ActionService.run` gives a confirmed run. Keep the fake core (`sdk/src/testing.ts`)
  enforcing the same.
- The e2e run (`e2e/first-run.sh`) starts two real agents on the machine's Docker
  (`e2e/docker-hosts.sh`) for `docker.spec.ts`: CI only, like the rest of first-run.sh.
- Cross-compile check (the Go image of `./dev` builds for the host only):
  `docker run --rm -v "$PWD:/repo" -w /repo/agent -e CGO_ENABLED=0 -e GOOS=windows -e GOARCH=amd64 golang:1.27-alpine go build -o /dev/null ./cmd/colony-agent`
  (also `freebsd/amd64`, `linux/arm64`); `deploy/build-agents.sh` builds them all.
- Throwaway instances: stop them and drop their DB before the DB tests (module roles are
  server-wide).

## Sign-in (details: docs/SIGN_IN.md, ARCHITECTURE.md §5)

- Every method ends in `completeSignIn` / `signInFailed` (`core/src/auth/signIn.ts`): sessions,
  timeouts and the sign-in log depend on it. Outside methods live in `core/src/auth/external/`.
- `POST /auth/login` (Colony passwords) must never depend on an outside method. Outside people
  map to accounts only through `user_identities`, never by a matching name. TLS checks and the
  RADIUS Message-Authenticator have no off switch.

## Automations (details: ARCHITECTURE.md §5.11a)

- Actions in automations go through `ActionService.run` with the rule's `approved`; never dispatch
  one another way, and never offer an action a module didn't make available (`automatable()`).

## API keys (details: ARCHITECTURE.md §5.12, docs/API.md)

- API keys work on every `user`/`admin` route within their scope unless the route matches
  `API_KEY_DENIED` in `core/src/auth/apiKeys.ts`. A new route that hands out credentials,
  changes accounts or settings, or installs code must be added there.
- A route that shows or changes a board must check the user's access to it (`BoardService.listFor`,
  `levelOf`; the `editor` guard in `routes/boards.ts`). See ARCHITECTURE.md §5.2.
- `/api/v1` only grows; breaking changes need `/api/v2` (deprecation policy in docs/API.md).

## Sign-in and sessions (details: ARCHITECTURE.md §5.2)

- Every way to sign in calls `completeSignIn` / `signInFailed` (`core/src/auth/signIn.ts`):
  never create sessions or `auth.login` entries elsewhere. Only `touchSession` keeps a session
  alive. Use `req.ip` for a visitor's address, never a forwarded header.

## Naming

- Module ids: lowercase kebab (`docker`, `essentials`). Actions: `<moduleId>.<verb>`. Events:
  `<noun>.<pastTense>` (`container.stopped`). Elements: `colony-<moduleId>-<name>`.
- Branches: `phase-N-<name>`. Commits: imperative, scoped (`core: add setup-code CLI`).

## Updates and backups (details: ARCHITECTURE.md §5.11, §5.13; docs/INSTALL.md)

- The core never gets the Docker socket. Only `updater/` does, and it runs one fixed
  procedure per kind of install (release: pull + switch; source: fetch `main` into the clone,
  fast-forward, build, switch); never give it a way to run other commands or take arbitrary
  image names, branches or refs. Source updates only fast-forward along `main` to a full
  commit id; git runs as the clone's owner (`updater/src/git.ts`).
- Its API (`updater/src/server.ts`) and the core's client (`core/src/updates/installer.ts`)
  change together. The restore request file (`/data/restore/pending.json`) is written by both
  `core/src/backup/backups.ts` and `updater/src/updater.ts`: keep the format in step.
- Restores happen only at startup, before migrations.

## How to add a module

Full guide: `docs/MODULES.md`. Reference: `modules/hello` (uses every SDK feature).

```
./dev sh -c 'pnpm --filter @colony/sdk build'                  # the CLI runs from sdk/dist
./dev sh -c 'cd modules && node ../sdk/bin/colony.js module create <id>'
./dev pnpm install --no-frozen-lockfile                         # link the new workspace package
./dev sh -c 'cd modules/<id> && pnpm test && pnpm run pack'     # → <id>-<version>.zip
```

- Unit tests use the fake core (`@colony/sdk/testing`). It enforces the manifest like the
  core does; keep the two in step when the core's rules change.
- Live reload: run core with `COLONY_MODULE_DEV_DIR=<dir>` (+ `COLONY_MODULE_MOCK=1`), then
  `pnpm run dev --to <dir>` in the module.
- Changing the SDK's public types or the manifest schema fails `sdk/src/contract.test.ts`.
  Within `colonyApi: 1` only add; then regenerate the report (command in that file).
- `core/src/contract/` installs the packed `hello` into a real core: if it breaks, fix the
  core, not the test.
