# Colony v1 — Phased plan

Each phase runs on its own branch (`phase-N-<name>`), is committed in small logical steps, and
is merged to `main` only when it runs and its tests pass. Every sub-step ends in a runnable,
tested state. At the end of each phase I run everything, update `docs/PROGRESS.md`, summarize,
and **stop for review**.

The **5-minute test** (install → wizard → signed in on a dashboard) becomes an automated E2E
check at the end of Phase 1 and must stay green from then on.

---

## Phase 1: Foundation (`phase-1-foundation`)

| Step | Deliverable                                                                                                                                                                                                                                   | Done when                                                                             |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 1.1  | Monorepo skeleton: pnpm workspaces (`core`, `web`, `sdk`), TS configs, ESLint + Prettier, Vitest, Go module stub in `agent/`, `.gitignore`, `.editorconfig`, `deploy/.env.example`, `CLAUDE.md` v1                                            | `pnpm lint typecheck test` passes on the empty skeleton                               |
| 1.2  | Core server: Fastify, env config (Zod), pino, `/healthz` + `/readyz`, Postgres connection with retry, Drizzle migrator under an advisory lock, initial `core` schema + Timescale extension, pre-migration `pg_dump`, master-key load/generate | Integration test boots the core against TimescaleDB and migrations apply idempotently |
| 1.3  | Dockerfile (multi-arch), `deploy/docker-compose.yml` with health checks, `colony` CLI in the image (`setup-code`, `reset-admin`), setup-code generation (log box + `/data/setup-code.txt`)                                                    | `docker compose up` gets healthy and the setup code shows in the logs and the CLI     |
| 1.4  | `deploy/install.sh` (interactive + flags + `--build` + re-run menu), `docs/INSTALL.md`                                                                                                                                                        | Fresh install, re-run, port change and non-interactive mode all tested by a script    |
| 1.5  | Auth: users, Argon2id, sessions, CSRF, login rate limit, setup endpoints, viewer role groundwork, TOTP enrollment + backup codes + admin "require 2FA", `reset-admin`                                                                         | Vitest covers the auth flows, CSRF rejection and rate limiting                        |
| 1.6  | Design system: tokens, Colony Dark + Light, custom-element components (card, tile, stat, meter, badge, status, table, chart, modal, button, icon), reduced-motion, i18n layer, a `/design` showcase page                                      | The showcase renders all components in both themes                                    |
| 1.7  | Web shell + first-run wizard (setup code → admin → recovery kit → time zone/units → starter board → agent step), login, Settings → Security (2FA)                                                                                             | Manual + Playwright walkthrough                                                       |
| 1.8  | Empty dashboard: one default board on react-grid-layout (edit-mode toggle, no widgets yet), PWA manifest + service worker                                                                                                                     | Signed in, the board renders on desktop and phone widths                              |
| 1.9  | CI: PR workflow (lint, typecheck, unit, integration with a Timescale service, Go test, 5-min E2E). Tag workflow: multi-arch GHCR image, goreleaser skeleton for the agent, module-packaging job stub                                          | Workflows green on a PR                                                               |

Phase-1 placeholders, called out in the UI: the "sample layout" starter board is offered but
gets filled when Essentials arrives (Phase 4). The wizard's agent step says the agent arrives
in Phase 5 and can be skipped.

## Phase 2: Core hub + module system (`phase-2-core-hub`)

| Step | Deliverable                                                                                                                                                                                                     | Done when                                                                                                                             |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 2.1  | Manifest JSON Schema, package format, zip reader, sha256 verification + signature hook, package store in `/data/modules` with version pinning, `registry.json` + schema + reader (cache, optional GitHub token) | Unit tests: valid/invalid packages, checksum mismatch, registry parsing                                                               |
| 2.2  | Worker supervisor: fork with `--permission` sandbox + memory cap, JSON-RPC IPC with timeouts, heartbeat/hang detection, restart backoff, failed state, log capture; `COLONY_SAFE_MODE`                          | Tests: a crashing module, a hanging module, a module trying `net`/`fs`/`child_process` is blocked, safe mode starts with zero workers |
| 2.3  | SDK v1 core surface + permission enforcement layer: `log`, `settings`, `kv`, `secrets`, `http` (allowlist + rate limit), `schedule`, `format`                                                                   | Permission-denied tests for each permission                                                                                           |
| 2.4  | Module DB isolation (schema + role per module), module migrations, lifecycle hooks, upgrade job with snapshot + automatic rollback, permission re-approval, uninstall with export                               | Tests: a failed upgrade restores the old version and its data                                                                         |
| 2.5  | Dependencies (`requires` core/modules/collectors) with clear explanations; provides/consumes service routing                                                                                                    | Tests: install blocked with a readable reason; consumer calls provider                                                                |
| 2.6  | Status model + rollups, event bus (declared types), activity log (+ search API), job queue (pg-boss) with progress                                                                                              | Tests for each; `status.changed` and activity entries emitted on transitions                                                          |
| 2.7  | Device inventory (CRUD, parent links, device types, custom fields) + metrics service (hypertable, caggs, retention, query helpers)                                                                              | Integration tests write and query metrics through the 5m/1h aggregates                                                                |
| 2.8  | Action registry + single run path + actions log; `sdk.notify` (log-only channel until Phase 7); `sdk.services`; widget/search/integration **registration** APIs (rendered in Phase 3)                           | Hello actions runnable via API                                                                                                        |
| 2.9  | Admin UI: Modules (install from bundled registry or zip upload, permission approval screen, enable/disable, upgrade/rollback, uninstall, logs, health), Jobs, Activity; auto-generated settings form renderer   | Manual walkthrough + component tests for the form renderer                                                                            |
| 2.10 | SDK CLI (`create`, `dev` with hot reload, `build`, `pack`), mock mode, fake-core harness, `hello` reference module using every SDK feature, contract tests in CI, `docs/MODULES.md` draft, `CLAUDE.md` updated  | `colony module create x && pack` → install via the UI; contract suite green                                                           |

