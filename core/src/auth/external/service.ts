import { and, asc, eq } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { sessions, signInMethods, userIdentities, users } from '../../db/schema/index.js';
import type { SecretBox } from '../../secrets/secretBox.js';
import type { User } from '../sessions.js';
import { forgetAccessKeys, verifyAccessToken } from './cloudflareAccess.js';
import { ldapSignIn } from './ldap.js';
import { radiusSignIn } from './radius.js';
import {
  CloudflareAccessConfig,
  EXTERNAL_METHODS,
  ExternalAuthError,
  LdapConfig,
  RadiusConfig,
  type ExternalMethod,
} from './types.js';

const SCHEMAS = {
  'cloudflare-access': CloudflareAccessConfig,
  ldap: LdapConfig,
  radius: RadiusConfig,
} as const;
type Configs = {
  'cloudflare-access': CloudflareAccessConfig;
  ldap: LdapConfig;
  radius: RadiusConfig;
};
/** Methods where the person types a user name and password into Colony. */
export type DirectoryMethod = 'ldap' | 'radius';

/** The same cap as Admin → Users. */
const MAX_USERS = 100;
const MAX_IDENTITIES = 500;
const secretAad = (m: ExternalMethod) => `sign-in:${m}`;

type Row = { enabled: boolean; config: unknown; secret: string | null };

export type SaveProblem = 'secret_required';
export class SignInMethodError extends Error {
  constructor(
    readonly code: SaveProblem | 'identity_exists' | 'identity_limit' | 'user_not_found',
    message: string,
  ) {
    super(message);
  }
}

/** Where a secret gets sent: when this changes, the admin must type the secret again. */
function destination(method: ExternalMethod, config: unknown): string {
  const c = config as Partial<LdapConfig & RadiusConfig>;
  if (method === 'ldap') return JSON.stringify([c.url, c.bindDn, c.caCert]);
  if (method === 'radius') return JSON.stringify([c.host, c.port]);
  return '';
}

/**
 * Outside sign-in methods: their settings, and which Colony account each outside person uses.
 * They come on top of Colony passwords, which always keep working: nothing here can lock the
 * admin out. An outside sign-in never changes an account's role.
 */
export class ExternalAuthService {
  constructor(
    private readonly db: Db,
    private readonly secretBox: SecretBox,
  ) {}

  // ---- settings ----------------------------------------------------------------------------

  private async row(method: ExternalMethod): Promise<Row | null> {
    const [r] = await this.db.select().from(signInMethods).where(eq(signInMethods.method, method));
    return r ?? null;
  }

  /** Settings of a method that is on, or null. Settings that no longer validate count as off. */
  async active<M extends ExternalMethod>(
    method: M,
  ): Promise<{ config: Configs[M]; secret: string } | null> {
    const r = await this.row(method);
    if (!r?.enabled) return null;
    const parsed = SCHEMAS[method].safeParse(r.config);
    if (!parsed.success) return null;
    return { config: parsed.data as Configs[M], secret: this.open(method, r.secret) };
  }

  private open(method: ExternalMethod, sealed: string | null): string {
    if (!sealed) return '';
    try {
      return this.secretBox.open(sealed, secretAad(method));
    } catch {
      return ''; // Sealed with another master key: the method says its secret is missing.
    }
  }

  /** For the admin's settings page. Says whether a secret is stored, never what it is. */
  async list() {
    const rows = await this.db.select().from(signInMethods);
    return EXTERNAL_METHODS.map((method) => {
      const r = rows.find((x) => x.method === method);
      return {
        method,
        enabled: r?.enabled ?? false,
        config: (r?.config as Record<string, unknown> | undefined) ?? null,
        hasSecret: Boolean(r?.secret),
      };
    });
  }

