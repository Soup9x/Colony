# Marketplace signing keys (public)

Every `*.pem` file here is an Ed25519 **public** key. It ships in the Colony image, which uses
the marketplace's module list only if one of these keys signed it
(`core/src/modules/signedCatalog.ts`). The list holds every package's SHA-256, so the signature
covers the packages too. With no key here, Colony doesn't contact the marketplace at all and
offers only the modules in its image.

The matching private key exists only as the `COLONY_MARKETPLACE_SIGNING_KEY` secret of the
Marketplace workflow (and in your offline backup): never on a Colony server, never in this
repository.

Create a key pair with `deploy/marketplace-signing-key.sh`. To rotate, add the new public key,
let the installs update to a Colony that knows both, then change the secret and publish; remove
the old key later.
