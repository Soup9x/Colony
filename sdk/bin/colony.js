#!/usr/bin/env node
// Entry point for `colony module ...`. Runs the compiled CLI (pnpm --filter @colony/sdk build).
const { main } = await import('../dist/cli.js');
process.exitCode = await main(process.argv.slice(2));
