#!/usr/bin/env node
// Packs the official modules shipped with Colony and writes the bundled registry:
//   node deploy/bundle-modules.mjs <out-dir> [module ...]
// <out-dir> gets registry.json and packages/<id>-<version>.zip. Run from the repo root after
// `pnpm --filter @colony/sdk build` (the `colony module pack` CLI runs from sdk/dist).
// Used by the image build (deploy/Dockerfile) and the release workflow.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Installed and enabled on first boot. Hello is the SDK reference, not bundled. */
const DEFAULT_MODULES = ['apps', 'essentials'];
/** Bundled too, for admins to install from Admin → Modules. */
const OPTIONAL_MODULES = [
  'docker',
  'hosts',
  'riskwatch',
  'speedtest',
  'pulse',
  'media',
  'ups',
  'disks',
  'stratum',
];

const [outArg, ...ids] = process.argv.slice(2);
if (!outArg) {
  console.error('usage: node deploy/bundle-modules.mjs <out-dir> [module ...]');
  process.exit(2);
}
const out = resolve(outArg);
const root = resolve(import.meta.dirname, '..');
mkdirSync(join(out, 'packages'), { recursive: true });

const registryFile = join(out, 'registry.json');
let registry = { schemaVersion: 1, modules: [] };
try {
  registry = JSON.parse(readFileSync(registryFile, 'utf8'));
} catch {
  /* start fresh */
}

for (const id of ids.length ? ids : [...DEFAULT_MODULES, ...OPTIONAL_MODULES]) {
  const dir = join(root, 'modules', id);
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  execFileSync('pnpm', ['run', 'pack'], { cwd: dir, stdio: ['ignore', 'ignore', 'inherit'] });
  const file = `${id}-${manifest.version}.zip`;
  const bytes = readFileSync(join(dir, file));
  copyFileSync(join(dir, file), join(out, 'packages', file));
  const entry = {
    id,
    name: manifest.name,
    description: manifest.description ?? '',
    official: true,
    autoInstall: DEFAULT_MODULES.includes(id),
    latest: manifest.version,
    versions: [
      {
        version: manifest.version,
        url: `packages/${file}`,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        colonyApi: manifest.colonyApi,
      },
    ],
  };
  registry.modules = [...registry.modules.filter((m) => m.id !== id), entry].sort((a, b) =>
    a.id.localeCompare(b.id),
  );
  console.log(`bundled ${file} (${(bytes.length / 1024).toFixed(1)} KB)`);
}
writeFileSync(registryFile, `${JSON.stringify(registry, null, 2)}\n`);
