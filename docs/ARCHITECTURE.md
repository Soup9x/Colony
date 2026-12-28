# Colony — Architecture

Status: **approved 2026-12-17**. `docs/SPEC.md` is the source of truth. This document
explains _how_ Colony meets it. Items marked **(Qn)** were open questions; the answers are in
`docs/PLAN.md` § "Resolved questions".

---

## 1. Big picture

```
 Browser (React shell + module web components)
    │  HTTPS/HTTP  REST /api/v1  +  WebSocket /api/v1/live
    ▼
┌──────────────────────────── colony container ────────────────────────────┐
│  Core (Node LTS, Fastify)                                                │
│   ├ HTTP API · auth · sessions · CSRF · OpenAPI                          │
│   ├ Live hub (WS fan-out of widget data, status, events)                 │
│   ├ Dashboard engine (boards, items, layouts, themes)                    │
│   ├ Core services: devices · metrics · kv · secrets · events · scheduler │
│   │   job queue · status · actions · activity · notify · alerts · backup │
│   ├ Module supervisor ──IPC──► module worker (1 process per module)      │
│   └ Agent gateway (WSS, pinned self-signed cert or real TLS via proxy)   │
│  /data volume: modules/, backups/, uploads/, icons/, certs/, setup-code  │
└──────────────────────┬───────────────────────────────────────────────────┘
                       │ internal Docker network only
               ┌───────▼────────┐            Go agents (Linux/Win/FreeBSD/Docker)
               │ PostgreSQL 18  │            connect outbound via WSS ─► agent gateway
               │ + TimescaleDB  │
               └────────────────┘
```

Rules that follow from the spec:

- **The core is the hub.** Modules never touch the DB, other modules, agents or the network
  directly. Every call crosses an IPC boundary where the core checks the manifest permissions.
- **Stateless core.** All state lives in Postgres or `/data`. In-memory state such as rate-limit
  counters, WebSocket subscriptions or worker handles can be rebuilt at startup. v1 (and the v2
  Helm chart) run **one replica**, because the scheduler, supervisor and agent gateway are
  singletons. Multi-replica isn't a goal.
- **Single tenant.** No tenant ids anywhere.

## 2. Repository layout

```
colony/
  package.json, pnpm-workspace.yaml, tsconfig.base.json, eslint.config.js
  core/            @colony/core — Fastify server, services, supervisor, gateway, CLI (`colony`)
    src/
      server/        http bootstrap, access and proxy checks, routes/
      hub/           core services: boards, devices, metrics, events, status, actions, jobs,
                     integrations, checks, notifications, alerts, attention, YAML
      auth/          passwords, sessions, 2FA, passkeys, API keys, external/ (Access, LDAP, RADIUS)
      modules/       package store, marketplace, supervisor, ipc, permissions, lifecycle
      agents/        agent endpoint, enrollment, certificate, builds, install scripts
      updates/       build info, update checks, "Update now"
      backup/  secrets/  settings/  setup/  scheduler/  activity/  icons/
      live/          WebSocket hub
      db/            drizzle schema, migrator
      cli/           `colony setup-code | reset-admin | backup`
  updater/         colony-updater sidecar: upgrades and rolls back (§5.13)
  web/             @colony/web — React shell
    src/design-system/   tokens.css, themes, custom-element components (shared with modules)
    src/app/             routes, board engine, wizard, admin pages, i18n
  sdk/             @colony/sdk — module types, worker runtime, test harness, CLI (`colony module ...`)
    templates/module/    scaffold used by `colony module create`
  modules/         official modules: hello/, apps/, essentials/, attention/, riskwatch/, docker/, hosts/, speedtest/, pulse/, media/, ups/, disks/, stratum/, local-ai/, spotify/, unifi/, planner/, ford/, cloudflare/, home-assistant/, vms/, github/, steam/, severe-weather/, brief/, bambu/, claude-code/, commute/, xbox/, playtime/, news/, markets/, amp/, pitwall/, palworld/, tailscale/
  agent/           Go module: cmd/colony-agent, internal/{agent,collectors,config,dc,protocol,transport,update}
  registry/        registry.json (+ JSON Schema for it)
  deploy/          install.sh, docker-compose.yml, .env.example, Dockerfile(s)
  docs/            SPEC, PLAN, PROGRESS, ARCHITECTURE, INSTALL, SIGN_IN, MODULES, AGENT, API, THEMING,
                   REVERSE_PROXY, V1_CHECKLIST, releases/ (notes per release), images/
  e2e/             Playwright: first-run "nothing → dashboard < 5 min" test and later flows
  .github/workflows/
```

Tooling: **pnpm workspaces** (via corepack), TypeScript project references, ESLint flat config +
Prettier, **Vitest** for TS tests, `go test` for the agent, **Playwright** (dev-only) for E2E.

## 3. Chosen stack and versions

All versions below were checked against npm, Docker Hub and the Go/GitHub release feeds on
2026-12-17. Each phase re-checks them before adding a dependency. Pin exact versions in the
lockfile.

| Concern                | Choice                                                                                                                | Why                                                                                                                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime                | Node **26 LTS**                                                                                                       | Current LTS. Its permission model (`--permission`, `--allow-net`, `--allow-fs-read`) lets us sandbox module workers (§6.3).                                                |
| HTTP/WS                | **Fastify 5** + `@fastify/websocket`, `@fastify/cookie`, `@fastify/rate-limit`, `@fastify/static`, `@fastify/swagger` | Mature, first-party plugins for everything we need. Schema-first routes give OpenAPI for free. Hono would need more custom glue on Node.                                   |
| Validation             | **Zod 4** (API, config), **Ajv 8** (module JSON Schemas)                                                              | Zod for our own types, Ajv because manifests and settings are JSON Schema.                                                                                                 |
| DB                     | **PostgreSQL 18 + TimescaleDB 2.32** (`timescale/timescaledb:2.32.x-pg18`, _non-OSS_ image)                           | The `-oss` image lacks retention policies, compression and continuous aggregates. The Timescale License is free for self-hosting.                                          |
| DB access / migrations | **Drizzle ORM 0.45 + drizzle-kit**, driver `pg` (node-postgres 8)                                                     | Typed schema, SQL migration files we commit and review. Timescale DDL goes in custom SQL migrations.                                                                       |
| Password hashing       | `@node-rs/argon2` (Argon2id)                                                                                          | Prebuilt binaries (glibc + musl, amd64 + arm64), so no node-gyp in the image.                                                                                              |
| TOTP                   | `otplib`                                                                                                              | Boring, maintained. Passkeys (stretch): `@simplewebauthn/server` + `/browser`.                                                                                             |
| Scheduler              | `croner`                                                                                                              | Small, handles time zones and cron syntax. Used for in-memory interval and cron jobs.                                                                                      |
| Job queue              | **pg-boss**                                                                                                           | Postgres-backed, so there's no extra service. Gives retries, backoff, survives restarts, and we store progress in its job data.                                            |
| Logging                | `pino` (Fastify default)                                                                                              | Per-module log capture goes into a ring buffer + DB table.                                                                                                                 |
| Email                  | `nodemailer`                                                                                                          | Standard SMTP client. Writing SMTP ourselves isn't "20 lines".                                                                                                             |
| YAML                   | `yaml`                                                                                                                | Config-as-code export/import.                                                                                                                                              |
| Frontend               | **React 19, Vite 8, TypeScript, React Router**, TanStack Query                                                        | Spec stack. TanStack Query handles REST caching. Live data comes from our own WS store (`useSyncExternalStore`, no state library).                                         |
| Grid                   | **react-grid-layout 3**                                                                                               | Responsive breakpoints, drag + resize with snap, touch support.                                                                                                            |
| Charts                 | `uPlot` (wrapped in `<colony-chart>`)                                                                                 | ~50 KB, fast with time series, easy to theme with tokens.                                                                                                                  |
| i18n                   | `i18next` + `react-i18next`                                                                                           | Every UI string goes through `t()`. English only in v1.                                                                                                                    |
| Agent                  | **Go 1.27**, `github.com/coder/websocket`, `github.com/kardianos/service`                                             | Static binary. One library covers systemd, Windows service and FreeBSD rc.d. Docker uses the Engine API over the socket with stdlib `net/http`, not the large moby client. |
| Release                | goreleaser v2, docker buildx (amd64 + arm64), GHCR                                                                    | Spec.                                                                                                                                                                      |

Deliberately **not** added: a state library (Redux/Zustand), a CSS framework (Tailwind/MUI),
a JSON-Schema form library (`@rjsf` is heavy and React-only, §6.6), `cmdk`, `vite-plugin-pwa`.
Each of these is a small amount of our own code.

## 4. Deployment

### 4.1 Images and Compose

- `ghcr.io/soup9x/colony:<version>`: multi-stage build. The runtime is Node 26 Alpine (3.25)
  plus `postgresql18-client` for `pg_dump`/`pg_restore`, tini, and the built web assets. The
  official module `.zip` packages are copied into `/app/registry` (§6.1).
- `ghcr.io/soup9x/colony-agent:<version>`: the Docker build of the agent (Alpine).
- `ghcr.io/soup9x/colony-updater:<version>`: the updater sidecar (`deploy/Dockerfile`, target
  `updater`): Node, the Docker CLI with Compose and Buildx, git, and `updater/` (no
  dependencies). §5.13.
- `deploy/docker-compose.yml`: services `colony` and `db`, named volumes `colony-data` and
  `colony-db`, `restart: unless-stopped`, health checks on both, `colony` `depends_on: db:
condition: service_healthy`. Only `colony` publishes a port (`${COLONY_PORT:-8080}`). The
  DB is only reachable on the internal network.
- Service `updater` (profile `updater`, on when `.env` has `COMPOSE_PROFILES=updater`): the
  Docker socket, the install folder bind-mounted at its host path (`.` →
  `${COLONY_INSTALL_DIR}`), `colony-data` at `/colony-data`, and for `--build` installs the
  clone at its host path (`COLONY_SOURCE_DIR`). No published port.
- Both images' tag comes from `COLONY_VERSION` in `.env`. The installer asks for `1` (the
  latest 1.x) and pins it to the exact version it pulled (the image's
  `org.opencontainers.image.version` label), so an upgrade is a deliberate change of that
  value. `COLONY_IMAGE` / `COLONY_UPDATER_IMAGE` point at another registry (mirrors, tests).

### 4.2 Secrets with zero file editing **(Q2)**

- The installer writes `COLONY_DB_PASSWORD` and `COLONY_MASTER_KEY` (32 random bytes, base64)
  into `.env` with mode `0600`.
