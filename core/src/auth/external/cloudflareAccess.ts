import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { ExternalAuthError, type CloudflareAccessConfig } from './types.js';

/** Access adds this to every request it lets through. The e-mail header next to it proves nothing. */
export const ACCESS_HEADER = 'cf-access-jwt-assertion';

const keySets = new Map<string, JWTVerifyGetKey>();

/** The team's signing keys: fetched on first use, cached, and fetched again when they rotate. */
function keysFor(teamDomain: string): JWTVerifyGetKey {
  let keys = keySets.get(teamDomain);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`), {
      timeoutDuration: 5_000,
    });
    keySets.set(teamDomain, keys);
  }
  return keys;
}

/** For tests, and after the settings change: forget cached keys. */
export function forgetAccessKeys(): void {
  keySets.clear();
}

/**
 * Who Cloudflare Access says this is. Colony's port is often reachable without going through
 * Cloudflare, so only the signed token counts: signature by the team's keys, issued by that
 * team, for this one Access application, and not expired.
 */
export async function verifyAccessToken(
  config: Pick<CloudflareAccessConfig, 'teamDomain' | 'audience'>,
  token: string,
): Promise<{ email: string }> {
  let payload;
  try {
    ({ payload } = await jwtVerify(token, keysFor(config.teamDomain), {
      algorithms: ['RS256'],
      issuer: `https://${config.teamDomain}`,
      audience: config.audience,
      requiredClaims: ['exp', 'iat'],
      clockTolerance: 30,
    }));
  } catch (err) {
    if (err instanceof errors.JWTExpired)
      throw new ExternalAuthError('denied', 'The Cloudflare Access token has expired.');
    if (err instanceof errors.JWTClaimValidationFailed) {
      const what =
        err.claim === 'aud'
          ? 'it was issued for another Access application (check the AUD tag)'
          : err.claim === 'iss'
            ? 'it was issued by another team (check the team domain)'
            : `its "${err.claim}" is not valid`;
      throw new ExternalAuthError('denied', `The Cloudflare Access token was refused: ${what}.`);
    }
    // A key we don't know, a bad signature, or something that isn't a token at all.
    if (
      err instanceof errors.JWKSNoMatchingKey ||
      err instanceof errors.JWSSignatureVerificationFailed ||
      err instanceof errors.JWSInvalid ||
      err instanceof errors.JWTInvalid ||
      err instanceof errors.JOSEAlgNotAllowed ||
      err instanceof errors.JOSENotSupported
    )
      throw new ExternalAuthError(
        'denied',
        "The Cloudflare Access token isn't signed by this team (check the team domain).",
      );
    throw new ExternalAuthError(
      'unreachable',
      `Colony couldn't get the signing keys from ${config.teamDomain}.`,
    );
  }
  // Service tokens and the team-wide session token pass the checks above, but aren't a person.
  const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
  if (payload.type !== 'app' || !email || email.length > 254)
    throw new ExternalAuthError('denied', "The Cloudflare Access token doesn't name a person.");
  return { email };
}
