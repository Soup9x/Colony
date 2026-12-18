# {{name}}

A Colony module.

## Develop

```sh
pnpm install
pnpm test        # unit tests against the fake core
pnpm run build   # dist/
pnpm run pack    # {{id}}-0.1.0.zip, then upload it in Colony: Admin → Modules
```

Live reload: start Colony with `COLONY_MODULE_DEV_DIR=<folder>` (and `COLONY_MODULE_MOCK=1`
for mock data), then run `pnpm run dev --to <folder>`.

See Colony's `docs/MODULES.md` for the full guide.