- **Manual Compose path** (no `.env`): the DB password falls back to a fixed internal default.
  That's acceptable because the DB is never published, and we document it. If
  `COLONY_MASTER_KEY` is unset, the core generates one into `/data/secrets/master.key` (`0600`)
  on first start. The env var always wins. Backups of `/data` **exclude** `secrets/`, which is
  why the recovery kit exists.

### 4.3 Startup sequence

1. Load config from env (validated with Zod). Resolve the master key.
2. Connect to Postgres with retries. If `/data/restore/pending.json` names a backup, restore
   it now (§5.11), before anything else uses the database; a failed restore stops the start.
   Take a Postgres advisory lock.
3. If there are pending migrations and the DB isn't empty: `pg_dump -Fc` to
   `/data/backups/pre-migrate-<ts>-<from>-to-<to>.dump`. If the dump fails, abort.
4. Run core migrations (Drizzle migrator). Release the lock.
5. If no admin exists: make sure a setup code exists (§5.2), print it boxed to stdout, and
   write `/data/setup-code.txt`.
6. Start services, then the module supervisor (skipped in safe mode), then HTTP.
7. `/readyz` turns green once migrations are done and the DB answers. `/healthz` is
   process liveness. The Compose health check uses `/readyz`.
8. If the version changed since the last start, record `core.upgraded` in the activity log.
   The UI then shows release notes (the CHANGELOG section embedded at build time).

### 4.4 Installer (`deploy/install.sh`)

