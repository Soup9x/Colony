# Writing a Colony module

> Everything here works today. `modules/hello` uses every feature; `modules/apps` is a
> small real module (widget, admin page, checks, Homarr import).

A module adds things to Colony: widgets, pages, actions, search results, integration types,
device types, metrics and events. It is a small package (a zip) that Colony installs at
runtime. Its backend runs in its own sandboxed process and can only do what its manifest
asks for and the admin approved.

The [`hello`](../modules/hello) module is the reference: it uses every feature below, and
the contract tests run it against a real Colony. Read `modules/hello/src/backend.ts` next to
this guide.

## Quick start

Modules are developed inside a clone of the Colony repo for now (the SDK isn't published to
npm yet). Everything runs in containers through `./dev`; only Docker is needed.

```sh
./dev pnpm install && ./dev sh -c 'pnpm --filter @colony/sdk build'   # once
./dev sh -c 'cd modules && node ../sdk/bin/colony.js module create my-nas'
./dev pnpm install --no-frozen-lockfile    # links @colony/sdk into the new module
./dev sh -c 'cd modules/my-nas && pnpm test && pnpm run pack'
```

That gives `modules/my-nas/my-nas-0.1.0.zip`. In Colony, open **Admin → Modules → Upload a
module (.zip)**. It installs and starts; its settings and logs are on its page.

Inside a module folder, the commands are also `package.json` scripts:

| Command                | What it does                                                                |
| ---------------------- | --------------------------------------------------------------------------- |
| `colony module create` | Scaffold a working module: a widget, a setting, a mock fixture and a test.  |
| `colony module build`  | Bundle into `dist/` and run the same package checks Colony runs on install. |
| `colony module pack`   | Production build, then a reproducible `<id>-<version>.zip` and `.sha256`.   |
| `colony module dev`    | Rebuild on every change into a dev folder that a running Colony reloads.    |

### Live reload with `colony module dev`

1. Start a Colony for development with `COLONY_MODULE_DEV_DIR=/some/folder` (and
   `COLONY_MODULE_MOCK=1` if you want your mock data instead of live services). Colony installs
   every module in that folder as a **dev** module, approves its permissions, and reloads it
   whenever its files change. Never set this on an instance you rely on.
2. In your module folder: `pnpm run dev --to /some/folder`.
3. Edit `src/backend.ts`; the worker restarts with your change within a second. Errors appear
   in the `dev` output and in the module's logs (Admin → Modules → your module).

A module installed from the catalog or an upload is never replaced by a dev folder.

## Layout

```
my-nas/
  manifest.json          what the module is and what it may do
  src/backend.ts         default-exports defineModule({...}); runs in a sandboxed worker
  src/frontend.ts        optional; registers the custom elements for widgets and pages
  src/backend.test.ts    unit tests against the fake core
  migrations/001_*.sql   optional; tables in the module's own schema
  icon.svg  README.md  CHANGELOG.md  assets/
```

The package (zip) contains `manifest.json`, `backend.js`, and optionally `frontend.js`,
`icon.svg`, `README.md`, `CHANGELOG.md`, `migrations/` and `assets/`. Nothing else is
accepted. Packages are at most 20 MB.

## The manifest

```jsonc
{
  "id": "my-nas", // 2–32 chars, lowercase kebab. Also names the DB schema (mod_my_nas)
  "name": "My NAS",
  "version": "1.0.0", // semver; upgrades must increase it
  "description": "One sentence.",
  "colonyApi": 1,
  "permissions": {
    "network": ["nas.lan:5001", "*.example.com", "integration"],
    "secrets": true, // sdk.secrets
    "actions": true, // offer actions
    "devices": "read", // sdk.devices
    "checks": true, // sdk.checks: the core checks addresses (results only)
    "agentCollectors": ["docker"], // agent readings (agent.sample), sdk.agents
    "attention": true, // sdk.attention: everything that is wrong now, from all modules
  },
  "requires": {
    "core": ">=1.0.0",
    "apiRevision": 7, // the module API revision that brought what you use (see The marketplace)
    "modules": { "docker": "^1" },
    "collectors": { "docker": ">=1" },
  },
  "provides": ["nas-stats@1"], // services other modules can call
  "consumes": ["host-metrics@1"],
  "settingsSchema": { "type": "object", "properties": {} },
  "widgets": [],
  "pages": [],
  "deviceSections": [], // sections on device pages
  "deviceColumns": [], // columns in the Devices list
  "actions": [],
  "events": [],
  "jobs": [],
  "integrationTypes": [],
  "deviceTypes": [],
  "search": true,
  "resources": { "memoryMb": 128 },
}
```

