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
DEV_PORTS="8080" ./dev ...    # publish ports
```

TypeScript is pinned to 6.0.x (typescript-eslint doesn't support TS 7 yet).

## Folder layout

```
core/      backend (Fastify): API, auth, services, module supervisor, agent gateway, `colony` CLI
web/       React shell + design system (web/src/design-system)
sdk/       @colony/sdk: module types, worker runtime, fake-core test harness, `colony module` CLI
modules/   official modules, one folder each
agent/     Go agent + collectors
registry/  registry.json
deploy/    install.sh, docker-compose.yml, .env.example, Dockerfiles
docs/      SPEC, PLAN, PROGRESS, ARCHITECTURE, INSTALL, MODULES, AGENT, THEMING, REVERSE_PROXY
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
- Modules report metrics, events and status. The core owns alerting, notifications and actions
  execution.

## Naming

- Module ids: lowercase kebab (`docker`, `essentials`). Actions: `<moduleId>.<verb>`. Events:
  `<noun>.<pastTense>` (`container.stopped`). Elements: `colony-<moduleId>-<name>`.
- Branches: `phase-N-<name>`. Commits: imperative, scoped (`core: add setup-code CLI`).

## How to add a module

_To be written in Phase 2 (`colony module create <name>` → `docs/MODULES.md`)._
