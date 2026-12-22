#!/usr/bin/env node
// Adds newly packed module versions to the marketplace and signs its catalog:
//   node deploy/publish-marketplace.mjs <bundle-dir> <marketplace-dir>
// <bundle-dir> is what deploy/bundle-modules.mjs wrote; <marketplace-dir> is a checkout of the
// `marketplace` branch (marketplace.json + packages/*.zip), changed in place.
// COLONY_MARKETPLACE_SIGNING_KEY holds the private key (deploy/marketplace-signing-key.sh).
//
// Only Node's own modules are used: no dependency's code runs where the private key is.
// The format is read by core/src/modules/signedCatalog.ts; change them together.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

const CONTEXT = 'colony-marketplace v1\n';
const FORMAT = 'colony-marketplace-v1';
/** Older versions are dropped from the catalog, with their packages. */
const KEEP_VERSIONS = 10;

const fail = (msg) => {
  console.error(`publish-marketplace: ${msg}`);
  process.exit(1);
};

const [bundleArg, marketArg] = process.argv.slice(2);
if (!bundleArg || !marketArg) {
  fail('usage: node deploy/publish-marketplace.mjs <bundle-dir> <marketplace-dir>');
}
const bundle = resolve(bundleArg);
const market = resolve(marketArg);
const keysDir =
  process.env.COLONY_MARKETPLACE_KEYS_DIR ?? resolve(import.meta.dirname, '..', 'registry', 'keys');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const keyId = (publicKey) => sha256(publicKey.export({ type: 'spki', format: 'der' })).slice(0, 16);

// ---- keys: the private one must match a public one Colony ships -------------------------
const pem = process.env.COLONY_MARKETPLACE_SIGNING_KEY;
if (!pem) fail('COLONY_MARKETPLACE_SIGNING_KEY is not set.');
let privateKey;
try {
  privateKey = createPrivateKey(pem);
} catch {
  fail('COLONY_MARKETPLACE_SIGNING_KEY is not a private key (PEM).');
}
if (privateKey.asymmetricKeyType !== 'ed25519') fail('The signing key is not Ed25519.');
const trusted = new Map(
  (existsSync(keysDir) ? readdirSync(keysDir) : [])
    .filter((n) => n.endsWith('.pem'))
    .map((n) => createPublicKey(readFileSync(join(keysDir, n))))
    .map((k) => [keyId(k), k]),
);
const signer = keyId(createPublicKey(privateKey));
if (!trusted.has(signer)) {
  fail(`the signing key (${signer}) has no public key in ${keysDir}, so no Colony would trust it.`);
}

// ---- what's published now ---------------------------------------------------------------
const catalogFile = join(market, 'marketplace.json');
let previous = null;
let previousSigner = null;
if (existsSync(catalogFile)) {
  const env = JSON.parse(readFileSync(catalogFile, 'utf8'));
  const payload = Buffer.from(env.payload, 'base64');
  const signed = Buffer.concat([Buffer.from(CONTEXT), payload]);
  const good = env.signatures.find(
    (s) =>
      trusted.has(s.key) && verify(null, signed, trusted.get(s.key), Buffer.from(s.sig, 'base64')),
  );
  // Never carry on from a catalog someone else changed: look at the branch first.
  if (!good) fail(`the published ${catalogFile} isn't signed by a trusted key; not adding to it.`);
  previous = JSON.parse(payload.toString('utf8'));
  previousSigner = good.key;
}

// ---- add new versions -------------------------------------------------------------------
const parse = (v) => {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v);
  if (!m) fail(`version ${v} isn't x.y.z`);
  return m.slice(1).map(Number);
};
const compare = (a, b) => {
  const [x, y] = [parse(a), parse(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

const bundled = JSON.parse(readFileSync(join(bundle, 'registry.json'), 'utf8'));
if (!bundled.modules.length) fail('the bundle is empty.');
mkdirSync(join(market, 'packages'), { recursive: true });
const added = [];
const modules = bundled.modules.map((m) => {
  const before = previous?.modules.find((x) => x.id === m.id)?.versions ?? [];
  const next = m.versions[0];
  const same = before.find((v) => v.version === next.version);
  let versions = before;
  if (same) {
    // A published version never changes: whoever has it must have the same bytes.
    if (same.sha256 !== next.sha256) {
      console.log(
        `::warning::${m.id} ${next.version} is already published with other contents; raise its version to publish the change.`,
      );
    }
  } else if (before.length && compare(next.version, before[0].version) < 0) {
    fail(`${m.id} ${next.version} is older than the published ${before[0].version}.`);
  } else {
    const file = `packages/${m.id}-${next.version}.zip`;
    const bytes = readFileSync(join(bundle, file));
    if (sha256(bytes) !== next.sha256) fail(`${file} doesn't match the bundle's checksum.`);
    copyFileSync(join(bundle, file), join(market, file));
    versions = [{ ...next, url: file, publishedAt: new Date().toISOString() }, ...before];
    added.push(`${m.id} ${next.version}`);
  }
  versions = versions.slice(0, KEEP_VERSIONS);
  return {
    id: m.id,
    name: m.name,
    description: m.description,
    official: true,
    latest: versions[0].version,
    versions,
  };
});

if (
  previous &&
  previousSigner === signer &&
  JSON.stringify(previous.modules) === JSON.stringify(modules)
) {
  console.log('Nothing new to publish.');
  process.exit(0);
}

// ---- sign -------------------------------------------------------------------------------
const catalog = { schemaVersion: 1, sequence: (previous?.sequence ?? 0) + 1, modules };
const payload = Buffer.from(JSON.stringify(catalog));
const sig = sign(null, Buffer.concat([Buffer.from(CONTEXT), payload]), privateKey);
writeFileSync(
  catalogFile,
  `${JSON.stringify(
    {
      format: FORMAT,
      payload: payload.toString('base64'),
      signatures: [{ key: signer, sig: sig.toString('base64') }],
    },
    null,
    2,
  )}\n`,
);

// Packages no version lists any more.
const wanted = new Set(modules.flatMap((m) => m.versions.map((v) => v.url)));
for (const f of readdirSync(join(market, 'packages'))) {
  if (!wanted.has(`packages/${f}`)) rmSync(join(market, 'packages', f));
}
console.log(
  `Signed catalog ${catalog.sequence} with ${signer}: ${added.length ? added.join(', ') : 'details only'}.`,
);