Plain bash, `set -euo pipefail`, every step commented. Prompts read from `/dev/tty`.
Flags: `--dir`, `--port`, `--yes`, `--build` (build images from the local clone instead of
pulling), `--version`. Steps follow the spec exactly:
check for Docker + Compose v2 → ask for the folder → ask for the port (checked with `ss -ltn`,
falling back to `/dev/tcp`) → write `docker-compose.yml` and `.env` (`umask 077`) → `pull` (or
`build`) and `up -d` → poll `docker compose ps` health until healthy (with a timeout and a clear
message) → `docker compose exec colony colony setup-code` → print a box with the URL (LAN IP
from `ip route get 1.1.1.1`, falling back to `hostname -I`) and the code.
If `docker-compose.yml` is already in the folder, it changes nothing and offers a menu:
_show setup code_ (only if setup isn't finished, via `colony setup-code --status`), _change
port_ (rewrites only `COLONY_PORT`, then `up -d`), _exit_.

## 5. Core

### 5.1 Data model (Postgres)

- Schema `core`: users, sessions, api_keys, settings (global), setup_state, boards,
  board_items, sections, layouts, themes, devices, device_types, device_fields,
  integrations, secrets, modules, module_versions, module_migrations, module_kv,
  status_current, activity_log, actions_log, notification_channels,
  maintenance_windows, alert_rules, alert_state, agents, agent_tokens, backups.
- Schema `metrics`: hypertable `samples(time, device_id, module_id, key, value float8,
tags jsonb)`. Continuous aggregates `samples_5m` and `samples_1h` (avg/min/max/last).
  Default retention: raw 14 d, 5 m for 90 d, 1 h for 2 y, configurable in settings.
  Compression on chunks older than 2 d.
- Schema `pgboss`: owned by pg-boss.
- Schemas `mod_<id>`: one per module, owned by role `colony_mod_<id>` (§6.4).
- Every row that's shown with "last updated" carries `updated_at`. Status rows carry
  `changed_at` and `checked_at`.

### 5.2 Auth

- Argon2id, with parameters set in the OWASP-recommended range and stored with the hash.
- Sessions: random 256-bit id. The DB stores the SHA-256 of the id. The cookie `colony_sid`
  is `HttpOnly; SameSite=Lax; Path=/`, plus `Secure` when the request is HTTPS
  (a trusted proxy's `X-Forwarded-Proto` is honored).
- **Session timeouts** (`core/src/auth/sessions.ts`): settings `sessionIdleMinutes` and
  `sessionMaxHours` (0 = none), 30 days each by default. They're applied when a session is
  loaded, so a shorter limit counts for sessions that already exist. Requests don't keep a
  session alive, because pages refresh themselves: only `POST /auth/active` does, which the web
  sends at most once a minute when someone uses the keyboard, mouse or touch
  (`web/src/app/session.tsx`, which also warns a minute before the end). Kiosk pages (`/k/…`)
  have no session. One opened in a signed-in browser goes on as a guest when the session ends.
- **Sign-in log**: every way to sign in goes through `core/src/auth/signIn.ts`, which starts the
  session and writes `auth.login` to the activity log with the address, method and
  `User-Agent`. `GET /auth/sign-ins` (admins) reads those entries plus `auth.2fa`,
  `auth.logout` and `auth.session_end`. `GET /auth/sessions` lists signed-in browsers (your own,
  `?all=1` everyone's for admins); `DELETE /auth/sessions/:id` ends one.
- **Trusted proxies** (`core/src/server/trustProxy.ts`): `X-Forwarded-*` counts only from
  `COLONY_TRUST_PROXY` and the setting `trustedProxies` (no restart needed). `req.ip` is the last
  address in the chain that isn't a trusted proxy, so what a visitor puts in the header is not
  believed.
- CSRF: every non-GET route requires an `X-Colony-CSRF` header matching a per-session token,
  **and** an `Origin`/`Referer` that matches the host. API-key requests are exempt (no cookies).
- Login rate limit: per IP and per username, exponential back-off, kept in memory (OK for a
  single replica). Successful and failed attempts go to the activity log.
- **Setup code:** 12 characters from an unambiguous base32 alphabet, shown as `XXXX-XXXX-XXXX`.
  Stored hashed in `setup_state`. The plaintext is only in `/data/setup-code.txt` (`0600`).
  Attempts are rate-limited. Completing setup deletes the file and the hash, and the setup
  endpoints return 410 from then on. `colony setup-code` prints the code (or "setup already
  complete").
- **2FA:** TOTP enrollment under Settings → Security, with 10 one-time backup codes. The admin
  setting `require2fa` forces enrollment at the next sign-in.
- **Outside sign-in** (`core/src/auth/external/`, tables `core.sign_in_methods` and
  `core.user_identities`; guide: SIGN_IN.md): Cloudflare Access, LDAP and RADIUS, off until an
  admin sets them up. `POST /auth/access` checks the signed Access token, `POST /auth/directory`
  a user name and password. Both map the person to an account through `user_identities` only,
  then go through `completeSignIn` like a password. Sessions remember the method
  (`auth_method`), so turning one off or unlinking a person ends them; `mfa_trusted` lets a
  method's own second factor satisfy `require2fa`. Secrets are sealed, and must be typed again
  when the server they go to changes.
- **Passkeys** (`core/src/auth/passkeys.ts`, `@simplewebauthn/server`, table `core.passkeys`):
  a second factor _next to_ TOTP, for users who have TOTP on. At the 2FA step a passkey
  replaces typing a code (`/auth/2fa/passkey/options` → `/verify`, same per-user limiter as
  codes). TOTP stays the requirement so that `require2fa`, backup codes and recovery are
  unchanged, and because browsers only offer WebAuthn on HTTPS with a host name (or
  localhost), not on the default plain-HTTP LAN address. Relying party = the request's host
  name (refused for IP addresses and plain HTTP other than localhost), origin =
  `protocol://host` (honours `COLONY_TRUST_PROXY`). Challenges are kept in memory per
  session for 5 minutes and answer once. Up to 10 per user; attestation `none`; the signature
  counter is stored. Turning TOTP off, an admin reset and `colony reset-admin` remove the
  user's passkeys. Tests use a software authenticator (`core/src/test/webauthn.ts`), so the
  real verification runs; e2e uses Chromium's virtual authenticator.
- `colony reset-admin [username]` (the name is needed when there are several admins): sets a
  random temporary password (printed once), clears the admin's
  2FA, revokes all their sessions, and forces a password change at next sign-in. Logged.
- Roles: `admin`s and `viewer`s, managed in Admin → Users (`/api/v1/users`). A
  new or reset account gets a one-time password (shown once) and must pick their own at the
  first sign-in; resetting also turns their 2FA off and signs them out everywhere.
  `PATCH /users/:id {role}` promotes and demotes; it counts from the next request, and demoting
  deletes the API keys that person made. **There is always an admin**: nobody changes, resets or
  removes their own account there, each such change first locks all admin rows (so two admins
  removing each other take turns), and the last admin with a password can't lose the role.
  First-run setup locks `setup_state`, so only one admin can come out of it.
- Board access (`core.board_access`, `boards.restricted`; the rule is `boardLevel` in
  `core/src/hub/boards.ts`): admins see and edit every board. Everyone else sees boards that
  aren't restricted, plus restricted ones they have a grant for, and edits only with an `edit`
  grant. Set with `GET/PUT /boards/:id/access` (admin, no API keys). A board someone may not see is
  missing everywhere: list, search, by id or address (404), widget data and the live socket,
  which checks again whenever a board, its access or someone's role changes. `/boards/default`
  is the first board they may see when the default isn't. `public` wins over `restricted`.
  Editors change content, name, icon, options, theme and background, and restore versions;
  `public`, address, default, custom CSS, access, and making, copying or deleting boards stay
  with admins, as do actions, uploads and fetching site icons. For the widget editor they
  also get `GET /integration-choices` (names only) and `/lookups`. An editor can bind any
  integration to a widget and enter addresses modules then may fetch (`permissions.network`
  `"widgets"`), so it's a grant for trusted people. Restricting hides the board, not the
  devices and module pages behind it, which every signed-in user can read.
- Apart from board editing, viewers can't write: every write route outside their own account
  (`/auth/*`) is admin-only or checks for an `edit` grant, which a test checks across the whole route table (`buildApp`
  records each route's access level). Access is checked in `preValidation`, so a caller
  without access never gets validation errors about their input. Fastify reads the body
  before that hook, so `buildApp` adds an `onRequest` check first: a write from a signed-out
  caller (or from a viewer to an admin route) is refused before its body is read, and nobody
  without access can make Colony buffer a module zip or an upload.
- Kiosk boards: a per-board `public` flag. `GET /api/v1/kiosk/:slug` serves a public board
  signed out, with the widget types it uses and the display settings (time zone, units);
  anything else is 404 so private slugs can't be probed. Module `frontend.js` is served
  signed out only for modules with a widget on a public board. The web page `/k/:slug` has no
  app chrome and gives widgets no `runAction` (`context.readOnly`). Actions and settings are
  never reachable without a session.

### 5.3 Secrets and recovery kit

- AES-256-GCM. The data key is derived from the master key with HKDF-SHA256 (info
  `colony-secrets-v1`). Each secret has a random 96-bit nonce and a `key_version` column so the
  key can be rotated later.
- The API is write-only: the frontend can set or replace a secret and sees only
  `{ set: true, updatedAt }`.
- **Recovery kit** (wizard step 2): a text file with the master key and a recovery code.
  The recovery code is a second key that wraps the master key (stored wrapped in the DB), so
  a restore onto a fresh install can unlock the secrets with either the master key or the
  recovery code.

### 5.4 Status model

`Status = { state: 'up'|'degraded'|'down'|'unknown', reason?: string, changedAt, checkedAt }`.
The subject key is `<kind>:<id>` (`device:12`, `module:docker`, `integration:7`,
`widget:abc`, `agent:3`, `backup`, `core`). `status.set()` writes `status_current`. A state
_transition_ appends to the activity log and emits `status.changed`. Rollups are computed in
the core: a device's status is the worst of its own state and anything linked to it; a board's
is the worst of its items; global is the count of non-`up` subjects ("media-01: 1 problem").
`unknown` never counts as a problem, `stale` is a freshness flag rather than a state, and
the UI renders all of these through one `<colony-status>` component.

### 5.4a What needs attention (`core/src/hub/attention.ts`)

One list of what is wrong now, for the bundled `attention` module's widget: statuses that are
degraded or down, firing alerts (not `info`), and what modules add with their `attention` hook,
each once, worst first, with a link. A module's own words replace its status for the same subject,
an alert is left out when what it watches is listed already, and maintenance windows apply. A
module that fails or takes over 8 s is named in `unchecked`, so nobody reads silence as "all good".
Nothing is stored; an answer is shared for 20 s, or until a status or alert changes. Modules read
it with `sdk.attention.list()` (permission `attention`). Hidden lines belong to the widget's module
(its kv), which only ever sees the list.

### 5.5 Event bus

In-process and typed. Envelope: `{ id, type, source: 'core'|'module:<id>'|'agent:<id>',
subject?, time, payload }`. Event types are **declared**: core types live in the core, module
types in `manifest.events[]` with a JSON Schema for the payload. Publishing an undeclared type
is rejected. Subscribers are core services (alerts, activity, live hub) and module workers
(over IPC, filtered by type). There's no persistence in v1 beyond what the activity log
records. Automations (§5.11a) are one more subscriber.

### 5.6 Actions

Registry entry: `{ id: '<module>.<name>', name, icon, target: 'device'|'container'|
'integration'|'none', permission: 'actions', confirm: boolean, paramsSchema }`.
There's one execution path, `ActionService.run(actor, actionId, target, params)`: permission
check → confirmation token check (if `confirm`) → `actions_log` row (pending) → dispatch to the
module worker handler → result → activity log. Widgets, device pages, Ctrl+K, `POST
/api/v1/actions/:id/run` and automations (§5.11a) all call this. Viewers and kiosk sessions
can't run actions, with one exception: a module's `access: 'user'` action is about the caller's
own things (`modules/planner`), so everyone signed in may run it. It has no target, gets no agent
grant, and its log row has no parameters, message or result.

### 5.7 Scheduler vs job queue

- **Scheduler** (croner): lightweight recurring callbacks registered by core services and
  modules (`sdk.schedule.every('30s', fn)` / `.cron('0 3 * * *', fn)`). They're in memory and
  re-registered when a worker starts. Every run has a timeout, and overlapping runs are skipped.
  For modules the core owns the timer: the worker keeps the callback and sends `schedule.add`;
  on each tick the core calls `scheduleRun` on the worker (5 min timeout). At most 50
  schedules per module; they're dropped when the worker stops.
- **Job queue** (pg-boss): durable work with retries, exponential backoff and progress
  (`job.progress(0.4, 'Dumping database')`), shown in Admin → Jobs. Used for backups,
  module install/upgrade, agent updates, imports and restores. Modules can enqueue their own
  job types.

### 5.8 Live hub (WebSocket)

`/api/v1/live`, authenticated by the session cookie. Without one the socket is a guest (a
kiosk): it may subscribe only to topics of boards that are public, checked on subscription
(the answer is remembered per socket for 5 s) and again whenever the board changes (it gets
`forbidden` on `board:<id>` and loses the topics when the board goes private). At most 50
guests are served at once, 10 per address (`req.ip`, so set `COLONY_TRUST_PROXY` behind a
reverse proxy, or trust it in the settings). Any socket that sends more than 600 messages in
10 s is closed (1008).
The upgrade must come from our own origin (browsers send cookies on cross-site sockets and
there's no CSRF header), and the session is checked again every minute: signing out or
expiring closes the socket with `4401`. One socket per browser tab; no per-widget polling.

- Client messages: `{type: 'sub'|'unsub', topics: [...]}` (≤ 500 topics per socket,
  ≤ 64 KB per message) and `{type: 'screen', ...}` (§5.8b); anything else closes the socket.
- Server messages: `{ topic, data?, status: ok|loading|error|unavailable, updatedAt?,
staleAfterSec?, error? }`.
- **`widget:<boardId>:<itemId>`**: the hub resolves the item → widget type → module and the
  item's **stored** options (with schema defaults), then calls the module's data provider on
  the widget's `data.intervalSec` (5 s – 1 h, default 60) **only while someone is
  subscribed**, and sends the same payload to every subscriber. It refreshes right away (150 ms
  debounce, at most once a second) when that module publishes an event or one of its actions
  runs, and re-resolves when the board is saved. On a provider error the last good data is
  kept and marked `error`. Gone item / disabled module → `unavailable`. The browser shows data
  older than `staleAfterSec` (default 3 × interval) as stale.
- **`board:<id>`**: `{revision}` after each save (`{deleted: true}` when deleted), so other
  tabs reload the board unless they have unsaved changes.
- **`modules`** goes to every socket without subscribing: `{id, event}` for every
  `module.*` lifecycle event (installed, upgraded, enabled…).
- Later phases add `status:*`, `jobs`, `activity`.

### 5.8a Live video (`core/src/video/`)

A widget with `video` in its manifest can show a camera (module API revision 14). The element calls
`context.playVideo(videoElement, onState)`; the browser opens a WebSocket of its own,
`/api/v1/widget-items/<board>/<item>/video`, so many cameras don't use up a browser's connections.

- **Who**: checked like the live hub (own origin, no API keys, whoever may see the board, signed out
  only on public boards), and again every 20 s together with the widget itself. The module's
  `videos.<provider>` is then asked for the address on each start, without `ctx.actor` for a visitor
  who is signed out, and may refuse.
- **From where**: `rtsps://` only, to hosts in the module's approved `network` list; for
  `"integration"` any port of an integration's host. The address guard and certificate checks are
  those of `sdk.http.fetch` (`addressGuard`, `trustedWith`), with no off switch. The address, whose
  path is a secret at UniFi, never leaves the core. Since API revision 15 a module can also give the
  certificate's name (`serverName`) and a user name and password (Digest or Basic, inside TLS).
- **How**: `rtsp.ts` plays the video track over the one TLS connection, `depacketize.ts` makes
  pictures of the packets (H.264, H.265), `fmp4.ts` wraps each in a fragment of MP4, and
  `streams.ts` shares a camera among its viewers. Nothing is decoded or stored, there is no sound,
  and no ffmpeg. A viewer who falls 3 MB behind misses pictures until the next key picture.
- **In the page** (`web/src/app/board/video.ts`): Media Source, close to live, reconnecting, and
  disconnected while off screen or in a hidden tab. This is why the CSP has `media-src blob:`.
- **Through Cloudflare** (`cf-ray`, `cf-connecting-ip`) the answer is `unavailable`: its terms don't
  allow video there outside Enterprise plans. The module shows still pictures.
- Limits: `VIDEO_LIMITS` (24 cameras, 100 viewers, 16 signed out per address).

### 5.8b Screens and the remote (`core/src/live/screens.ts`)

A browser tab in full screen is a **screen**: over its live socket it says what it shows
(`{type: 'screen', screen: {id, name, browser, system, width, height, boardId, playlist}}`, `null`
when it leaves). `/remote`, made for a phone, lists the screens and changes what they show.

- `GET /screens` lists them; `POST /screens/:id/command` sends `show` (a board), `play` (a
  playlist), `pause`, `resume`, `next`, `previous` or `rename`. The core passes the command to that
  socket as topic `screen`, and the tab carries it out (`web/src/app/screen.tsx`). A `204` means it
  was passed on; the screen's next report says whether it happened, and the remote waits for that.
- Topic `screens` goes to every signed-in socket, without content, when the list should be asked
  for again.
- People see and control the screens they're signed in on; admins, everyone's. A board is shown
  only when both the person asking and the one signed in on the screen may see it. Guests (kiosk
  boards at `/k/:slug`) can't be screens.
- Nothing is stored. The tab keeps its id (`sessionStorage`), and the browser a name per monitor size
  (`localStorage`). When two tabs have one id (a duplicated tab), the older gets `new-id`.

### 5.9 Activity log

`activity_log(id, time, actor_type, actor_id, action, subject, result, details jsonb)`.
Written by a single helper, so every route that changes something produces exactly one entry.
Full-text search via a `tsvector` column. Device timelines filter by subject. A retention job
runs daily (`pruneActivity`): entries older than 365 days go, and the oldest beyond a million
rows. The same job trims finished jobs, the actions log, notifications and module logs
(7 days, and at most 50 000 lines per module). A deleted device's metric samples are deleted
with it.

### 5.10 Devices

`devices(id, name, address, icon, tags[], parent_id, agent_id, type_id, fields jsonb)`.
Modules register device types and typed custom fields (validated with JSON Schema), and
contribute **device page sections** (`manifest.deviceSections`: web components that get
`deviceId`, `context` and `data` from the module's `deviceSections` provider, called per device
over IPC) and **Devices list columns** (`manifest.deviceColumns`: the core draws each cell,
text with an optional bar, from the module's `deviceColumns` provider, called once per
provider for all devices; cells are checked and trimmed before they reach the browser).
Modules attach data by device id. They never keep their own host lists. A device's
status is the rollup of everything that names it as parent, e.g. its agent (`agent:<id>`).

The parts of a device's page are windows (`web/src/app/devices/DeviceWindows.tsx`): the core's
own (`core.agent`, `core.reads`, `core.details`, `core.timeline`) and one per section
(`<moduleId>.<section>`). A section whose data says `empty: true` is left out. Admins move,
resize, hide and bring back windows; `devices.layout` (jsonb, `PUT /devices/:id/layout`, null =
the default) keeps that per device, for everyone. A window is as tall as its content unless
it was given a height. The layout isn't in the YAML export, which carries no per-page
appearance of devices; backups have it.

### 5.10a Integrations

An integration is a configured connection to a service, of a type a module defines in
`manifest.integrationTypes` (`{id, name, icon?, configSchema}`; full key
`<moduleId>.<typeId>`). Rows live in `core.integrations(id, type, module_id, name, config
jsonb, device_id → devices on delete set null)`; at most 200 per module.

- **Secrets.** Top-level `configSchema` fields marked `writeOnly: true` or `format: password`
  are sealed in `core.secrets` (owner `integration:<id>`, AAD binds owner and name), never kept
  in `config` and never returned: the API reports `secrets: { field: true }`. On save the
  same rules as module settings apply (string sets, `null` or `''` clears, absent keeps; the
  plain fields are replaced as a whole); Ajv validates the merged result. A stored secret is
  only used for the hosts it was saved for: a save or draft test whose settings name a new
  `hostname:port` must send the secrets again (`integration_secret_required`), so repointing
  an integration can't hand its key to another server. Fields marked `x-colony-link` (a public
  address only the browser opens) don't count as hosts, here or under **Network**.
- **Health.** "Test connection" calls the module's `integrations.<type>.test(config, secrets,
ctx)` (30 s). Saved integrations are rechecked every 5 minutes (4 at a time); the result is
  the status subject `integration:<id>` (parent `device:<id>` when linked). Going down also
  publishes `integration.down` {id, name, type, moduleId, reason}, once per outage, for event
  alert rules. Testing unsaved
  settings (`POST /integrations/test`, optionally with the `id` whose stored secrets fill in
  omitted ones) stores nothing.
- **Network.** `"integration"` in a module's `permissions.network` expands to `hostname:port`
  of every http(s) URL among the top-level config values of that module's integrations, plus,
  for the duration of a test, those of the settings under test (`integrationHosts()` in the
  SDK, shared with the fake core). Loopback rules stay as in §6.3.
- **Binding.** A widget type lists the types it accepts in `integrationTypes` (own type ids,
  or `<module>.<type>`). `board_items.integration_id` (on delete set null) binds an item;
  saving a board checks the type. The data provider receives `ctx.integration = {id, type,
name, config, secrets}`; `secrets` is filled only when the widget's module defines the type,
  so another module's widget never sees them. Changing or deleting an integration refreshes
  the widgets bound to it.
- **API.** Admin only (board editors get names from `/integration-choices`): `GET/POST /integrations`, `GET/PATCH/DELETE /integrations/:id`,
  `POST /integrations/:id/test`, `POST /integrations/test`. Errors `integration_not_found`
  (404), `integration_invalid` (400), `integration_unavailable` (409, module not enabled).
  Create, update, delete and test are audited; `integration.created|updated|deleted` events.

### 5.11 Notifications, alerts, backups (Phase 8; the backup engine in Phase 6)

- **Hub** (`core/src/hub/notify.ts`, senders in `channels.ts`): every notification (modules'
  `sdk.notify`, the alert engine) goes through `NotifyService.send(source, n, {channelIds?,
recovery?})`: a per-source rate limit (modules 20/min, the core's own sources 300/min),
  dedup by `dedupKey` (default subject + title) within 15 min, maintenance windows, then
  every enabled channel whose minimum severity the notification meets. Delivery runs in an
  in-process queue with retries after 10 s, 1 min and 5 min for network trouble, 429 and 5xx;
  each channel shows its last delivery and last error, and a final failure is logged as
  `notification.failed`. Results: `sent`, `deduplicated`, `rate_limited`, `suppressed`.
- **Channels** (`core.notification_channels`): `discord`, `teams`, `slack`, `ntfy` and `email`.
  - Discord, Teams and Slack take a webhook URL, checked against the service's own hosts and
    path so the core never posts to an arbitrary address. Text can't ping anyone (Discord:
    empty `allowed_mentions`; Slack: escaped). Teams means a Workflows webhook (Adaptive Card
    to `*.api.powerplatform.com`, or an organization's own Logic App); Microsoft retired the
    old connector URLs in 2026 and they are refused with that explanation. Teams answers 202
    before its workflow runs, so "sent" there means accepted.
  - ntfy takes a server (ntfy.sh or one's own; `http://` only without a token), a topic and an
    optional access token, and publishes JSON to the server's root. Severity sets the priority.
  - Email is SMTP via nodemailer (`tls`, `starttls` = required, or `none` for a local relay
    without a login). Certificates are always verified, for every channel.
  - Webhook URLs, the ntfy token and the SMTP password are sealed in `core.secrets` (owner
    `channel:<id>`) and never returned.
  - `alerts` (default on): it gets alerts and modules' notifications. `user_id`: it also gets
    that person's reminders.
- **Personal notifications**: `sdk.notify` with a `userId` goes only to that person's channels.
  It ignores minimum severity, `alerts` and maintenance windows, and the activity log records
  that one was sent, not its text. The result says how many channels it goes to.
- **Links**: `sdk.notify`'s `link` is a path; the core puts the `linkAddress` setting in front
  (else `COLONY_LAN_URL`, else the link is left out) and never lets it leave that origin.
- **Maintenance windows** (`core.maintenance_windows`): a time range and devices (none =
  everything). A notification whose subject belongs to a covered device, or a device behind
  one, is held back and logged as `notification.suppressed`. Which device a subject belongs
  to is the `SubjectGraph` (`subjects.ts`): `device:<id>` itself, the device its status rolls
  up into, or for `agent:`/`container:` subjects the agent's device; then up the parent chain.
- **Alert engine** (`core/src/hub/alerts.ts`, `core.alert_rules` + `core.alert_states`):
  - Kinds: `metric` (1-minute average of a key per device above/below a value),
    `status` (a device's rolled-up status down, or degraded-or-down; with a module scope,
    the subjects that module reports) and `event` (a type or `prefix.*`, plus top-level
    payload equality filters). Scope: all devices, a device, a tag, or a module.
  - Metric and status rules run every 30 s. Per (rule, subject): ok → `pending` →
    `firing` after `forMin` → resolved (row deleted). "No data" leaves the state alone.
    Changing a rule's condition or scope, or turning it off, clears its states silently.
  - Parent/child suppression: before firing, if a parent device of the subject is down, the
    alert fires without a notification (`notified: false`, logged `alert.suppressed`), and no
    recovery notice follows it.
  - Firing and resolving publish `alert.fired` / `alert.resolved` and write the activity log;
    event rules ignore those two (no loops) and can't watch the noisy types
    (`agent.sample`, `agent.updated`, `action.ran`, `board.updated`).
- API (admin): `/notification-channels` (+ `/:id/test`), `/maintenance-windows`,
  `/alert-rules` (+ `/options`: recent metric keys and declared event types), `/alerts`
  (pending and firing). Web: Admin → Alerts and Admin → Notifications.
- Backups (`core/src/backup/`, Phase 6): `/data/backups/<id>/` holds `db.dump` (`pg_dump -Fc
--no-owner`), `data.tar.gz` (`modules/`, `uploads/`, `certs/`, `setup-code.txt`; never
  `secrets/` or `cache/`) and `manifest.json` (kind, label, core version, sizes, SHA-256). It's
  written under a temporary name and renamed when complete. Kinds `pre-update` (kept: 3),
  `manual`, `scheduled`. CLI: `colony backup list|create|restore <id>`.
- Restore only at startup (§4.3), requested by `/data/restore/pending.json` (the updater or
  the CLI writes it): checksums verified; the dump restored into `<db>_restore` the
  TimescaleDB way (`create extension`, `timescaledb_pre_restore()`, `pg_restore
--exit-on-error`, `timescaledb_post_restore()`), then swapped in by renaming (other
  connections ended) and the old database dropped; the data entries are replaced. Recorded as
  `backup.restore` once the core is up. A failed restore leaves the current database alone
  and the request in place.
- Scheduled and on-demand backups (`core/src/backup/service.ts`): job queue `core.backup`
  (one at a time, in Admin → Jobs); cron `0 <backupHour> * * *` (weekly: Sundays) in
  Colony's time zone; retention `backupKeep` for scheduled, 10 manual, 3 pre-update; an
  optional copy folder, only under `/backups`, `/mnt` or `/media` (written as `.tmp-<id>`,
  then renamed; same retention). The last result is in `core.meta` (`backup.last`) and the
  `backup` status subject: down after a failure (including a failed copy), degraded when
  a scheduled backup is overdue, unknown when the schedule is off. When it goes down the hub
  also publishes `backup.failed` {reason}, so an event alert rule can cover failed backups
  (once per run of failures: a second failure in a row changes no state).
- Restore from the UI (`POST /backups/:id/restore`): the admin's password (failures share
  the login limiter), a `manual` safety backup labelled "Before restoring <id>", the restore
  request, then SIGTERM after the answer; Docker's restart policy starts the core, which
  restores at startup as above.

### 5.11a Automations (`core/src/hub/automations.ts`)

Admin → Automations: when something happens, do one to ten things. A rule is a trigger, steps, a
cooldown and, when a step runs an action, the admin's standing yes. Tables `core.automations` and
`core.automation_runs` (kept 30 days); routes `/automations` are for admins, and API keys are refused.

- **Triggers.** `problem`: a line of the Needs attention list (§5.4a) shows up or is gone, looked at
  every 30 seconds. `status`: a device or integration goes down or comes back. `alert`: an alert rule
  fires or clears. `event`: a declared event, optionally with values (never the noisy ones,
  `NOISY_EVENTS`). `time`: a time of day on some weekdays, in Colony's time zone.
- What is wrong at the first look doesn't count. A problem counts as fixed only when somebody really
  looked and didn't see it: a module that didn't answer, one still starting, a list that was cut
  short or an active maintenance window all leave it as it was.
- **Steps** run in order, and one that fails doesn't stop the next, so a notification can say how the
  action before it went (`{result}`). `notify` goes through NotifyService. `screen` sends a command
  to the screens (§5.8b) with the name given, or all of them; it never shows a board that the person
  signed in on the screen may not open.
- **`action`** goes through `ActionService.run` like everything else, as the actor
  `automation:<id>`. Confirmation is given ahead of time: a rule with an action can't be saved without
  `approved`, and only an action that takes part is offered: one with `automations: true`, or by
  default one that isn't `hidden` and has no required parameters. Never one with `access: 'user'`.
  An automation can do nothing that an admin couldn't click, so agents still run no commands.
- **Runaway rules**: the cooldown is per rule and thing (5 minutes by default), and a rule that ran
  30 times within an hour is held back, which its list of runs says.
- Like alert rules, automations are in backups and not in the YAML export.
- Web: `web/src/app/automations/` and `pages/admin/AutomationsPage.tsx`. When an action is about one
  thing of a module (a game server) and the trigger is that module's problems, picking it also puts
  its name in _Mentions_, so another server's trouble doesn't restart this one.

### 5.12 API, keys, webhooks, observability

- `/api/v1/*`, the only API the web UI uses too. OpenAPI 3.1 generated from the routes' zod
  schemas by `@fastify/swagger` (+ `jsonSchemaTransform`), served at `/api/v1/openapi.json`
  (public; it holds no data). Usage and examples: `docs/API.md`.
- API keys (`core/src/auth/apiKeys.ts`, table `core.api_keys`): `colony_<12 hex id>_<32
base64url secret>`; only the SHA-256 of the secret is stored (it's 192 random bits, so a fast
  hash is enough) and the token is shown once. A key acts as the admin who made it (deleted with
  them), optionally expires, and records when and from where it was last used.
  `Authorization: Bearer colony_…` is checked in the auth plugin's `onRequest`: a bad key is a
  401 even if a session cookie comes along (and counts against a per-IP limiter). Key requests
  skip the Origin/CSRF checks (no cookies are involved) and are limited instead by scope: GET
  needs `read`, other methods `write`, `POST /actions/:key/run` needs `actions`. The scope
  `glance` opens only `GET /glance` (`read` does too), for a key that lives on a phone. Some routes
  refuse keys whatever their scopes (`API_KEY_DENIED`): auth, setup, users, keys, webhooks,
  automations, settings, module install/upload/upgrade, update install and token, restores, agent
  enrollment tokens and settings, config import/export. Session-level routes and WebSockets
  refuse them too. Every non-GET key request is in the activity log (`api.request`).
- `GET /glance` (`core/src/hub/glance.ts`): one person's summary for a phone widget, in three
  parts: the worst line of Needs attention (less the hidden ones, asked of the `attention` module),
  the next calendar item (service `planner-day@1`) and the drive (service `commute@1`: `current`
  → null or `{to, minutes, usualMinutes, at}`). The core calls those services itself
  (`ModuleManager.callService`) with the person as actor. A part that fails, takes over 10 s or
  has no provider is null. The widget is `web/public/phone/colony-widget.js`, run by Scriptable
  (docs/PHONE_WIDGET.md); its tests run it with stand-ins for Scriptable's objects.
- Incoming webhooks (table `core.webhooks`): `POST /api/v1/hooks/<12 hex id>` with the token in
  `X-Colony-Token` or `Authorization: Bearer` (never the URL, which ends up in logs) → event
  `webhook.received` {hookId, name, contentType, body}. Bodies up to 64 KB, JSON parsed,
  anything else kept as text; 60 calls a minute per hook; can be turned off or get a new token.
  Alert rules of kind `event` turn them into notifications.
- **Deprecation policy** (`docs/API.md`): within `/v1` we only add things. Breaking changes
  go to `/v2`. Deprecated endpoints return `Deprecation` and `Sunset` headers and stay for at
  least one minor release, plus 90 days.
- Self-heartbeat (`core/src/hub/selfmon.ts`): an optional http(s) URL (sealed in
  `core.secrets`, owner `core`), GET every `heartbeatIntervalSec` (30–3600, default 60) only
  after `select 1` on the database works, so a stuck Colony goes quiet.
- Core metrics, written every minute as module `core` with no device (`/metrics?module=core`):
  `core.memory_rss_bytes`, `core.event_loop_p99_ms`, `core.db_size_bytes`,
  `core.ws_clients`, `core.events_per_min`, `core.jobs_waiting`, `core.module_crashes`
  (since the last reading), `core.notify_queue`. Admin → System (`GET /system`) shows them
  with module, alert, backup, channel and heartbeat health.

### 5.12a Configuration as YAML (`core/src/hub/configio.ts`)

- `GET /export` (admin, signed in; not with API keys) downloads appearance and saved themes,
  devices, integrations (non-secret fields), module settings (non-secret fields) and boards.
  Objects refer to each other by `ref` (`device-<id>`, `integration-<id>`, `theme-<id>`), so
  ids don't leak into the target.
- `POST /import?apply=0|1` (YAML body, 4 MB) previews or applies, returning one step per thing:
  create, update, skip (module not installed) or error (with the reason). It merges: devices,
  integrations and themes by name, boards by slug; it never deletes and keeps stored secrets.
  New integrations come without secrets and say so. YAML is parsed with no aliases
  (`maxAliasCount: 0`) and string keys only, then checked with zod.
- Not exported: users, API keys, webhooks, notification channels, alert rules, agents (they
  carry credentials or belong to this install). Widget options that point at a device by id
  keep that id.

### 5.13 Build info and update checks (`core/src/updates/`)

- The image carries what it was built from as `COLONY_BUILD_*` env (commit, branch, commit
  date, build time, `owner/name` repo, dirty flag; for clone builds also the clone and install
  folders), set as build args by `install.sh --build` and the release workflow, in the last
  layer so the build cache survives. `config.build` parses and validates them; anything
  malformed is dropped. `installType` is `local` (`COLONY_LOCAL_BUILD=1`), `release` (a semver
  version) or `dev`.
- `GET /api/v1/version` (signed in, no folders). `UpdateService` (admin API under
  `/api/v1/updates`): clone builds compare their commit with their branch
  (`GET /repos/{repo}/compare/{sha}...{branch}`), releases with `releases/latest`. PR numbers
  come from merge/squash commit titles, so a fine-grained token with **Contents: read** is
  enough. GitHub's 404s are told apart (private repo, token without access, unknown commit,
  unknown branch) with one extra request; rate limits carry their reset time.
- Scheduling: a 15-minute scheduler tick checks once the last attempt is older than
  `updateCheckHours` (setting, default 6, 0 = off) and any rate-limit reset has passed; first
  check a minute after start. Single-flight. The state (`attemptAt`, `error`, last good
  `result`) is cached in `core.settings` under `_updateCheck`, keyed to `version@sha` so an
  upgrade drops it. Every check → activity `update.check`.
- Token: `core.secrets` owner `core:updates`, name `githubToken` (sealed; AAD
  `core:updates:githubToken`), else `COLONY_GITHUB_TOKEN`. Never returned.
- **Update now** (`installer.ts`): published images, and builds from a clone of `main`
  (`local`, clean, not ahead of `main`). `POST /api/v1/updates/install {version}`: for a
  release it must name the newer release the last check found; for a build from a clone it
  is a commit id, and the core checks GitHub again and takes whatever `main` is then
  (`{kind: 'source', target: sha, from: build sha, token}`, the token only for the updater's
  fetch, never stored there). The core records the job in
  `core.settings` (`_updateJob`), makes a `pre-update` backup, and hands
  `{target, from, backup}` to the updater (`POST /v1/update`, bearer `COLONY_UPDATER_TOKEN`).
  It follows the updater's job until it's replaced. Each start runs `resume()` in the
  background (after a rollback the updater waits for this core to be ready): it matches the
  updater's job by versions and time, since a restored database holds the job only as it was
  while backing up, and records `_lastUpdate` and `update.install`.
- **The updater** (`updater/`): `GET /v1/status`, `POST /v1/update`, `GET /healthz`. One
  procedure: check the request (strict versions, newer, the backup exists, `colony` runs
  `from`, not a `local` build, one at a time); `compose pull colony updater` with the target
  (nothing changed if that fails); set `COLONY_VERSION` in `.env` (one line, same owner and
  mode); `compose up -d --no-deps colony`; wait until `colony` is healthy _and_ runs the
  target (Docker health and the image's `COLONY_BUILD_VERSION`), failing on 3 restarts or 15
  minutes. On failure: write the restore request, put the previous `COLONY_VERSION` back,
  `up -d --force-recreate`, wait for the previous version. After success it moves itself to
  the new image with a one-off container (`refresh`), since it can't recreate its own
  container. Compose runs with a bare environment so only `.env` decides. The job is kept in
  `/colony-data/updater/job.json`; one interrupted half-way is marked failed at its next start.
- **Builds from a clone** (`kind: 'source'`; `updater/src/git.ts`): checked first (full
  commit ids, the backup exists, `COLONY_VERSION=local`, `colony` runs `from`, the clone is on
  `main`, clean (tracked files) and at `from`). Then `fetching`: `git fetch origin main` (the
  token as an `http.extraHeader` for github.com only, via `GIT_CONFIG_*`, never in argv or a
  file); the target must be on `origin/main` and follow `from` (nothing changed otherwise).
  `building`: `merge --ff-only <target>`; tag the running image id `:local-previous`;
  `docker build` as `install.sh --build` does with the same build args (failure: `reset
--keep <from>`, nothing changed); then the updater and agent images (not fatal).
  `switching`/`starting`: `up -d --force-recreate colony`, wait for health and
  `COLONY_BUILD_SHA` = target. Rollback: restore request, re-tag the previous image id as
  `:local`, `reset --keep <from>`, recreate, wait for `from`. git runs as the clone's owner
  (uid/gid of the folder), with `safe.directory` for that folder only, no system config, no
  credential helpers and no prompts. Image names come from `.env` (`COLONY_IMAGE`,
  `COLONY_UPDATER_IMAGE`) or the defaults, never from the request.

## 6. Module system

### 6.1 Package and store

```
hello-1.2.0.zip
  manifest.json  backend.js  frontend.js  icon.svg  README.md  CHANGELOG.md
  migrations/001_init.sql ...        (optional)
```

`manifest.json` (validated against `sdk/schema/manifest.schema.json`):

```jsonc
{
  "id": "hello",
  "name": "Hello",
  "version": "1.2.0",
  "description": "...",
  "icon": "icon.svg",
  "author": "...",
  "repo": "https://github.com/...",
  "colonyApi": 1,
  "permissions": {
    "network": ["api.open-meteo.com", "integration"], // hosts, or "integration" = bound integration hosts
    "secrets": true,
    "agentCollectors": ["docker"],
    "actions": true,
  },
  "requires": {
    "core": ">=1.0.0",
    "modules": { "foo": "^1" },
    "collectors": { "docker": ">=1.0.0" },
  },
  "provides": ["host-metrics@1"],
  "consumes": ["host-metrics@1"],
  "settingsSchema": {/* JSON Schema subset, §6.6 */},
  "widgets": [
    {
      "id": "counter",
      "name": "Counter",
      "sizes": ["1x1", "2x1", "2x2"],
      "element": "colony-hello-counter",
      "optionsSchema": {},
      "integrationTypes": [],
      "data": { "provider": "counter", "intervalSec": 10, "staleAfterSec": 60 },
    },
  ],
  "pages": [{ "id": "main", "title": "Hello", "element": "colony-hello-page", "nav": true }],
  "integrationTypes": [],
  "deviceTypes": [],
  "events": [],
  "actions": [],
}
```

- Store layout: `/data/modules/<id>/<version>/…`, with `/data/modules/<id>/current` pointing to
  the active version (tracked in DB; the previous version is kept for one-step rollback).
- Verification: the sha256 must match `registry.json` (or the hash the user confirms for a
  file upload). The bundled registry is trusted because it's in the image; the marketplace's
  only with a valid signature (below).
- Official modules ship inside the image as zips **and** in `registry.json`. On first boot
  the core installs them **through the same loader** (checksum-verified against the bundled
  registry). This works offline. The image build packs them
  (`deploy/bundle-modules.mjs`, so the hashes always match the zips) and marks Apps,
  Essentials and Needs attention `autoInstall`. Each is installed (permissions approved, enabled) only the first
  time it appears (`settings.bundledInstalled`), so one an admin uninstalls stays gone; newer
  bundled versions show up as upgrades in Admin → Modules. The wizard's "sample layout"
  fills an empty Home board with Essentials and Apps widgets (`core/src/hub/starter.ts`).
- Registry: `registry.json` has `{ schemaVersion, modules: [{ id, name, description, icon,
repo, latest, colonyApi: "^1", versions: [{ version, url, sha256, colonyApi }] }] }`.
  Colony reads the bundled copy plus the marketplace's (`COLONY_REGISTRY_URL`, by default the
  repository's `marketplace` branch; `off` fetches nothing). A version in both comes from the
  image.
- Marketplace (`core/src/modules/signedCatalog.ts`): `marketplace.json` is one file with the
  catalog (base64) and Ed25519 signatures over `colony-marketplace v1\n` + the catalog's bytes.
  It's used only when a key from `registry/keys/*.pem` (shipped in the image) signed it; there
  is no way to skip that, also not for a mirror. The catalog holds each package's sha256, so
  the signature covers the packages. Its `sequence` only goes up: an older signed copy is
  refused. The copy in `/data/cache` is verified again on every read. No key in the image: no
  request at all.
  Fetched when an admin page is opened (at most every 6 h, 5 min after a failure) or on "Check
  for new modules"; a page waits at most 3 s for it, the check goes on. `GET /modules/catalog`
  has its state (`marketplace`) and, per module, what this Colony can run: `latest` is the
  newest version that fits, `blocked` why a newer one doesn't. `approve` on an install from it
  covers the listed permissions only. First start installs the bundled modules without asking.
- Publishing (`.github/workflows/marketplace.yml`, `deploy/publish-marketplace.mjs`): on a push
  to `main` that touches modules, one job packs them (it runs dependencies, so no secret), a
  second signs and pushes to the `marketplace` branch (only Node's built-ins run next to the
  key). A published version never changes; the last 10 of each module are kept. Official
  modules only: other publishers need a review process and frontend isolation first (§6.9).

### 6.2 Worker process and IPC

- One `child_process.fork()` per enabled module, running `sdk/runtime/worker.js`, which loads
  the module's `backend.js`.
- IPC: JSON-RPC 2.0 over Node's IPC channel. Both directions: worker → core for SDK calls,
  core → worker for handlers (widget data, actions, lifecycle hooks, event delivery, search).
  Every call has a timeout (default 10 s for SDK calls, configurable per job).
- Supervisor: a heartbeat ping every 5 s. If 3 are missed, the worker is treated as hung →
  SIGKILL. Restarts use exponential backoff (1 s → 5 min). 5 crashes in 10 min → `failed`
  (status `down`, needs a manual restart). All stdout/stderr is captured into the per-module
  log (ring buffer + `module_logs` table with retention).

### 6.3 Sandboxing and resource limits

Workers start with:

```
node --permission --allow-fs-read=<package dir> --allow-fs-read=<sdk runtime dir> \
     --max-old-space-size=<memMB> --disallow-code-generation-from-strings \
     --disable-proto=throw --no-addons worker.js
```

There's **no** `--allow-net`, `--allow-child-process`, `--allow-worker`, `--allow-fs-write` or
`--allow-addons`. So a module _physically cannot_ open sockets, spawn processes or write files.
All outbound HTTP goes through `sdk.http.fetch()` and `sdk.http.stream()`, which the core runs after checking the
`network` allowlist and a per-module token-bucket rate limit, with timeout and response-size
caps. Devices that don't speak HTTP are reached with `sdk.tls.connect()` (API revision 15,
`core/src/modules/tls.ts`): the core holds the socket and passes the bytes over IPC, with the same
allowlist, address guard, rate limit and certificate checks, and limits of its own (`TLS_LIMITS`).
There is no way to open an unencrypted one. Verified in Phase 2: the IPC channel works under `--permission` without
`--allow-child-process`.

The other way round, a machine can report to a module: `sdk.inbox` (permission `inbox`, API
revision 16, `core/src/modules/inbox.ts`) makes addresses `/api/v1/inbox/<id>`, each with a token of
its own that is stored only as a hash and checked before the body is read. The address decides
which module's `receive` runs, and that is all a token can do. Limits are in `INBOX_LIMITS`.
Creating and removing one is in the activity log; what arrives is not logged anywhere.

**Checks** (`sdk.checks`, permission `checks`, Phase 4) are the other way a module learns
about an address: the core checks it on an interval (30 s to 1 h; up to 500 per module) and
stores state, HTTP status, response time and TCP connect time in `core.checks`. The kind is
the address's scheme (`parseCheckUrl` in the SDK, shared with the fake core; the probes are in
`core/src/hub/probe.ts`): `http(s)://` is up for any answer below 500, and TLS isn't verified
(self-signed homelab apps; nothing is read); `tcp://host:port` when the port accepts a
connection; `dns://server/name?type=A` when the record exists; `ping://host` on an ICMP reply.
A check may name up to four DNS servers (`dnsServer`, IP addresses; `core.checks.dns_server`): the
core then looks names up there, going on to the next when one doesn't answer or fails, and connects to what it answered, IPv4 first. Names without a dot always go
to the machine's own lookup. Ping runs the image's `ping` with fixed arguments and an IP address the core resolved. The core
is not root and has no raw sockets; it works because Docker opens `net.ipv4.ping_group_range`
in containers. Where that isn't so the result is `unknown` with a reason, never `down`. The module
gets only those results, never the response, so the permission can't be used to read from
hosts outside its `network` list. A state change publishes `check.updated`, which refreshes
the module's widgets; checks not asked about for a day are dropped. All probes, the due ones
a 5 s tick picks up and the first run of a new check alike, go through one queue that runs
16 at a time and starts the next as soon as one ends. `checks.run` puts one in that queue at once
and waits for it.

The permission model doesn't cover everything, so before importing any module code the worker
runtime also **locks down `process`**: `kill`, `_kill`, `_debugProcess`, `dlopen`, the
`set*id`/`setgroups` family, `send` and `disconnect` are replaced with functions that throw
(every process in the container is the same user, so `process.kill` could otherwise signal the
core). The worker's environment is only `NODE_ENV` and `TZ`: nothing from the core's env (DB
URL, master key) reaches it. Each module connects to nothing itself; its SQL runs through the
core on the module's own login role (§6.4).
If a module keeps going over its limits, it's throttled and then disabled, with the reason
recorded in the status model.

### 6.4 Data access

- `sdk.kv.get/set/delete/list`: rows in `core.module_kv` scoped by module id.
- Module tables live in the module's own schema `mod_<id>`, owned by a per-module **login**
  role `colony_mod_<id>` (no other rights; password random, stored encrypted, reset on every
  start). `sdk.db.query(sql, params)` runs on a connection that logs in as that role, in a
  transaction where the core sets `statement_timeout`, using the extended protocol (exactly one
  statement). So Postgres itself stops a module from reading core tables or other modules'
  schemas. _(Changed in Phase 2: the original plan ran module SQL on the core's connection
  with `SET LOCAL ROLE`, but module SQL could simply `RESET ROLE` back to the core's
  superuser.)_ Migrations run as the same role; their bookkeeping table
  `mod_<id>._colony_migrations` commits atomically with them.
- Uninstall: an optional export (`pg_dump -n mod_<id>` + kv as JSON) into
  `/data/exports`, then `DROP SCHEMA … CASCADE`, `DROP ROLE`, and delete the kv rows.

### 6.5 Lifecycle

`install → (approve permissions) → enable ⇄ disable → upgrade → uninstall`.
Hooks in `backend.js`: `onInstall`, `onEnable`, `onDisable`, `onUpgrade(from, to)`,
`onUninstall`, `migrateSettings(from, to, settings)`.
**Upgrade** runs as a pg-boss job: check `requires` → diff permissions (if anything new, it
stays `pending-approval` until the admin approves) → `pg_dump -n mod_<id>` snapshot → apply new
migrations in one transaction → `migrateSettings` → start the new worker → run `onUpgrade` →
health check. If any step fails: stop the worker, restore the schema snapshot, put back the old
settings and `current` pointer, start the old version. The result goes to the activity log.

### 6.6 Settings and options forms

The settings UI is auto-generated from JSON Schema. We support a documented **subset**:
`string` (formats `uri`, `email`, `password`/`secret`, `color`, `icon`, `textarea`,
`markdown`), `number`/`integer` (min/max/step), `boolean`, `enum` (with `enumNames`),
`array` of primitives or objects, nested `object`, `default`, `description`, plus `x-colony-`
hints (`x-colony-device`, `x-colony-integration`, `x-colony-timezone`, and
`x-colony-lookup` + `x-colony-lookup-fills`: a search box answered by the module's
`lookups.<name>` over IPC, `GET /api/v1/lookups/<module>.<name>?q=`, for whoever may edit a board, results
sanitized to ≤ 20 flat objects). _Implemented so far
(Phase 2): strings (enum → select, long → textarea), numbers, booleans, string and enum
arrays, nested objects, and a JSON editor for anything else; the formats and `x-colony-`
hints come with the screens that need them._

**Secret settings**: top-level fields marked `writeOnly: true` or `format: password` are
sealed in `core.secrets` (owner `module:<id>`, name `_setting.<key>`, the AAD binds both) and
never stored in the settings column or returned by the API, which reports only
`secretSettings: { key: true }`. On save, a string sets the secret, `null` clears it, and
leaving it out keeps it (the other settings are replaced as a whole). The worker receives the
merged settings, secrets included. Ajv validates on the server. The renderer is our own
(~400 lines) and built from the design system. Widget `optionsSchema` uses the same renderer.

### 6.7 Provides/consumes

`provides: ["host-metrics@1"]` registers a named service version. The provider implements
handlers (`sdk.services.provide('host-metrics', { query(...) })`). Consumers call
`sdk.services.call('host-metrics@^1', 'query', args)`, and the core routes it to whichever
installed module provides a compatible version. Missing providers are reported at install time
and as `degraded` status at runtime.

### 6.8 SDK surface (`@colony/sdk`, `colonyApi: 1`)

```ts
export default defineModule({
  async onEnable(sdk) { ... },
  widgets:  { counter: async (opts, ctx) => ({ value: 42 }) },   // data providers
  pages:    { all: async (ctx) => ({ hosts: [] }) },               // page data (pages[].data)
  actions:  { restart: async (target, params, ctx) => ({ ok: true }) }, // ctx.agents.act inside
  search:   async (query, ctx) => [{ title, subtitle, icon, href | actionId (+ params, target) }],
  integrations: { myType: { test: async (cfg, secrets, ctx) => Status } },
});
// sdk.*: log, settings, kv, db, secrets, http, tls, devices, metrics, events, schedule,
//        checks, attention, jobs, status, notify, actions, services, agents (list; readings are agent.sample
//        events; actions through ctx.agents.act in action handlers, §8.3), format, mock
```

`sdk.format` is the single place for time zone, 12/24h, units and dates, driven by the global
settings. **Mock mode** (`COLONY_MODULE_MOCK=1` or `colony module dev --mock`) makes data
providers use the fixtures in the definition's `mock.widgets`, so widgets can be designed
without live services.

### 6.9 Frontend modules

- `frontend.js` is an ES module, loaded with `import()` from
  `/modules/<id>/<version>/frontend.js?h=<sha256 prefix>` (signed-in users, enabled modules
  only; the hash makes dev rebuilds of the same version a new URL, so it's cached for good).
  It exports `register(colony)` (`colony = { apiVersion: 1 }`), which calls
  `customElements.define()` for the elements its manifest names. Names must start with
  `colony-<id>-`. The shell imports a module's code the first time one of its widgets shows.
- **Module updates:** custom elements can't be redefined, so when a module whose code already
  ran in the page is upgraded or reinstalled (the `modules` live topic), the page reloads;
  while the board editor is open it offers a reload instead, so no edit is lost.
- The shell sets properties on the element: `data`, `status`, `updatedAt`, `stale`, `error`,
  `options` (stored options with schema defaults), `size` (`"WxH"` at the current
  breakpoint), `context` (`{ format, t, runAction, navigate, widgetId, boardId }`).
  `runAction(key, target, params)` asks for confirmation when the action needs it and throws
  `Error(message)` on failure. Page elements get `data` from their page provider
  (`GET /api/v1/pages/<key>/data`, every `intervalSec`) and `context.refresh()`. The shell
  draws loading, error, stale and unavailable states
  around the element, so a module only renders data. Elements render inside
  shadow DOM. CSS custom properties (tokens) inherit through shadow roots, so modules
  re-theme automatically.
- The design-system components (`<colony-card>`, `<colony-tile>`, `<colony-stat>`,
  `<colony-meter>`, `<colony-badge>`, `<colony-status>`, `<colony-table>`, `<colony-chart>`,
  `<colony-modal>`, `<colony-button>`, `<colony-icon>`) are **framework-free custom elements**
  defined by the shell. The React shell uses them too (React 19 supports custom elements
  natively), so the shell and modules look identical. A module can use any framework, or none
  (the template uses plain TS + a ~30-line `html` helper).
- **Trust boundary (Q4):** frontend code runs in the page with the user's session. Manifest
  permissions limit the _backend_ only. For v1 this is mitigated by checksums, a strict CSP
  on every page (`script-src 'self'`: no inline scripts or eval; `connect-src 'self'`, so
  data only goes back to Colony; `media-src 'self' blob:` for live video; `object-src 'none'`, `frame-ancestors 'self'`; inline styles
  allowed for shadow-root `<style>`; images from anywhere for app icons; see `CSP` in
  `core/src/server/app.ts`), and official modules only. Before a third-party
  marketplace (v2) we decide on signing as a gate and/or sandboxed iframes.

### 6.10 Developer experience

- `colony module create <name>` copies `sdk/templates/module`, which already contains a
  working widget, a settings schema, a mock fixture and a test.
- `colony module build | pack` bundle with esbuild into `dist/` and run the same package
  checks the core runs on install (`readPackage` lives in the SDK and the core re-exports it).
  `pack` writes a reproducible `<id>-<version>.zip` (sorted entries, fixed timestamps) and a
  `.sha256`.
- `colony module dev [dir] --to <folder>` rebuilds on every change into `<folder>/<id>/`.
  A core started with `COLONY_MODULE_DEV_DIR=<folder>` installs each module there as a `dev`
  install (permissions approved: the setting is opt-in and the folder is the operator's),
  and reinstalls it when its files change: same version, new sha256, worker restarted.
  Registry and upload installs are never replaced. (We chose a watched folder over "register
  over the API" so the CLI needs no credentials and it works through a volume mount.) The
  reinstall reaches open pages through the `modules` live topic (§6.9), which reloads them.
- **Fake core** (`@colony/sdk/testing`): `createFakeCore(definition, { manifest, settings,
devices, http, db, services, mock, now })` gives an in-memory `sdk` that enforces the
  manifest like the core (shared `hostAllowed`, declared events and jobs, consumes, status
  subjects, no own events delivered back) and records `statuses`, `published`, `metrics`,
  `notifications`, `jobs`, `httpCalls`, `logs`, `kv`, `secrets`, `schedules`.
- **Contract tests**: `sdk/contract/colony-api-1.d.ts` is the published `colonyApi: 1`
  surface (generated declarations of the module-facing entry points + the manifest schema);
  `sdk/src/contract.test.ts` fails when it changes until the report is regenerated, so every
  change is a reviewed diff (only additions within version 1). `core/src/contract/` packs
  `hello` with the CLI, installs it into a real core (Postgres, workers, pg-boss) and drives
  every SDK feature through the HTTP API. Both run in CI's test step.

## 7. Dashboard engine

- **Boards** have a slug, name, icon, `isDefault`, `public` (kiosk), `restricted` (§5.2), theme override, background,
  custom CSS and options (title, favicon, columns, header, clock).
- **Items** are `widget | section`. App tiles are widgets of the Apps module (SPEC lists Apps
  as a module installed through the loader), so the core needs no special case for them. A
  section has its own child grid, as many columns wide as the section, and sections nest up
  to 3 deep. Items store options (validated against the widget's `optionsSchema` while its
  module is enabled; kept as they are when it isn't) and per-item appearance (title, icon,
  icon size, card style, border, accent, badge style). Item ids are client-generated, so the
  editor can refer to new items before saving.
- **Content saves** replace the board's items in one transaction, based on a `revision`; a
  stale revision gets `409 board_conflict` with the current one. Every change (content,
  settings, restore) keeps a snapshot in `board_revisions` (last 100), which can be restored.
  Copying items to another board, and duplicating a board, happen on the server.
- **Layout rules** live in `@colony/sdk/board` (internal, not part of `colonyApi`), shared by
  the core and the editor: columns per breakpoint (`lg` = the board's column count, default
  12; `md` ≤ 8; `sm` ≤ 4), generated `md`/`sm` layouts and structural checks. The API returns
  each item's `effective` position per breakpoint, so viewers and kiosks render exactly what
  the editor shows.
- **Layouts** are stored on each item per breakpoint: `lg` (≥1200), `md` (≥768), `sm` (<768).
  `md` (scaled from `lg`) and `sm` (a stacked single column in `lg` reading order) are
  generated until that breakpoint is edited for the first time (board option
  `customLayouts`); items added afterwards go to the bottom. Reducing the column count clamps
  the `lg` layout and resets the custom breakpoints.
- **Section heights**: where a section's height isn't stored (generated `md`/`sm`), it grows with
  its contents (`effectiveLayouts`). In the editor (`growSections` in `editor.ts`), a section
  that fits its contents keeps fitting when they change. One made shorter than its contents
  scrolls, and is left alone.
- **Grouping**: the editor's `group` command puts chosen top-level widgets in a new section where
  they are, in every stored layout; `ungroup` takes a section away and leaves its items.
- **Editor**: an edit-mode toggle. react-grid-layout gives drag/resize/snap with mouse + touch.
  A client-side command stack gives undo/redo, plus duplicate and copy to another board.
  Saves are debounced, with optimistic concurrency (`board.revision`).
- **Playlists** (`core.playlists`, `core/src/hub/playlists.ts`): boards in order, each with its seconds.
  Reading one leaves out boards that are gone or that the user may not see (§5.2); a viewer
  isn't told about a playlist with none left. Admins write them. The page `/play/:id`
  (`PlaylistPage.tsx`) does the playing, in full screen and without changing the address; it
  loads the next board ahead, waits while someone uses the current one, stands still in a hidden
  tab, and publishes what it plays in `web/src/app/player.ts`.
- **Previews**: `/boards` draws each board's `lg` layout as flat rectangles
  (`web/src/app/board/preview.ts`), with the grid's own compaction and this browser's folded
  sections, so it matches what opening the board shows. No widget code runs.
- **Themes**: a theme is a few validated values (`base` dark/light, accent, background,
  card and text colors, card opacity, radius, density, item gap, font from local stacks) that the web
  turns into `--colony-*` tokens on `<html>`. Built in: `Colony Dark` (default), `Colony
Light` and more (`core/src/hub/builtInThemes.ts`: served, never stored); admins save named themes. Stored in `core.settings` (`appearance`: mode
  dark/light/auto, the theme per mode, global custom CSS; `themes`), readable without
  signing in (`GET /appearance`) so the sign-in page and kiosks are themed. Resolution:
  global theme for the mode (each browser may flip the mode) → board override (`use` another
  theme and/or `tokens`) → item accent → custom CSS (global, then board). A theme in use
  can't be deleted (`theme_in_use`). `appearance.updated` goes to every open page as the
  live broadcast topic `appearance`. Details and stable class names: `THEMING.md`.
- **Backgrounds**: none, color, gradient (from, to, angle) or image (an upload, or an http(s)
  URL) with fit, blur and dim. Uploads (`POST /uploads`, admin): PNG/JPEG/WebP/GIF up to
  10 MB, sniffed by content (never by the client's type; no SVG), stored as
  `<data>/uploads/<sha256>.<ext>` and served from `/uploads/…` with `nosniff`, a sandbox CSP
  and immutable caching.
- **Icons** (`core/src/icons`): three open sets, each with an index on a jsDelivr-compatible
  CDN (`COLONY_ICON_CDN`, default `https://cdn.jsdelivr.net`, for mirrors): Dashboard Icons
  (`di`, `tree.json`; SVG preferred over WebP and PNG), selfh.st icons (`sh`, `index.json`)
  and Simple Icons (`si`, CC0, recolored with their brand color since they're black). An
  index is fetched on first search, kept at `<data>/icons/<set>/index.json` and refreshed in
  the background after 7 days (the cached one keeps serving if that fails). Icons are fetched
  on first use and kept at `<data>/icons/<set>/files/`, so search and boards work offline
  after that. Only files named in the index are fetched (no open proxy). Served from
  `/icons/<set>/<file>` publicly (kiosks), immutable, `nosniff`, sandbox CSP (SVG is
  third-party). Only a signed-in request fetches an icon that isn't cached yet; signed out,
  the route serves what is on disk and answers 404 for the rest. An icon reference is `<set>:<file>` (`di:plex.svg`), an upload
  (`/uploads/<sha256>.<ext>`) or an http(s) URL; boards and items accept only those.
  The picker searches all sets (60 best matches: exact, prefix, then substring) and also
  uploads or takes a URL.
- **Search (Ctrl/Cmd+K)**: `GET /api/v1/search` queries core providers (boards for everyone;
  devices; for admins also target-less actions with their params schema and `confirm` flag,
  and integrations) and module `search` handlers in parallel. Module handlers share a 750 ms
  budget; a slow one is dropped, not waited for. The palette adds app pages client-side,
  asks for action params with the schema form, confirms in place, and runs through the
  action service (`via: search`). Module results may carry `actionId` + `params`/`target`.
  `!key words` web shortcuts come from the `bangs` setting (Settings → General).
- **PWA**: a static `manifest.webmanifest` and a small service worker that caches the shell
  (the API is never cached).
- **Motion**: CSS transitions driven by tokens (`--motion-fast`, etc.), all set to 0 under
  `prefers-reduced-motion`. On boards, `web/src/app/board/motion.ts` compares what a widget drew
  before and after new data (texts, bars, status dots, through open shadow roots), so every module
  gets the same motion without code of its own: numbers count to their new value and bars slide
  (0.6 s), and the card glows once (1.8 s, opacity only) in the color of a new status, or in the
  accent when its words, or numbers that had been quiet for 5 minutes, changed. Boards stay open
  all day, so there is no loop between updates, nothing in a hidden tab or with reduced motion, no
  counting in cards with more than 16 changing numbers, and no glow for a card that keeps changing
  or for time passing.

## 8. Agent and gateway

### 8.1 Transport and trust **(Q1)**

- On first start the core generates an ECDSA P-256 self-signed certificate in `/data/certs`
  (valid 20 years). The DER is built by hand in `core/src/agents/cert.ts` (~150 lines) instead
  of pulling in an X.509 library with a dozen dependencies; `node:crypto` signs and Node's
  `X509Certificate` parses it back in the tests.
- Recommended: **one port**. The core listens on `COLONY_PORT` with a small TCP front that
  peeks at the first byte. `0x16` (a TLS ClientHello) goes to an internal HTTPS server used for
  `wss://host:port/agent` with the self-signed cert. Anything else goes to the plain HTTP
  server (`core/src/agents/sniff.ts`). So the browser uses `http://host:8080` and agents use
  `wss://host:8080/agent/connect`, with one port to publish, check and document. Behind a
  reverse proxy, agents use `wss://colony.example.com/agent/connect` and normal CA
  verification (the command still carries Colony's fingerprint; the agent accepts the pin or a
  CA-verified certificate).
- `/agent/*` routes use access level `agent`: no session, and no same-origin/CSRF check
  (agents send no `Origin` or cookies). Enrollment and connect have their own rate limits.
- The enrollment command embeds the server URL (an address the admin picks: this page's, the
  LAN address the installer recorded as `COLONY_LAN_URL`, or typed; the server checks DNS and
  `/agent/install.sh` for it), a one-time token and, always, the certificate's SHA-256 fingerprint. The
  agent accepts the certificate if it is exactly the pinned one, or if its chain verifies
  against the system CAs for the dialed name (a reverse proxy). No option skips verification.
  The install one-liners do the same: curl with `--pinnedpubkey` (SPKI hash) on Colony's
  port, PowerShell with a callback accepting Windows' verification or the fingerprint. The
  scripts download the binary under the same rule and check its SHA-256 from the script.
- Service dependencies are per service manager (systemd: `network-online.target`; OpenRC:
  `need net`; Windows and FreeBSD rc.d: none).
- Enrollment: the one-time token (15 min TTL) is exchanged for a long-lived agent credential
  (random 256-bit, stored hashed, revocable in the UI). The agent saves it in its config file
  (`0600`) and connects with `Authorization: Bearer <agentId>.<secret>`. Revoking closes the
  socket with code 4001; the agent then retries only every few minutes. Enrollment creates a
  device for the host, or links the device the token was made for.

### 8.2 Protocol

JSON messages over WebSocket: `hello` (os, arch, version, collectors+versions) → `config`
(enabled collectors + intervals, computed from installed modules' `requires.collectors`) →
`sample` / `snapshot` streams → `action.request` / `action.result` → `update.offer`.
Compatibility: the protocol is an integer (now `1`) and the core accepts a range
(`AGENT_PROTOCOL = {min: 1, max: 1}`). Agents outside it stay connected but get no
collectors and are flagged "needs update" (degraded). Agent status is `agent:<id>` (parent
`device:<deviceId>`); agent events (`agent.*`) feed the activity log and the `agents` live
topic. Messages are capped at 1 MiB.

### 8.3 Collectors and actions

- `heartbeat`: online, OS, version, uptime. `docker`: containers (state, image, ports, health,
  CPU/mem) through the Engine API on the local socket. Collectors are compiled in, and modules
  can't send code. There's no shell or exec, now or later.
- **The host has the last word** on `speedtest`, `ups` and `disks` (`colony-agent settings`):
  `off` locks a collector out of the agent. Otherwise (`auto`) Colony turns `disks` on with its
  module, `speedtest` with a switch per host, and `ups` on the agents its module chose.
- **Targets**: the `ups` collector reads what its module chooses per agent
  (`sdk.agents.setTargets`, `AgentService.setTargets`). The core checks the list
  (`targetsProblem` in the SDK, shared with the fake core), keeps it in memory only (the module
  sets it at every start) and sends it as `collectors.ups.targets` in `config`; an agent
  without targets isn't asked at all, unless its host turned `ups` on itself. The agent
  (collector version 2) checks each target again before it connects. A sample carries `target`
  on each unit, and `failed` for the ones that didn't answer.
- **Read-only by default (Q3)**: the agent refuses every action unless it was installed with
  `--allow-actions` (a checkbox in the UI's install-command generator). Even then, an action
  only reaches the agent after the core checks the module's `actions` permission and the user
  confirms in the UI.
- **How a module reaches an agent**: readings go out on the bus as `agent.sample`; the module
  manager delivers them only to modules whose approved `permissions.agentCollectors` has that
  collector (checked at delivery, so a revoked permission stops them at once).
  `sdk.agents.list()` needs that permission too. For actions, `ActionService.run` gives the
  module a one-time grant (`runId`) for the duration of a run the user confirmed;
  `ctx.agents.act` sends it with the request, and the core refuses a call without a live
  grant, without `actions` or the collector in `agentCollectors`, to an offline agent, to
  one that doesn't allow actions, or for an action the agent didn't announce in its
  `hello`. At most 20 agent calls per run. The confirmation names the target in words
  (`web on nas`).
- `docker` (collector v1): `GET /containers/json?all=1`, then per running container
  `/containers/<id>/json` (start time, health, restarts) and
  `/containers/<id>/stats?stream=false&one-shot=true` (memory as `docker stats` shows it;
  CPU from the difference to the previous reading), 8 at a time, up to 500 containers per
  reading. Actions: `POST /containers/<ref>/{start,stop,restart}` (`t=10`) with a strictly
  checked id or name.

### 8.4 Packaging

goreleaser builds `linux/amd64`, `linux/arm64`, `linux/armv7`, `windows/amd64`, `freebsd/amd64`
(CGO off). The core image bundles the agent binaries for the matching agent version, so
install one-liners and self-update download them **from Colony itself**
(`/agent/download/<os>/<arch>`). That works on air-gapped LANs.
Install scripts are served at `/agent/install.sh` and `/agent/install.ps1`. Self-update:
`update.offer` → check the version is newer and the offer is signed → download → verify
sha256 → verify the release signature (Ed25519 over `colony-agent update v1`, version,
`<os>/<arch>`, sha256; public keys compiled into the agent, private key only in the release
workflow, or for a build from a clone that install's own `agent-signing.key` in the install
folder, which the core never sees: docs/AGENT.md "Signed updates"; refusals are reported as
`rejected` and logged) → swap the binary (rename-in-place on Windows) →
restart through the service manager (exit code 3; systemd `RestartSec=5`, Windows recovery
actions) → report the new version. A marker file next to the binary makes the next start roll
back if Colony doesn't confirm within 2 minutes or the new binary crashes 3 times. The core
offers updates automatically (setting `agentAutoUpdate`, default on) or on the admin's button,
never to the Docker agent, never unsigned builds, never to a host whose self-update setting
is off, and doesn't re-offer a failed version for an hour. Self-update and actions are host
settings (`colony-agent settings`); a domain controller (Windows `ProductType` LanmanNt,
Samba `server role` = active directory domain controller) defaults both to off.
The Docker agent (`agent/Dockerfile`, `ghcr.io/<owner>/colony-agent`) enrolls from
environment variables and keeps its credential in a volume.

## 9. Security checklist (applies to every phase)

No secrets in the repo or logs (pino redaction on known paths). `.env.example` only. A strict
CSP and security headers. Every input validated (Zod or Ajv). Uploads are size-limited, and
SVGs are sanitized or served with `Content-Disposition` + CSP. The DB is never published.
Least-privilege module roles. Dependency audit in CI. No arbitrary command execution in the
agent.

## 10. Testing strategy

- Unit: Vitest (core services, SDK, web logic), `go test` (agent).
- Integration: Vitest against a real TimescaleDB container (CI service container).
- Contract: §6.10.
- E2E: Playwright. The **"nothing → signed in on a dashboard in under 5 minutes"** test runs
  `deploy/install.sh --build --yes --port <free>` in a temp dir, reads the setup code from the
  installer output, completes the wizard and checks the dashboard. It runs on every PR from the
  end of Phase 1 onwards.