## Phase 3: Dashboard engine (`phase-3-dashboard`)

| Step | Deliverable                                                                                                                                                                | Done when                                                     |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 3.1  | Board / item / section / layout model + API, multiple boards, default board, revisions                                                                                     | API tests                                                     |
| 3.2  | Grid editor: edit mode, drag/resize (mouse + touch), nested collapsible sections, per-breakpoint layouts with auto phone layout, undo/redo, duplicate, copy to board       | Playwright: edit, undo, reload persists                       |
| 3.3  | Widget framework: frontend module loading, widget picker, sizes, auto-generated options panel, live hub subscriptions, loading/error/stale states. Hello widget on a board | Hello widget updates live with no polling                     |
| 3.4  | Integrations framework: types from modules, central Integrations page, encrypted credentials, test connection, health status, link to device                               | Hello integration type tested end to end                      |
| 3.5  | Theme editor (tokens, named themes, light/dark), per-board overrides, backgrounds, per-item appearance, global + board custom CSS, `docs/THEMING.md`                       | Theme changes apply live to shell and module widgets          |
| 3.6  | Icon picker: dashboard-icons index + cache, other sets, upload, URL                                                                                                        | Works offline after the first fetch                           |
| 3.7  | Global search (Ctrl/Cmd+K): core + module providers, quick actions with confirmation, `!bang` shortcuts                                                                    | Playwright: search, run a hello action                        |
| 3.8  | Access: viewer accounts, public kiosk boards (read-only, actions hidden), board options (title, favicon, columns, header, clock)                                           | Kiosk board loads signed out; viewer can't mutate (API tests) |

## Phase 4: Apps + Essentials (`phase-4-apps-essentials`)

- 4.1 **Apps** module: tiles, open modes (new tab / same tab / iframe), status dot via the core
  HTTP check service, ping time, device + integration links, bulk add, Homarr export import
  (best effort, documented limits).
- 4.2 **Essentials** module: clock, weather (Open-Meteo), search bar, bookmarks, notes
  (Markdown, in place), iframe, RSS, calendar (iCal), image, spacer/divider.
- 4.3 Both are bundled as zips and installed through the loader on first boot. The wizard's
  sample starter board becomes real. Release job packages modules as release assets.
- Done when a realistic Homarr board can be rebuilt.

## Phase 5: Agent + gateway (`phase-5-agent`)

- 5.1 Go agent skeleton: config, service install/uninstall (systemd, Windows, rc.d) via
  kardianos/service, goreleaser targets, Docker agent image.
- 5.2 Gateway: self-signed cert, single-port TLS sniffing (Q1), fingerprint pinning,
  enrollment tokens → long-lived credentials, revoke.
- 5.3 Capability negotiation, `heartbeat` collector, agent ↔ device linking, device pages with
  module sections + activity timeline, agent status in the status model.
- 5.4 Install one-liners (bash / PowerShell / Docker) generated in the UI and served by Colony.
  Wizard agent step live. `docs/AGENT.md`, `docs/REVERSE_PROXY.md`.
- 5.5 Self-update with a compatibility range and rollback.

## Phase 6: Docker module (`phase-6-docker`)

- 6.1 Agent `docker` collector (Engine API over the socket) + start/stop/restart (only with
  `--allow-actions`).
- 6.2 Docker module: containers across hosts grouped by host, state/image/uptime/CPU/mem, actions
  with confirmation, running/stopped stat widget, per-host card widget, full page, search
  provider, `container.*` events.
- Done when containers from two agent hosts are visible and actionable.

## Phase 7: Hardening (`phase-7-hardening`)

- 7.1 Notification hub (Discord webhook, SMTP), maintenance windows, dedup/cooldown.
- 7.2 Alert rules engine (metric + event rules, scopes, recovery notices, parent/child
  suppression) + UI.
- 7.3 Self-heartbeat URL, core metrics, admin observability page.
- 7.4 Scheduled backups + retention + one-click restore + backup status.
- 7.5 API keys (scoped), OpenAPI published, incoming webhooks, deprecation policy doc.
- 7.6 YAML export/import (minus secrets).
- 7.7 Passkeys (stretch), release notes after upgrade polish.
- 7.8 Test hardening (module loader, auth), README with screenshots, v1 acceptance checklist run.

---

## Resolved questions (2026-12-17)

1. **Agent port:** same port as the web UI. TLS sniffing on `COLONY_PORT` (ARCHITECTURE §8.1).
2. **Manual Compose path:** fixed internal default DB password when there's no `.env`. The master key is auto-generated into `/data/secrets/master.key`, excluded from backups, and covered by the recovery kit.
3. **Agent actions:** need `--allow-actions` at agent install, on top of the module `actions` permission and UI confirmation.
4. **Module frontend trust:** unsandboxed for official modules in v1. Revisit (signing and/or iframes) before third-party modules.
5. **Toolchain:** all building happens inside containers (`./dev` wrapper). Nothing is installed on the host.
6. **License:** MIT.