The full schema is [`sdk/schema/manifest.schema.json`](../sdk/schema/manifest.schema.json);
editors that read `$schema` validate as you type. `colony module build` reports problems in
the same words Colony would.

### Permissions

The admin sees each permission in plain language before installing, and again when an upgrade
asks for more. Ask for as little as you can.

- **network**: hosts the backend may reach with `sdk.http.fetch`, as `host`, `host:port` or
  `*.domain`. `"integration"` means "the hosts of this module's integrations": each http(s)
  URL in their settings, as `host:port` (in tests, the fake core's `integrationHosts` option), except fields marked `"x-colony-link": true` (see **integrations** below). A field marked `"x-colony-host": true` (API revision 15) holds a bare host name or IPv4 address instead of a URL and allows every port of it, for devices that don't speak HTTP. `"widgets"` means "the hosts of http(s) URLs in this module's widget options on boards"
  (top-level option values and, since API revision 18, the entries of a list of strings; an admin typed them in), for feeds and calendars (in tests, those
  of the options you pass to `core.widget()`, plus the `widgetHosts` option). Loopback (`localhost`, `127.0.0.1`) is allowed only when listed literally, and is
  flagged on the approval screen. A name that _resolves_ to a loopback or link-local address
  is refused, so DNS can't be used to sneak past the list. Redirects are followed (at most
  five), and every hop has to be on the list again, except that a host may move a request from
  `http` to `https` on its usual ports. Only a GET or HEAD that starts at an address from
  `"widgets"` may be redirected to hosts that aren't on the list (feeds move to a CDN or a
  new address), and never to a loopback or link-local address; `caCert`
  doesn't apply to those hosts. TLS certificates are always checked, name included, and a
  module can't turn that off. For a service with its own CA or a self-signed certificate, let
  the admin paste it and pass it as `caCert`: it's trusted besides the usual CAs. (Cores after
  1.1.0 also take a certificate that isn't self-signed but whose issuer you can't get.)
- **secrets**: store values encrypted with `sdk.secrets`.
- **actions**: offer actions (admin-only unless marked `access: "user"`, always logged).
- **devices**: `read` the device inventory.
- **checks**: have the core check addresses with `sdk.checks`. You get up or down and timings,
  never the answer's content.
- **inbox**: addresses of your own that other machines send reports to (`sdk.inbox`, `receive`).
- **attention**: read the list of everything that is wrong now (`sdk.attention.list()`), from the
  core and every module. Offering your own lines (the `attention` hook) needs no permission.
- **agentCollectors**: read these agent collectors (`["docker"]`): their readings arrive as
  `agent.sample` events, and `sdk.agents.list()` lists the agents. Add the collector to
  `requires.collectors` too, so Colony turns it on in agents while your module is enabled.
  With **actions** as well, your action handlers can run the collector's actions on an agent
  (`ctx.agents.act`, below). A collector that reads what you choose (only `ups` today) runs on
  no agent until `sdk.agents.setTargets('ups', { [agentId]: [...] })` names it; each agent's
  `targets.ups` in `list()` says whether it can (`ready`, `refused`, `outdated`).

### Settings

`settingsSchema` is JSON Schema (object at the top). Colony renders the form, validates it,
and gives the result to `sdk.settings.get()`. The form handles strings (`enum` becomes a
select), numbers, booleans, string arrays, enum arrays and nested objects, with `title`,
`description`, `default` and `required`. Anything else gets a JSON editor. Colony validates
the full schema (`minLength`, `pattern`, `format`, `minimum`, …) when settings are saved.

