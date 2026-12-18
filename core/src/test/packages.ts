import { strToU8, zipSync, type Zippable } from 'fflate';
import type { Manifest } from '@colony/sdk';

/** A minimal valid manifest; override fields per test. */
export function testManifest(over: Partial<Manifest> = {}): Manifest {
  return {
    id: 'hello',
    name: 'Hello',
    version: '1.0.0',
    description: 'Test module',
    colonyApi: 1,
    ...over,
  };
}

export const MINIMAL_BACKEND = 'export default { };\n';

/** Build a package zip from a manifest and extra files (string or bytes). */
export function makePackage(
  manifest: unknown = testManifest(),
  files: Record<string, string | Uint8Array> = {},
): Uint8Array {
  const z: Zippable = {
    'manifest.json': strToU8(JSON.stringify(manifest)),
    'backend.js': strToU8(MINIMAL_BACKEND),
  };
  for (const [k, v] of Object.entries(files)) z[k] = typeof v === 'string' ? strToU8(v) : v;
  return zipSync(z);
}
