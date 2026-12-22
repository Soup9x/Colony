import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

/**
 * The marketplace's catalog as published (deploy/publish-marketplace.mjs): a registry.json
 * and its signature in one file, so a cache can never pair one with the other's older copy.
 * The signature covers the catalog, the catalog holds every package's sha256: a package is
 * therefore trusted only if someone with the private key listed exactly those bytes.
 */

/** Signed along with the payload, so a signature made for something else never fits here. */
export const SIGNING_CONTEXT = 'colony-marketplace v1\n';

const envelopeSchema = z.object({
  format: z.literal('colony-marketplace-v1'),
  /** The catalog's JSON, base64: exactly the bytes that were signed. */
  payload: z.string().min(1),
  signatures: z
    .array(z.object({ key: z.string(), sig: z.string() }))
    .min(1)
    .max(8),
});

export interface TrustedKey {
  /** The first 16 hex digits of the SHA-256 of the public key (SPKI DER). */
  id: string;
  key: KeyObject;
}

export function trustedKey(pem: string): TrustedKey {
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Not an Ed25519 public key.');
  const der = key.export({ type: 'spki', format: 'der' });
  return { id: createHash('sha256').update(der).digest('hex').slice(0, 16), key };
}

/** The public keys shipped in the image (registry/keys/*.pem). None: nothing is trusted. */
export async function loadTrustedKeys(dir: string): Promise<TrustedKey[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  return Promise.all(
    names
      .filter((n) => n.endsWith('.pem'))
      .sort()
      .map(async (n) => trustedKey(await readFile(join(dir, n), 'utf8'))),
  );
}

/** The catalog inside `text`, only if one of `keys` signed it. Throws otherwise. */
export function openSignedCatalog(text: string, keys: TrustedKey[]): unknown {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('it is not a signed catalog');
  }
  const env = envelopeSchema.safeParse(raw);
  if (!env.success) throw new Error('it is not a signed catalog');
  const payload = Buffer.from(env.data.payload, 'base64');
  const signed = Buffer.concat([Buffer.from(SIGNING_CONTEXT), payload]);
  const ok = env.data.signatures.some((s) => {
    const k = keys.find((x) => x.id === s.key);
    return k !== undefined && verify(null, signed, k.key, Buffer.from(s.sig, 'base64'));
  });
  if (!ok) throw new Error('its signature is not from a key this Colony trusts');
  return JSON.parse(payload.toString('utf8'));
}