  /** The secret to use with new settings: the one given, or the stored one if it still goes there. */
  private async secretFor(
    method: ExternalMethod,
    config: unknown,
    given: string | undefined,
  ): Promise<string> {
    if (method === 'cloudflare-access') return '';
    if (given) return given;
    const r = await this.row(method);
    const stored = this.open(method, r?.secret ?? null);
    if (!r || !stored || destination(method, r.config) !== destination(method, config)) {
      throw new SignInMethodError(
        'secret_required',
        "Enter the password or secret. Colony doesn't send a saved one to a new address.",
      );
    }
    return stored;
  }

  /** Save settings. Turning a method off signs out everyone who came in through it. */
  async save(
    method: ExternalMethod,
    input: { enabled: boolean; config: unknown; secret?: string | undefined },
  ): Promise<void> {
    const config = SCHEMAS[method].parse(input.config);
    const secret = await this.secretFor(method, config, input.secret);
    const values = {
      enabled: input.enabled,
      config,
      secret: secret ? this.secretBox.seal(secret, secretAad(method)) : null,
      updatedAt: new Date(),
    };
    await this.db.transaction(async (tx) => {
      await tx
        .insert(signInMethods)
        .values({ method, ...values })
        .onConflictDoUpdate({ target: signInMethods.method, set: values });
      if (!input.enabled) await tx.delete(sessions).where(eq(sessions.authMethod, method));
    });
    if (method === 'cloudflare-access') forgetAccessKeys();
  }

  /** Try settings before saving them. Resolves with who they let in, if a person was given. */
  async test(
    method: ExternalMethod,
    input: {
      config: unknown;
      secret?: string | undefined;
      person: { username: string; password: string } | null;
      token: string | undefined;
    },
  ): Promise<{ subject: string | null }> {
    const parsed = SCHEMAS[method].parse(input.config);
    if (method === 'cloudflare-access') {
      if (!input.token)
        throw new ExternalAuthError(
          'config',
          "This page wasn't opened through Cloudflare Access, so there is nothing to check. " +
            'Open Colony at its Cloudflare address and test there.',
        );
      return {
        subject: (await verifyAccessToken(parsed as CloudflareAccessConfig, input.token)).email,
      };
    }
    const secret = await this.secretFor(method, parsed, input.secret);
    if (method === 'ldap') {
      const r = await ldapSignIn(parsed as LdapConfig, secret, input.person);
      return { subject: r.username || null };
    }
    if (!input.person)
      throw new ExternalAuthError('config', 'Enter a user name and password to test RADIUS with.');
    return { subject: (await radiusSignIn(parsed as RadiusConfig, secret, input.person)).username };
  }

  // ---- signing in --------------------------------------------------------------------------

  /** Ask a directory about a user name and password. */
  async checkDirectory(
    method: DirectoryMethod,
    person: { username: string; password: string },
  ): Promise<{ subject: string; createViewers: boolean; trustMfa: boolean }> {
    if (method === 'ldap') {
      const a = await this.active('ldap');
      if (!a) throw new ExternalAuthError('config', 'LDAP sign-in is off.');
      const { username } = await ldapSignIn(a.config, a.secret, person);
      return { subject: username, createViewers: a.config.createViewers, trustMfa: false };
    }
    const a = await this.active('radius');
    if (!a) throw new ExternalAuthError('config', 'RADIUS sign-in is off.');
    const { username } = await radiusSignIn(a.config, a.secret, person);
    return {
      subject: username,
      createViewers: a.config.createViewers,
      trustMfa: a.config.trustMfa,
    };
  }

  /** Who a request that came through Cloudflare Access belongs to. Null when that's off. */
  async checkAccess(token: string) {
    const a = await this.active('cloudflare-access');
    if (!a) return null;
    const { email } = await verifyAccessToken(a.config, token);
    return {
      subject: email,
      createViewers: a.config.createViewers,
      trustMfa: a.config.trustMfa,
    };
  }

