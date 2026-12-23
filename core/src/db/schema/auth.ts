import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  primaryKey,
  serial,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { core } from './core.js';

const ts = (name: string) => timestamp(name, { withTimezone: true });

/**
 * Local accounts: admins, plus viewers who change only the boards they were given
 * (board_access). There is always at least one admin (server/routes/users.ts, SPEC: Access).
 */
export const users = core.table(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** Stored lowercase; unique. */
    username: text('username').notNull().unique(),
    /** Argon2id PHC string; empty = no Colony password (made by an outside sign-in). */
    passwordHash: text('password_hash').notNull(),
    role: text('role', { enum: ['admin', 'viewer'] }).notNull(),
    /** Set by `colony reset-admin`: the next sign-in must choose a new password. */
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    /** TOTP secret sealed with SecretBox (aad "user:<id>:totp"). Present during enrollment too. */
    totpSecret: text('totp_secret'),
    totpEnabledAt: ts('totp_enabled_at'),
    /** Last accepted TOTP time step, to stop the same code being replayed. */
    totpLastStep: integer('totp_last_step'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    lastLoginAt: ts('last_login_at'),
  },
  (t) => [check('users_role', sql`${t.role} in ('admin', 'viewer')`)],
);

/** One-time 2FA backup codes (SHA-256 hashed). */
export const backupCodes = core.table(
  'backup_codes',
  {
    id: serial('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: ts('used_at'),
  },
  (t) => [index('backup_codes_user').on(t.userId)],
);

/** Browser sessions. The cookie holds a random id; only its SHA-256 is stored. */
export const sessions = core.table(
  'sessions',
  {
    idHash: text('id_hash').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    csrfToken: text('csrf_token').notNull(),
    /** False until the second factor is verified for users with 2FA on. */
    mfaPassed: boolean('mfa_passed').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    ip: text('ip'),
    userAgent: text('user_agent'),
    /** How it was signed in: 'password', or an outside method (auth/external/types.ts). */
    authMethod: text('auth_method').notNull().default('password'),
    /** The outside method did its own second factor, and the admin chose to accept that. */
    mfaTrusted: boolean('mfa_trusted').notNull().default(false),
  },
  (t) => [index('sessions_user').on(t.userId), index('sessions_expires').on(t.expiresAt)],
);

/**
 * Passkeys (WebAuthn), a second factor next to TOTP: a user with 2FA on can confirm sign-in
 * with one instead of typing a code. Removed whenever TOTP is turned off or reset.
 */
export const passkeys = core.table(
  'passkeys',
  {
    /** The credential id (base64url), unique across the authenticator's credentials. */
    id: text('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** COSE public key, base64url. */
    publicKey: text('public_key').notNull(),
    counter: integer('counter').notNull().default(0),
    transports: text('transports').array().notNull().default([]),
    backedUp: boolean('backed_up').notNull().default(false),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
  },
  (t) => [index('passkeys_user').on(t.userId)],
);

/** Settings of the outside sign-in methods (Cloudflare Access, LDAP, RADIUS). One row each. */
export const signInMethods = core.table('sign_in_methods', {
  method: text('method').primaryKey(),
  enabled: boolean('enabled').notNull().default(false),
  config: jsonb('config').notNull(),
  /** Service account password or shared secret, sealed (aad "sign-in:<method>"). */
  secret: text('secret'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Which Colony account an outside person signs in to. Never matched by name alone. */
export const userIdentities = core.table(
  'user_identities',
  {
    method: text('method').notNull(),
    /** The person as the method names them, lowercase: an e-mail address or a user name. */
    subject: text('subject').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
  },
  (t) => [
    primaryKey({ columns: [t.method, t.subject] }),
    index('user_identities_user').on(t.userId),
  ],
);
