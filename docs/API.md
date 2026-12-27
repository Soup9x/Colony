# Colony API

Colony's REST API lives at `/api/v1`. The web UI uses the same API, so anything you can see in
the UI you can read from a script.

- **Description:** `https://<your-colony>/api/v1/openapi.json` (OpenAPI 3.1). Load it in any
  OpenAPI viewer or client generator.
- **Errors:** `{"error": "<stable code>", "message": "<for people>"}`, sometimes with
  `retryAfter` (seconds) on 429.

## API keys

Make one in **Admin → API**. It's shown once: copy it then. Colony keeps only a fingerprint.

```sh
curl -H "Authorization: Bearer colony_…" https://colony.example/api/v1/devices
```

A key acts as the admin who made it, limited to its scopes. It stops working when that admin is
removed or made a viewer.

| Scope     | Allows                                                                       |
| --------- | ---------------------------------------------------------------------------- |
| `read`    | `GET` requests: boards, devices, status, metrics, activity …                 |
| `write`   | Other methods: change boards, devices, integrations, alert rules …           |
| `actions` | `POST /api/v1/actions/<key>/run`: run actions on hosts, containers, modules  |
| `glance`  | Only `GET /api/v1/glance`, the summary for a [phone widget](PHONE_WIDGET.md) |

Some things always need you, signed in, whatever a key's scopes: users and sign-in, who has access to a board, API keys
and webhooks, Colony's settings (including backup, update-check and heartbeat settings),
installing modules or updates, restoring or deleting backups, agent enrollment tokens, and
configuration import/export. Keys can't open the live WebSocket.

Keys can expire (30, 90 or 365 days, or never) and can be revoked at any time. Every change
made with a key is in **Admin → Activity** (`api.request`), with the key's name. Wrong keys
are rate-limited per address.

### Add a to-do or reminder

With the module Calendar and reminders and a key of yours with the `actions` scope, anything that
can send a web request can add to your list, in plain words:

```sh
curl -X POST https://colony.example/api/v1/actions/planner.add/run \
  -H "Authorization: Bearer colony_…" \
  -H "Content-Type: application/json" \
  -d '{"params": {"text": "call the dentist tomorrow at 3pm"}}'
```

The answer's `message` says what Colony understood. `"kind": "note"` makes it a note, and
`"shared": true` lets everyone who signs in see it.

## Incoming webhooks

Make one in **Admin → API → Incoming webhooks**. You get a URL and a token (shown once).
Other tools call it to tell Colony something happened:

```sh
curl -X POST https://colony.example/api/v1/hooks/<id> \
  -H "X-Colony-Token: <token>" \
  -H "Content-Type: application/json" \
  -d '{"status": "down", "service": "nas"}'
```

- The token goes in the `X-Colony-Token` header (or `Authorization: Bearer <token>`), never
  in the URL.
- Bodies up to 64 KB. JSON is parsed; anything else is kept as text.
- Each call becomes a `webhook.received` event with `{hookId, name, contentType, body}`.
  To be notified, add an alert rule of kind _Event_ for `webhook.received` in
  **Admin → Alerts**.
- Up to 60 calls a minute per webhook. You can turn a webhook off or give it a new token.

Answers: `202` accepted, `401` unknown webhook or wrong token, `409` turned off, `429` too
many calls.

## Changing what a screen shows

A board in full screen on another monitor can be changed from the page **Remote**, and with an API
key of the scope `write`, for example from an iPhone shortcut:

```sh
curl https://colony.example/api/v1/screens -H "Authorization: Bearer <key>"
curl -X POST https://colony.example/api/v1/screens/<id>/command \
  -H "Authorization: Bearer <key>" -H "Content-Type: application/json" \
  -d '{"type": "show", "boardId": 3}'
```

Other commands: `{"type": "play", "playlistId": 1}`, and `pause`, `resume`, `next` and `previous`
for a screen that plays a playlist. `204` means the screen was told. A screen gets a new id when its
tab is closed and opened again, so look it up by `name` first.

## Addresses that modules receive on

A module can have addresses of its own, such as the ones Claude Code reports to:
`POST /api/v1/inbox/<id>`, or anything below it. The module shows the address and its token when it
makes one. The token goes in the same header as for webhooks and can do nothing else.

Answers: what the module says (`200`), `401` unknown address or wrong token, `413` more than 1 MB,
`429` too many calls, `502` the module failed, `503` it isn't running.

## Configuration as YAML

**Admin → Backups → Configuration** exports your setup (boards, playlists, devices, integrations, module
settings, appearance) as YAML, without passwords, tokens or keys. Importing shows what would
change first, then adds and updates; it never deletes. This is for keeping a readable copy and
moving a setup to another Colony. Full backups are still the way to restore everything.

## Deprecation policy

- Within `/api/v1` we only **add**: new endpoints, new optional fields, new fields in
  responses. Clients must ignore fields they don't know.
- Anything that would break a client (removing or renaming an endpoint or field, changing a
  type or a meaning) goes to `/api/v2`, and `/api/v1` keeps working alongside it.
- An endpoint that's going away answers with `Deprecation` and `Sunset` headers
  ([RFC 9745](https://www.rfc-editor.org/rfc/rfc9745), [RFC 8594](https://www.rfc-editor.org/rfc/rfc8594))
  and a `Link` to its replacement. It stays for at least one minor release **and** 90 days
  after the release that deprecated it, and the release notes say so.
- Error codes are stable: new ones may appear, existing ones keep their meaning.
