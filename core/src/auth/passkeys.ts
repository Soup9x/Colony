import { isIP } from 'node:net';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { Db } from '../db/client.js';
import { passkeys } from '../db/schema/index.js';
import type { User } from './sessions.js';

/**
 * Passkeys (WebAuthn) as a second factor (ARCHITECTURE §5.2). Only for users with TOTP on:
 * TOTP and the backup codes stay the way in from anywhere, passkeys are the quick way where
 * the browser allows them (HTTPS with a host name, or localhost).
 */

export const PASSKEY_LIMITS = { perUser: 10, challengeTtlMs: 5 * 60_000 };

export class PasskeyError extends Error {
  constructor(
    readonly code:
      'unavailable' | 'not_enabled' | 'no_passkeys' | 'invalid' | 'limit' | 'not_found',
    message: string,
  ) {
    super(message);
  }
}

/** Where this request came from, as WebAuthn sees it; refuses what browsers would refuse. */
export function relyingParty(req: FastifyRequest): { rpID: string; origin: string } {
  const rpID = req.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (isIP(rpID))
    throw new PasskeyError(
      'unavailable',
      'Passkeys need Colony to be opened by a host name, not an IP address.',
    );
  if (req.protocol !== 'https' && rpID !== 'localhost')
    throw new PasskeyError('unavailable', 'Passkeys need Colony to be opened over HTTPS.');
  return { rpID, origin: `${req.protocol}://${req.host}` };
}

type Pending = { challenge: string; kind: 'register' | 'login'; userId: string; expires: number };

export class PasskeyService {
  /** Challenges by session, one at a time, a few minutes each. */
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  async list(userId: string) {
    const rows = await this.db
      .select()
      .from(passkeys)
      .where(eq(passkeys.userId, userId))
      .orderBy(asc(passkeys.createdAt));
    return rows.map((p) => ({
      id: p.id,
      name: p.name,
      backedUp: p.backedUp,
      createdAt: p.createdAt.toISOString(),
      lastUsedAt: p.lastUsedAt?.toISOString() ?? null,
    }));
  }

  async count(userId: string): Promise<number> {
    return this.db.$count(passkeys, eq(passkeys.userId, userId));
  }

  async remove(userId: string, id: string): Promise<string> {
    const [row] = await this.db
      .delete(passkeys)
      .where(and(eq(passkeys.userId, userId), eq(passkeys.id, id)))
      .returning();
    if (!row) throw new PasskeyError('not_found', 'There is no such passkey.');
    return row.name;
  }

  async removeAll(userId: string): Promise<void> {
    await this.db.delete(passkeys).where(eq(passkeys.userId, userId));
  }

  private remember(session: string, p: Omit<Pending, 'expires'>) {
    for (const [k, v] of this.pending) if (v.expires < this.now()) this.pending.delete(k);
    this.pending.set(session, { ...p, expires: this.now() + PASSKEY_LIMITS.challengeTtlMs });
  }

  /** One use: a challenge is gone after its first answer, right or wrong. */
  private take(session: string, kind: Pending['kind'], userId: string): string {
    const p = this.pending.get(session);
    this.pending.delete(session);
    if (!p || p.kind !== kind || p.userId !== userId || p.expires < this.now())
      throw new PasskeyError('invalid', 'This request expired. Try again.');
    return p.challenge;
  }

  async registrationOptions(user: User, session: string, rp: { rpID: string }) {
    if (!user.totpEnabledAt)
      throw new PasskeyError('not_enabled', 'Turn on two-factor authentication first.');
    const mine = await this.db.select().from(passkeys).where(eq(passkeys.userId, user.id));
    if (mine.length >= PASSKEY_LIMITS.perUser)
      throw new PasskeyError('limit', `You can have up to ${PASSKEY_LIMITS.perUser} passkeys.`);
    const options = await generateRegistrationOptions({
      rpName: 'Colony',
      rpID: rp.rpID,
      userName: user.username,
      userID: new TextEncoder().encode(user.id),
      attestationType: 'none',
      excludeCredentials: mine.map((p) => ({
        id: p.id,
        transports: p.transports as AuthenticatorTransport[],
      })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
    });
    this.remember(session, { challenge: options.challenge, kind: 'register', userId: user.id });
    return options;
  }

  async register(
    user: User,
    session: string,
    rp: { rpID: string; origin: string },
    name: string,
    response: RegistrationResponseJSON,
  ): Promise<{ id: string; name: string }> {
    const challenge = this.take(session, 'register', user.id);
    if (!user.totpEnabledAt)
      throw new PasskeyError('not_enabled', 'Turn on two-factor authentication first.');
    let v;
    try {
      v = await verifyRegistrationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: rp.origin,
        expectedRPID: rp.rpID,
        requireUserVerification: false,
      });
    } catch (err) {
      throw new PasskeyError(
        'invalid',
        `The passkey could not be checked: ${(err as Error).message}`,
      );
    }
    if (!v.verified || !v.registrationInfo)
      throw new PasskeyError('invalid', 'The passkey could not be checked.');
    const { credential, credentialBackedUp } = v.registrationInfo;
    await this.db.insert(passkeys).values({
      id: credential.id,
      userId: user.id,
      name,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      counter: credential.counter,
      transports: credential.transports ?? [],
      backedUp: credentialBackedUp,
    });
    return { id: credential.id, name };
  }

  async loginOptions(user: User, session: string, rp: { rpID: string }) {
    if (!user.totpEnabledAt)
      throw new PasskeyError('not_enabled', 'Two-factor authentication is off.');
    const mine = await this.db.select().from(passkeys).where(eq(passkeys.userId, user.id));
    if (!mine.length) throw new PasskeyError('no_passkeys', 'You have no passkeys.');
    const options = await generateAuthenticationOptions({
      rpID: rp.rpID,
      allowCredentials: mine.map((p) => ({
        id: p.id,
        transports: p.transports as AuthenticatorTransport[],
      })),
      userVerification: 'preferred',
    });
    this.remember(session, { challenge: options.challenge, kind: 'login', userId: user.id });
    return options;
  }

  /** Check a sign-in answer; returns the passkey's name. Throws PasskeyError('invalid'). */
  async login(
    user: User,
    session: string,
    rp: { rpID: string; origin: string },
    response: AuthenticationResponseJSON,
  ): Promise<string> {
    const challenge = this.take(session, 'login', user.id);
    const [p] = await this.db
      .select()
      .from(passkeys)
      .where(and(eq(passkeys.userId, user.id), eq(passkeys.id, response.id)));
    if (!p || !user.totpEnabledAt)
      throw new PasskeyError('invalid', 'That passkey is not registered for this account.');
    let v;
    try {
      v = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge,
        expectedOrigin: rp.origin,
        expectedRPID: rp.rpID,
        credential: {
          id: p.id,
          publicKey: new Uint8Array(Buffer.from(p.publicKey, 'base64url')),
          counter: p.counter,
          transports: p.transports as AuthenticatorTransport[],
        },
        requireUserVerification: false,
      });
    } catch (err) {
      throw new PasskeyError('invalid', `The passkey was not accepted: ${(err as Error).message}`);
    }
    if (!v.verified) throw new PasskeyError('invalid', 'The passkey was not accepted.');
    await this.db
      .update(passkeys)
      .set({ counter: v.authenticationInfo.newCounter, lastUsedAt: new Date(this.now()) })
      .where(eq(passkeys.id, p.id));
    return p.name;
  }
}
