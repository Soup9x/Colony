# Hello

The reference module for Colony's module API (`colonyApi: 1`). It uses every part of the SDK,
so read `src/backend.ts` alongside [docs/MODULES.md](../../docs/MODULES.md). The contract tests
install it into a real Colony and exercise each feature.

What it does:

- **Widget** "Greeting": greets a name (widget option) and shows how many greetings there have
  been. Mock fixtures are used when Colony runs with `COLONY_MODULE_MOCK=1`.
- **Actions**: `hello.greet` (name parameter), `hello.reset` (asks for confirmation) and
  `hello.inspect` (on a device).
- **Page** "Hello", **search** results, a nightly **job** that tallies greetings, the
  `hello-greeter@1` **service**, a "Hello endpoint" **integration type** and a "Hello gadget"
  **device type**.
- **Settings**: the greeting word, an optional status URL that is checked every minute, and an
  optional API token (stored encrypted, never shown again).

Permissions it asks for: connect to `localhost` (for the status URL; Colony flags this as
reaching the Colony host itself), store secrets, offer actions, read devices.

```sh
pnpm test         # unit tests against the fake core
pnpm run pack     # hello-1.1.0.zip
```
