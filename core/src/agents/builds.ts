import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

/**
 * Agent binaries bundled in the core image (ARCHITECTURE §8.4), so hosts install and update
 * from Colony itself: `<COLONY_AGENT_DIR>/builds.json` lists them, written by
 * deploy/build-agents.sh at image build time.
 */
const BuildsFile = z.object({
  version: z.string().max(64),
  files: z
    .array(
      z.object({
        os: z.enum(['linux', 'windows', 'freebsd']),
        arch: z.enum(['amd64', 'arm64', 'arm']),
        file: z.string().regex(/^[A-Za-z0-9._-]+$/),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        size: z.number().int().nonnegative(),
        /**
         * Release signature (base64 Ed25519 over the version, platform and sha256; see
         * agent/internal/update/signature.go), added by `colony-sign` in CI. The signing key
         * never reaches Colony. Agents refuse builds without one, so only signed builds are
         * offered.
         */
        signature: z
          .string()
          .regex(/^[A-Za-z0-9+/]{86}==$/)
          .optional(),
      }),
    )
    .max(20),
});
export type AgentBuilds = z.infer<typeof BuildsFile> & { dir: string };
export type AgentBuild = AgentBuilds['files'][number];

export async function loadBuilds(dir: string | undefined): Promise<AgentBuilds | null> {
  if (!dir) return null;
  try {
    const raw = JSON.parse(await readFile(path.join(dir, 'builds.json'), 'utf8')) as unknown;
    return { ...BuildsFile.parse(raw), dir };
  } catch {
    return null;
  }
}

export function findBuild(b: AgentBuilds | null, os: string, arch: string): AgentBuild | null {
  return b?.files.find((f) => f.os === os && f.arch === arch) ?? null;
}