  /**
   * The Colony account of an outside person: the linked one, or a new viewer when the admin
   * allows that. A Colony account with the same name is never used: whoever controls names in
   * the directory could otherwise become the admin.
   */
  async accountFor(
    method: ExternalMethod,
    subject: string,
    createViewers: boolean,
  ): Promise<{ user: User; created: boolean } | null> {
    const linked = await this.linked(this.db, method, subject);
    if (linked) {
      await this.db
        .update(userIdentities)
        .set({ lastUsedAt: new Date() })
        .where(and(eq(userIdentities.method, method), eq(userIdentities.subject, subject)));
      return { user: linked, created: false };
    }
    if (!createViewers) return null;
    if ((await this.db.$count(users)) >= MAX_USERS) return null;

    const base = accountName(subject);
    for (let n = 1; n <= 20; n++) {
      const username = n === 1 ? base : `${base.slice(0, 29)}-${n}`;
      const made = await this.db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({ username, passwordHash: '', role: 'viewer' })
          .onConflictDoNothing({ target: users.username })
          .returning();
        if (!user) return null;
        const [identity] = await tx
          .insert(userIdentities)
          .values({ method, subject, userId: user.id, lastUsedAt: new Date() })
          .onConflictDoNothing()
          .returning();
        if (identity) return user;
        // The same person signed in twice at once: keep the other request's account.
        await tx.delete(users).where(eq(users.id, user.id));
        return this.linked(tx, method, subject);
      });
      if (made) return { user: made, created: true };
    }
    return null;
  }

  private async linked(q: DbOrTx, method: ExternalMethod, subject: string): Promise<User | null> {
    const [r] = await q
      .select({ user: users })
      .from(userIdentities)
      .innerJoin(users, eq(users.id, userIdentities.userId))
      .where(and(eq(userIdentities.method, method), eq(userIdentities.subject, subject)));
    return r?.user ?? null;
  }

  // ---- links -------------------------------------------------------------------------------

  async identities() {
    const rows = await this.db
      .select({ i: userIdentities, username: users.username })
      .from(userIdentities)
      .innerJoin(users, eq(users.id, userIdentities.userId))
      .orderBy(asc(users.username), asc(userIdentities.method), asc(userIdentities.subject));
    return rows.map(({ i, username }) => ({
      method: i.method as ExternalMethod,
      subject: i.subject,
      userId: i.userId,
      username,
      lastUsedAt: i.lastUsedAt?.toISOString() ?? null,
    }));
  }

  async link(method: ExternalMethod, subject: string, userId: string): Promise<User> {
    if ((await this.db.$count(userIdentities)) >= MAX_IDENTITIES)
      throw new SignInMethodError('identity_limit', `At most ${MAX_IDENTITIES} links.`);
    const [user] = await this.db.select().from(users).where(eq(users.id, userId));
    if (!user) throw new SignInMethodError('user_not_found', 'No such account.');
    const [made] = await this.db
      .insert(userIdentities)
      .values({ method, subject, userId })
      .onConflictDoNothing()
      .returning();
    if (!made)
      throw new SignInMethodError(
        'identity_exists',
        'That person is already linked to an account.',
      );
    return user;
  }

  /** Remove a link and end the sessions that came in through that method. */
  async unlink(method: ExternalMethod, subject: string): Promise<{ userId: string } | null> {
    return this.db.transaction(async (tx) => {
      const [gone] = await tx
        .delete(userIdentities)
        .where(and(eq(userIdentities.method, method), eq(userIdentities.subject, subject)))
        .returning();
      if (!gone) return null;
      await tx
        .delete(sessions)
        .where(and(eq(sessions.userId, gone.userId), eq(sessions.authMethod, method)));
      return { userId: gone.userId };
    });
  }
}

/** A Colony user name out of an e-mail address or directory name (rules in routes/setup.ts). */
export function accountName(subject: string): string {
  const name = subject
    .split('@')[0]!
    .toLowerCase()
    .replace(/^.*\\/, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 32);
  return name.length >= 3 ? name : `user-${name || 'new'}`;
}