Patterns in this and every other schema of a manifest (event payloads, action parameters,
widget options, device and integration fields) run inside Colony, so they get a time limit
(50 ms a test): a value
whose test takes longer doesn't match, and a pattern that keeps being slow is switched off
until Colony restarts (nothing matches it then; Colony's log says which). Keep them simple:
avoid repetition inside repetition, such as `(a+)+`.

Fields marked **`"writeOnly": true`** (or `"format": "password"`) are secrets: stored
encrypted, never sent back to the browser, and shown as "Stored. Leave blank to keep it." Your
backend still receives them in `sdk.settings.get()`.

When a new version renames settings, implement `migrateSettings(from, to, settings)`.

## The backend

```ts
import { defineModule } from '@colony/sdk';

export default defineModule({
  async onEnable(sdk) {
    sdk.schedule.every('1m', async () => {
      const res = await sdk.http.fetch('https://nas.lan:5001/api/status');
      await sdk.status.set(
        res.ok ? { state: 'up' } : { state: 'down', reason: `HTTP ${res.status}` },
      );
    });
  },
  widgets: { summary: async (options, { sdk }) => ({ used: 0.42 }) },
  actions: { reboot: async (target, params, { sdk }) => ({ ok: true, message: 'Rebooting.' }) },
});
```

### Lifecycle

| Hook                        | When                                                                |
| --------------------------- | ------------------------------------------------------------------- |
| `onInstall(sdk)`            | Once, after the first install. If it throws, the install is undone. |
| `onEnable(sdk)`             | Every start: after install, enable, restart, upgrade, Colony boot.  |
| `onDisable(sdk)`            | Before the worker stops.                                            |
| `onUpgrade(sdk, {from,to})` | Once, after an upgrade's migrations ran.                            |
| `onUninstall(sdk)`          | Before uninstall. Colony drops your schema and data afterwards.     |

An upgrade that fails (a hook throws, the code doesn't load, a migration fails) is rolled
back automatically: the old version, its settings and its data come back. During an upgrade
`migrateSettings`, `onUpgrade` and `onEnable` already run as the new version: with its
manifest and the permissions the admin approved for it.

Nothing of a module runs before the admin has approved its permissions, and that includes
its migrations.

### The `sdk`

| Area                     | Calls                                                                                                            |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `sdk.log`                | `debug/info/warn/error(msg, data?)`, shown on the module's page                                                  |
| `sdk.settings`           | `get()`, `onChange(fn)`                                                                                          |
| `sdk.kv`                 | `get/set(key, value, {ttlSec?})/delete/list(prefix)`: small JSON values                                          |
| `sdk.db`                 | `query(sql, params)` in your schema, created by `migrations/`                                                    |
| `sdk.secrets`            | `get/set/delete(name)`: encrypted at rest                                                                        |
| `sdk.http`               | `fetch(url, {method, headers, body, timeoutMs, caCert})`; `stream(url, init, onText)`: see below                 |
| `sdk.schedule`           | `every('5m', fn)` (or milliseconds), `cron('0 3 * * *', fn)`; overlapping runs are skipped                       |
| `sdk.status`             | `set({state, reason, subject?})`: `up`, `degraded`, `down`, `unknown`                                            |
| `sdk.events`             | `publish(type, payload)` for declared types; `subscribe('device.*', fn)`                                         |
| `sdk.metrics`            | `write([{key, value, deviceId?, tags?}])`, `query({key, from, ...})`                                             |
| `sdk.devices`            | `list({tag?, typeId?})`, `get(id)`                                                                               |
| `sdk.checks`             | `http` or `watch(key, {url, intervalSec?, dnsServer?})`, `get(key)`, `list()`, `remove(key)`: see below          |
| `sdk.inbox`              | `create(name)`, `list()`, `remove(id)`: addresses other machines send to (permission `inbox`): see below         |
| `sdk.jobs`               | `enqueue(type, data)` for durable work; handlers in `jobs:` get `progress`                                       |
| `sdk.notify`             | `notify({title, body, severity, subject?, dedupKey?, userId?, link?})`: to the admin's channels, or one person's |
| `sdk.attention`          | `list()`: everything that is wrong now, from the core and all modules (permission `attention`)                   |
| `sdk.services`           | `call('other-service@1', method, args)`                                                                          |
| `sdk.agents`             | `list()`: agents with `online`, `allowActions`, `deviceId` and the collectors you may read; `setTargets()`       |
| `sdk.format`             | dates, times, relative time, bytes, temperatures in the user's settings                                          |
| `sdk.mock`, `sdk.module` | whether mock mode is on; your id and version                                                                     |

`sdk.inbox` (API revision 16) is for machines that report by themselves. `create('Office PC')`
resolves with `{ id, path, token }`; the token is given this once, so show it to the admin and
don't return it from an action (results are logged). The machine POSTs to Colony's address plus
`path`, or anything below it, with the token in `X-Colony-Token`. Each message goes to your
`receive({ address, path, contentType, body }, ctx)`, with JSON parsed and anything else as text. What it
returns is the answer: a string as plain text, anything else as JSON, nothing as `{}`. At most
50 addresses, 1 MB per message, 600 a minute per address and 10 seconds to answer. Whoever has the
token can send anything, so check what you read. In tests,
`core.receive(id, body, path)`. `modules/claude-code` uses it.

`sdk.notify` with a `userId` (API revision 11; `ctx.actor.id` is one) is for something that person
asked for, such as a reminder. It goes only to the channels an admin set for that person's
reminders, whatever their minimum severity and also during maintenance, and its text stays out of
the activity log. It resolves with `{channels}`: 0 means nobody set up a channel for them yet, so
say so. Give each occurrence its own `dedupKey`, as equal ones are dropped for 15 minutes. `link`
is a path in Colony (`/m/my-module`) that opens from the notification, if Colony knows its own
address. Retries are kept in memory: a notification waiting for one is lost when Colony restarts.

`sdk.http.fetch` with `encoding: 'base64'` (API revision 9) returns the body as base64, for
pictures: `modules/media` puts posters from the media server on a board that way, as small
`data:` addresses, so that neither the server's address nor its key reaches the browser. Ask the
service for a small version: what a widget returns goes to every open board on each refresh.
These requests have a rate limit of their own (10 per second, 40 at once after a pause; the others
5 and 20).

`sdk.tls.connect({ host, port, serverName?, caCert?, maxVersion? }, { data, close })` (API revision 15) opens an encrypted connection to a device that doesn't speak HTTP, such as MQTT over TLS. The
core holds the socket and checks the host against `permissions.network`, like `fetch`; usually the
host comes from an integration's `x-colony-host` field. The certificate is always checked:
`serverName` is the name it has to be for when that isn't the host (devices often use their serial
number). It resolves with `{ write, close }` once connected, `data` gets bytes cut anywhere, and
`close` is called once with null or an error (`ERR_CERTIFICATE`, `ERR_CERTIFICATE_NAME`, `ERR_TLS`,
`ERR_TIMEOUT` and so on). At most 16 at a time, 64 KB per write and 4 MB/s in; close them when
nobody needs them. `modules/bambu` does this. In tests, pass `tls` to the fake core.

`sdk.http.stream` (API revision 7) reads a long answer while it arrives: `onText` gets the text of
a 2xx answer in pieces, cut anywhere (so not at line ends), and the call resolves when it's
complete. `idleTimeoutMs` is the longest silence to accept (default 60 s, at most 5 minutes) and
`signal` stops it (`ERR_ABORTED`). Any other status resolves like `fetch`, with the body. At most
4 at a time, 5 MB and 30 minutes each. An action or data provider has to answer sooner than that:
start the stream, return, and let the element ask for what has arrived with `context.load`.
`modules/local-ai` does this. In tests, the fake core's `http` handler may return `chunks`.

`sdk.checks` has the core check addresses on an interval; you get up or down and timings.
`http` takes web addresses. `watch` (API revision 3) also takes `ping://host`,
`tcp://host:port` and `dns://server/name?type=A` (`dns:///name` asks Colony's own DNS server);
`parseCheckUrl` from `@colony/sdk` tells you beforehand whether an address is fine. `watch` also
takes `dnsServer` (API revision 20), an IP address with an optional port: names are looked up
there instead of at Colony's own DNS server; `parseDnsServer` reads one.
Since API revision 21 it may be up to four, separated by commas (`parseDnsServers`), asked in
order until one answers. `run(key)` (API revision 22) does a check now instead of at its next turn
and resolves with the result.

Every call goes to the core and is checked against your manifest. Errors carry a `code`:
`ERR_PERMISSION` (not allowed), `ERR_INVALID` (bad input, undeclared event or job),
`ERR_RATE_LIMIT`, `ERR_LIMIT` and `ERR_TOO_LARGE` (rate, count and size limits),
`ERR_TIMEOUT`, `ERR_HTTP`, `ERR_NO_PROVIDER` (no module provides a service you call).

`sdk.db.query` runs one statement, for at most 30 seconds, and returns at most 10,000 rows
and 64 MB: a larger result is refused (`ERR_TOO_LARGE`) and the statement cancelled, so add
a `LIMIT` or page through it.

The sandbox: no direct network, no file writes, no child processes, no database connection,
and no environment beyond `NODE_ENV` and `TZ`. If you need something that isn't in the SDK, open an issue rather
than looking for a way around it.

### Contributions

- **widgets**: a data provider per manifest widget (`data.provider`). It gets the widget's
  options and returns JSON; the shell refreshes it every `intervalSec`. Return `mock.widgets`
  fixtures for mock mode. That result is shared by everyone who sees the board, visitors of a
  public one included. For something of one user's, the element calls
  `await context.load({ … })` (API revision 7): the provider runs with those strings as
  `ctx.params` and the signed-in user as `ctx.actor`, and only the caller gets the answer.
  `context.load` is absent when signed out.
- **actions**: `(target, params, ctx)` → `{ ok, message?, data? }`. Colony validates `params`
  against `paramsSchema`, checks the target (`device:<id>`, `container:…`, `integration:…`),
  asks for confirmation when `confirm: true`, and logs every run. Only admins can run
  actions, except those with `access: 'user'` (below).
  With an `integration` target, `ctx.integration` is that integration, with its secrets when it's
  of your own type. `hidden: true` keeps an action out of Ctrl+K, and `logParams: false` keeps
  its parameters out of the actions log (all three: API revision 7).
  `access: "user"` (API revision 12) is for something of the person's own, such as their to-do
  list: everyone who signs in may run it, viewers too. The handler finds who it is in `ctx.actor`
  (`id`, `name`, `role`) and must only touch what's theirs. Such an action needs
  `target: "none"`, can't act on agents, and the actions log says only that it ran: no
  parameters, message or result. `modules/planner` works this way.
- **automations** (API revision 19): admins can put actions in rules of their own (Admin →
  Automations). One that isn't `hidden` and needs no parameters is offered by itself;
  `automations: true` offers any other, and `false` keeps one out. It then runs with nobody there to
  confirm it. Make the form usable for a person: ask for a name with `x-colony-lookup` and let
  `x-colony-lookup-fills` fill the ID, which the form hides (`modules/amp`). For a `container` target,
  `targetLookup` names the lookup that finds one; its results have the value `{ label, target }`
  (`modules/docker`). Events are triggers: a payload schema whose properties have a `title` and
  `examples` lets people say "only when _Session_ is _Race_" (`modules/pitwall`).
  While a handler runs, and only then, `ctx.agents.act(agentId, collector, action, params)`
  runs one of an agent collector's built-in actions (the Docker module's `restart` is
  `ctx.agents.act(id, 'docker', 'restart', { id: 'web' })`). Colony checks `actions`,
  `agentCollectors`, that the agent is online and has that action, and the host must have
  been installed allowing actions; otherwise it rejects with `ERR_PERMISSION`,
  `ERR_UNAVAILABLE`, or the agent's own refusal (`ERR_AGENT`). Agents only have the actions
  compiled into them: there is no way to send them code or commands.
- **pages**: a data provider per page with `data: { provider, intervalSec? }` in the manifest:
  `pages: { all: async ({ sdk }) => ({ … }) }`. The page element gets the result as `data`,
  refreshed every `intervalSec` (default 15) and on `context.refresh()`. For something else
  than the regular `data` (one item's details, another time range) the element calls
  `await context.load({ range: '7d' })`: the same provider runs with those strings as
  `ctx.params` and its answer is what `load` resolves with. `params` comes from the browser,
  so check it. Device sections have the same `load`. Needs `requires.apiRevision: 3`.
- **videos**: live video for a widget with `"video": { "provider": "<name>" }` (needs
  `requires.apiRevision: 14`): `(options, ctx)` → `{ url: 'rtsps://host:port/path', caCert? }`
  (since API revision 15 also `serverName`, `maxVersion`, `username` and `password`), asked each
  time someone starts watching. The core connects, once for everyone, and passes the video on; the
  browser never sees the address. H.264 and H.265, no sound. The host has to be in
  `permissions.network` (any port of an integration's host will do). `ctx.actor` is absent for a visitor
  of a public board: throw to refuse them. The element plays it with
  `context.playVideo(videoElement, onState)`, which returns `{ stop }`: keep the `<video>` laid out
  (it plays only while on screen) and show still pictures when the state is `unavailable`.
  `modules/unifi` has a camera widget.
- **search**: `(query, ctx)` → up to a few `{ title, subtitle?, icon?, href?, actionId?,
params?, target? }`. Choosing a result with `actionId` runs that action with `params`
  (checked against its `paramsSchema`) and `target`. All modules share a 750 ms budget per
  query, so answer from your own tables, not remote calls.
  Results get 2 seconds; `href` must be a relative path or http(s) URL.
- **attention**: `(ctx)` → what needs a person now, for the _Needs attention_ widget (API revision
  13; an older Colony ignores the hook, so you needn't require it): a list of
  `{ key, title, detail?, severity: 'warning' | 'critical', since?, href?, subject?, metric? }`.
  The title says it all in one line ("nginx on nas-01 is stopped"), and `key` stays the same for
  the same problem, as hiding a line goes by it. What you report with `sdk.status` is listed
  without this, with the reason as its text; use the hook for what has no status or for better
  words (give the same `subject`, and the status isn't listed twice). `metric` does the same for
  alert rules on that metric. `ctx.integrations` holds the integrations of your own types. You
  have 8 seconds and are asked about every 30 while a board shows the widget, so answer from what
  you know. Everyone who sees the board sees it: leave out what belongs to one user. If you can't
  tell, throw: the widget then names your module instead of saying "All good". `modules/docker`
  and `modules/pulse` have one.
- **lookups**: `{ <name>: (query, ctx) → [{ label, detail?, value }] }`, a search box for a
  string field of a widget's `optionsSchema` (`"x-colony-lookup": "<name>"`), or of the module's
  `settingsSchema` in cores after 1.1.0 (an older one shows a plain text field, so accept typed
  text too; `modules/severe-weather`). The admin types
  at least 2 characters; picking a result merges its `value` (a flat object of strings,
  numbers, booleans) into the options. List the other fields a result fills in
  `"x-colony-lookup-fills"`: typing in the box clears them, so a name never keeps the
  coordinates of the place it replaced. Up to 20 results, 10 seconds; remote calls are fine
  (through `sdk.http`, allowlisted as usual). Example: the weather widget's place search
  (`modules/essentials`, Open-Meteo geocoding); the simplest one is Hello's `greeted`.
- **jobs**: durable, retried work. Declare in `manifest.jobs`, handle in `jobs:`.
- **integrations**: `test(config, secrets, ctx)` → status, for "Test connection" and the
  5-minute health check. Declare types in `manifest.integrationTypes` with a `configSchema`;
  fields with `format: password` (or `writeOnly`) arrive in `secrets`, never in `config`.
  A widget that lists `integrationTypes` can be bound to one in its settings; its data
  provider then gets `ctx.integration` (`{ id, type, name, config, secrets, status }`,
  where `status` is its last health check). `"*"` in a widget's `integrationTypes` accepts
  any integration (Apps tiles use it to show a linked service's health). See
  `modules/hello` (the `endpoint` type and the Greeting widget).
  When your widgets link to the service, add an optional public address for people whose
  browser can't open the one Colony uses, and mark it `"x-colony-link": true` (top-level
  fields, module API revision 10): Colony then doesn't ask for the secrets again when it changes,
  and your backend can't reach it. An older Colony ignores the mark. `modules/riskwatch` has one
  (`linkUrl`).
  A widget added from the picker starts bound to an integration that is already set up: the
  first of the type listed first, so list the best source first. `"*"` and combining widgets
  (below) start unbound. Still handle `ctx.integration` being absent.
  With `combinesIntegrations: true` a widget shows all of them until the admin chooses one: its
  provider then gets `ctx.integrations`, every integration it accepts by name (at most 20),
  instead of `ctx.integration`. Needs `requires.apiRevision: 8`; `modules/media` uses it.
- **services**: `services: { 'nas-stats': { query(args, ctx) {...} } }` for `provides`.
  Modules never import each other. A caller only has to list the service in `consumes`, which the
  admin isn't asked to approve, so leave out what is private. `ctx.actor` says which module calls
  (`{ type: 'system', id: 'module:<id>' }`), not for which person: a service about someone's own
  things has to name the callers it trusts with a user id, as `modules/planner` does for
  `modules/brief`. `ctx.integrations` (API revision 17) holds the integrations of your own types,
  with their secrets, so a service can read what they reach (`modules/steam`).

### Events

Declare what you publish in `manifest.events` (type `noun.pastTense`, with an optional JSON
Schema for the payload). You can subscribe to anything: core events (`device.created`,
`status.changed`, `module.enabled`, …) or other modules'. A module never receives the events
it published itself, and it can't publish a core event type, declared or not.

Agent readings are `agent.sample` events (`AgentSample`: `agentId`, `collector`, `at`, and
`data` or `error`), delivered only for collectors in your `agentCollectors`.
`modules/docker` keeps the latest reading per host and publishes `container.*` events when
something changes.

### Widget options and appearance

`optionsSchema` is JSON Schema; the board editor renders it as a form. Besides the usual
types it understands `oneOf: [{ const, title }, …]` (a labelled choice), `format:
"colony-icon"` on a string (the icon picker: library, upload or URL; add
`"x-colony-icon-site": "<field>"` to name the field holding the app's address, and the icon
fills itself in from that site while it's empty, with a "Use the site's icon" button too:
see the Apps tile), `format:
"colony-device"` on an integer (a device picker), `format: "colony-latitude"` /
`"colony-longitude"` on a number (also reads `43.23° N`, `86.25 W` and a typographic minus)
and `x-colony-lookup` on a string (a search box, see **lookups** above). Mark a field
`"x-colony-private": true` when a signed-out visitor of a public board mustn't see it (a
calendar's secret address): the core leaves it out of the options your element gets there,
while your `widgets` provider still gets all of them. Only do that for fields the element
itself doesn't need. Number fields keep
what was typed: text that isn't a number is reported, not silently dropped. A widget's `appearance` (`showTitle`,
`card`, `border`) sets how new items look until the admin changes them; with `showTitle:
false` and no icon the item has no header bar at all.

## The frontend

`frontend.js` is an ES module that exports `register()`, which calls
`customElements.define()` for the elements your manifest names (they must start with
`colony-<id>-`). The shell sets properties on your element: `data` (what your provider
returned), `status`, `stale`, `options`, `size` and `context` (`{ format, t, runAction,
navigate }`). Render into shadow DOM, use the design-system elements (`<colony-stat>`,
`<colony-meter>`, `<colony-badge>`, …) and tokens (`var(--colony-color-text)`,
`var(--colony-space-3)`, …) so your widget follows every theme. Put text in with
`textContent`, never `innerHTML`.

Motion comes for free: when new data arrives, the board counts numbers up or down to what you
drew, slides bars whose `style.width` is a percentage, and lets the card glow when something
changed. Draw the final values at once, in the same turn or a microtask.

`context.format` formats in the user's settings; `context.format.prefs` has those settings
(`timezone`, `timeFormat`, `temperatureUnit`, …) for widgets that format themselves (clocks
in other zones, compact temperatures).

A widget with a background of its own can set the attribute `data-bleed` on its element (in
`connectedCallback`): it then fills the card to its rounded edges. Keep text and scrolling lists
inside your own padding.

For viewers (also those who may edit the board) and on public kiosk boards the context has `readOnly: true` and no `runAction`:
hide buttons that run actions then (the core refuses them anyway). `context.runUserAction(key,
params)` (API revision 12) runs an `access: "user"` action and is there for everyone who is
signed in; it throws with the message when the action fails.

**Pages** (`manifest.pages`) are served at `/m/<module>/<page>`; `nav: true` adds them to the
top bar, `admin: true` hides them from viewers. A page with both is an admin tool: it's listed
under Admin ("From modules") instead of the top bar and opens inside Admin, at
`/admin/m/<module>/<page>` (`/m/<module>/<page>` still works). A page element gets `data` when the page has
a provider (see **pages** above) and `context`: the same `format`, `t`, `navigate` and
`readOnly`, `refresh()` (fetch `data` now, e.g. after an action), and for admins `runAction` and
`boards`: `list()`, `widgetTypes()` and `addItems(board, items)`, which appends widgets and
sections below what's on a board (in the admin's own session, through the normal board API;
module backends still can't touch boards). The SDK exports the types
(`PageElementContext`, `WidgetElementContext`, `NewBoardItem`) for `import type`.

**Device sections** (`manifest.deviceSections`) add a card to device pages:

```jsonc
"deviceSections": [
  { "id": "containers", "title": "Containers", "element": "colony-docker-device",
    "provider": "containers", "icon": "layers", "deviceTypes": ["core.server"], "agentOnly": true }
]
```

`deviceTypes` limits it to some device types and `agentOnly` to devices with an agent;
`wide: true` gives it the page's full width (API revision 4). The
backend answers for one device at a time:

```ts
deviceSections: {
  async containers(device, { sdk }) {      // device: { id, typeId, agentId }
    return { running: 3, stopped: 1 };     // becomes the element's `data`
  },
},
```

A section shows on every device it is limited to, so say when this one has nothing for it:
add `empty: true` to the answer (`DeviceSectionData`, API revision 6) and the page leaves the
section out. Admins can still bring it back under **Arrange windows**, so keep answering with
data the element can draw. Older Colony versions ignore the field: no need to require 6. Keep
showing a section that explains a problem the user can fix. Admins also move and resize
sections, so an element should cope with any width from a quarter of the page up.

The element gets `data` (refreshed every 30 s; omit `provider` for a section without data),
`deviceId` and `context` (`DeviceSectionContext`: `format`, `t`, `navigate`, `load`, `runAction`
for admins, plus `device`: name, type, address, tags, `agentId`). Test the provider with `core.deviceSection('containers', { id: 1 })`.
Hello's `colony-hello-device` is the example.

**Device columns** (`manifest.deviceColumns`, up to 6) add columns to the Devices list. The
core draws the cells, so there's no element: a cell is text (at most 60 characters), with a
slim bar when it has a `meter`, dimmed when `stale`, and a hover `title`.

```jsonc
"deviceColumns": [
  { "id": "cpu", "title": "CPU", "provider": "stats" },
  { "id": "net", "title": "Network", "provider": "stats", "wide": true } // hidden on narrow screens
]
```

Columns that share a provider are filled by one call, for every listed device at once (every
15 s while the list is open, 5 s timeout). Answer by device id, then column id, and leave out
what you don't know (it shows "—"):

```ts
deviceColumns: {
  async stats(devices, { sdk }) {          // devices: { id, typeId, agentId }[]
    return {
      1: {
        cpu: { text: '42%', meter: { value: 42, warn: 80, crit: 95 }, title: '8 CPUs' },
        net: { text: `↓ ${sdk.format.bytes(125000)}/s` },
      },
    };
  },
},
```

The core drops anything else (other devices, other columns, unknown fields). Test it with
`core.deviceColumns('stats', [{ id: 1, agentId: 'nas' }])`. Host stats is the example.

## Testing

`@colony/sdk/testing` runs your module in-process against a fake core:

```ts
import { createFakeCore } from '@colony/sdk/testing';
import manifest from '../manifest.json' with { type: 'json' };
import mod from './backend.ts';

const core = createFakeCore(mod, {
  manifest,
  settings: { host: 'nas.lan' },
  http: (req) => ({ status: 200, body: '{"ok":true}' }),
});
await core.start(); // onInstall + onEnable
expect(await core.widget('summary')).toEqual({ used: 0.42 });
expect(core.statuses.at(-1)).toMatchObject({ state: 'up' });
```

It enforces your manifest like Colony does (hosts, secrets, devices, declared events and
jobs, services) and records what the module did: `statuses`, `published`, `metrics`,
`notifications`, `jobs`, `httpCalls`, `logs`, `kv`, `secrets`, `schedules`. Drive it with
`widget()` (pass an integration as the third argument to test a bound widget), `page()`,
`deviceSection()`, `action()`, `search()`, `lookup()`, `job()`, `service()`,
`integrationTest()`, `setSettings()`, `emit(event)` and `runSchedules()`. For agents, pass
`agents` (what `sdk.agents.list()` returns) and `agentAct` (answers `ctx.agents.act`; it
records them in `agentActs`; `setTargets` calls are in `agentTargets`), and `emit()` `agent.sample` events. For SQL, pass a `db` function, or test
against a real Colony as the contract suite does.

## The marketplace

Colony's own modules are published to the marketplace, so a new version reaches installs
without updating Colony. Raise `version` in `manifest.json`, add a `## <version>` section to
`CHANGELOG.md` (it's published as what's new), and merge: the Marketplace workflow packs it,
signs the catalog and pushes both to the `marketplace` branch. A published version is final; a
change without a new version isn't published (the workflow warns).

A module that uses something added to the module API must say so with
`requires.apiRevision`: the `API_REVISION` (`sdk/src/manifest.ts`) that brought it. A Colony
that's too old then keeps offering the newest version it can run and says what the newer one
needs. (`requires.core` compares release versions; a build from a clone has none.) A module
that needs an agent collector says so in `requires.collectors`. Changing the module API means
raising `API_REVISION`; the contract test insists.

Admin → Marketplace shows a version's permissions and changes before anything is downloaded.
Installing there approves exactly those; if the package asks for anything else, it waits for
a separate approval.

Colony uses the catalog only when it's signed by a key in `registry/keys/`. **Setting it up
(once, by the maintainer, on their own machine):** run `deploy/marketplace-signing-key.sh`,
commit the public key it writes, and keep the private one in the repository's
`COLONY_MARKETPLACE_SIGNING_KEY` secret and an offline backup only. Until then the workflow
publishes nothing and Colony offers the modules in its image. Only official modules are
listed; install others with **Upload a module**.

## Stability

`colonyApi: 1` is a promise: within it, Colony only adds (new optional fields, new SDK
methods), never changes or removes. The published surface is pinned in
[`sdk/contract/colony-api-1.d.ts`](../sdk/contract/colony-api-1.d.ts), and CI fails if it
changes by accident. The contract suite (`core/src/contract`) installs `hello` into a real
Colony on every CI run.
