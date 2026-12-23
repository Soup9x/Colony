# v1 acceptance checklist

From [SPEC.md](SPEC.md): _"v1 is done when …"_. Each line says how it was checked. **Auto**
means a test checks it on every pull request (CI); **Run** means it was done by hand on a
throwaway instance, with the date; **You** means only the maintainer can do it, on the real
install.

Run on 2026-12-18 against `main` + the Phase 8 part 4 branch. **v1.0.0 was published on
2026-12-22** ([release notes](releases/v1.0.0.md)).

| #   | Criterion                                                                                                          | How it's checked                                                                                                                                                                                                                                                                                                                                                           | Status          |
| --- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| 1   | Installs with the one-line installer; the port is chosen; the setup code shows in the terminal                     | **Auto:** `deploy/test-install.sh` (CI job "Installer paths": a fresh install on a chosen port prints the URL and the setup code; re-running changes nothing; port change; a busy port is refused; no Docker gives a clear message)                                                                                                                                        | ✅              |
| 2   | I can sign in and turn on 2FA from settings                                                                        | **Auto:** `e2e/tests/first-run.spec.ts` (setup code → admin → wizard → Settings → Security → TOTP → sign out → sign in with the code), inside the 5-minute first-run job. Passkeys: `e2e/tests/passkeys.spec.ts`                                                                                                                                                           | ✅              |
| 3a  | A board with apps, widgets, sections, my own theme and background                                                  | **Auto:** `apps.spec.ts` (bulk add app tiles with live status), `board-editor.spec.ts` (sections, resize, undo, copy), `essentials.spec.ts`, `theming.spec.ts` (saved theme, per-board theme and background), `icons.spec.ts`                                                                                                                                              | ✅              |
| 3b  | …rebuilt from my Homarr board, and Homarr turned off                                                               | **Auto:** `apps.spec.ts` imports a Homarr configuration into sections. **You:** import or rebuild your board on the real install and turn Homarr off; the YAML export (Admin → Backups → Configuration) keeps a readable copy                                                                                                                                              | ⏳ maintainer   |
| 4   | A kiosk board works on a wall display                                                                              | **Auto:** `access.spec.ts` (a public board's kiosk link loads signed out, read-only). **You:** leave it on the real wall display for a day                                                                                                                                                                                                                                 | ✅ / ⏳ display |
| 5   | The Docker page shows containers from at least two agent hosts                                                     | **Auto:** `docker.spec.ts` with two real agents started by `e2e/docker-hosts.sh` (CI)                                                                                                                                                                                                                                                                                      | ✅              |
| 6   | A new module goes from `colony module create` to a visible widget in under 10 minutes, following `docs/MODULES.md` | **Run** 2026-12-18: the Quick start commands (`module create` → `pnpm install` → `pnpm test` → `pnpm run pack`) took 5 s; uploading the zip in Admin → Modules and adding its widget from the board's picker took under a minute, and the widget showed its live data. **Auto:** `sdk/src/devtools.test.ts` checks the scaffold builds, packs and passes the core's checks | ✅              |

## Also checked for v1

- **Security:** every API route checked for sign-in, CSRF, Origin and API-key scope
  (`core/src/server/routes/access.test.ts`); viewers can't write anything (`users.test.ts`);
  modules can't reach loopback or cloud metadata however the address is written
  (`sdkHost.test.ts`); module tables stay isolated (`moduleDb.test.ts`).
- **Upgrades:** Update now with a rollback (CI job "Update now"); a restore from the UI brings
  everything back, modules included (`restore.spec.ts`); a `docker compose pull` upgrade shows
  the release notes (`installer.test.ts`).
- **Backups:** scheduled, copied to a share, restored with the password (`backup/*.test.ts`,
  `backups.spec.ts`).

## Releasing

Written for v1.0.0, which is out. The same steps work for every later release (with its own
version and `docs/releases/v<version>.md`), except 1 and 4, which were needed once.

1. **Create the agent signing key** (once): run `deploy/agent-signing-key.sh` on your own
   machine, not on a Colony server. Keep the private key in an offline backup and commit the
   public key it writes. The release workflow stops before publishing anything without it.
2. **Tag** a commit of `main` that CI passed: `git tag v1.0.0 && git push origin v1.0.0`. The
   release workflow publishes the images as `1.0.0` only, which nothing installs by itself,
   and drafts the GitHub release with `docs/releases/v1.0.0.md` as its notes.
3. **Check** that every job passed and look over the draft.
4. **Make the images public** (once): GitHub can create new packages as private. For
   `colony`, `colony-updater` and `colony-agent`: your profile → Packages → the package →
   Package settings → Change visibility. Check with `docker logout ghcr.io` and
   `docker pull ghcr.io/soup9x/colony:1.0.0` (and the other two).
5. **Try it** on a spare machine: the one-line installer with `--version 1.0.0`.
6. **Publish the draft.** This moves the `1.0`, `1` and `latest` tags, so the plain one-line
   installer gets this version from here on. Installs from a release are offered it too.

Still the maintainer's, on the real install: items 3b and 4 of the table above.
