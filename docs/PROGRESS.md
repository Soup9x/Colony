# Progress log

A new session should read `docs/SPEC.md` (source of truth), this file, `docs/PLAN.md` and
`docs/ARCHITECTURE.md`, in that order.

## Current state — 2026-12-17

**Phase:** 1, Foundation (branch `phase-1-foundation`). Architecture and plan approved
2026-12-17. All six open questions answered (see `PLAN.md` § "Resolved questions").

### Done

- Cloned the empty private repo `Soup9x/Colony`.
- `docs/SPEC.md` (the original prompt), `docs/ARCHITECTURE.md`, `docs/PLAN.md`, this file,
  `CLAUDE.md` skeleton.

### In progress

- Nothing.

### Decisions (and why)

| Date       | Decision                                                                              | Why                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 2026-12-17 | Fastify 5 over Hono                                                                   | First-party plugins for WS, cookies, rate limit, static, OpenAPI on Node.                             |
| 2026-12-17 | Drizzle + drizzle-kit, SQL migrations committed                                       | Typed schema, reviewable SQL, custom SQL for Timescale DDL.                                           |
| 2026-12-17 | TimescaleDB non-OSS image (`2.32.x-pg18`)                                             | The OSS build lacks retention policies, compression and continuous aggregates. Free for self-hosting. |
| 2026-12-17 | pg-boss for the job queue, croner for the scheduler                                   | Postgres-backed, no extra service. Matches the spec's split between scheduler and durable queue.      |
| 2026-12-17 | Module workers sandboxed with Node's permission model (no net/fs-write/child-process) | Enforces "modules only talk through the core", not just by convention.                                |
| 2026-12-17 | Per-module Postgres schema + role, queries run with `SET LOCAL ROLE`                  | The DB itself enforces isolation between modules.                                                     |
| 2026-12-17 | Design system as framework-free custom elements                                       | The same components work in the React shell and in module web components. Tokens pierce shadow DOM.   |
| 2026-12-17 | Official modules bundled in the image and installed through the loader                | Same path the marketplace will use. Works offline and while the repo is private.                      |
| 2026-12-17 | Agent binaries served by Colony itself                                                | Install and self-update work on LANs without internet and while GHCR/releases are private.            |
| 2026-12-17 | All builds run in containers via the `./dev` wrapper                                  | Owner's decision: nothing gets installed on the host.                                                 |
| 2026-12-17 | MIT license                                                                           | Owner's decision.                                                                                     |
| 2026-12-17 | Commits use the GitHub noreply address                                                | Keeps personal email out of history before the repo goes public.                                      |
| 2026-12-17 | Own JSON-Schema form renderer (documented subset)                                     | `@rjsf` is heavy and React-only. The subset keeps module settings predictable.                        |

### Known issues / risks

- Node's permission model + IPC channel combination must be verified early in Phase 2 (fallback: Unix-socket IPC).
- TypeScript 7 (native compiler) is current stable. typescript-eslint compatibility needs checking in step 1.1.
