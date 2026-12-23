import { z } from 'zod';

/** The ways to sign in besides a Colony password. The value is stored on sessions and logged. */
export const EXTERNAL_METHODS = ['cloudflare-access', 'ldap', 'radius'] as const;
export type ExternalMethod = (typeof EXTERNAL_METHODS)[number];

/**
 * Why an outside sign-in failed.
 *  - denied:      the other side answered, and the answer was no
 *  - unreachable: no usable answer (down, wrong address, certificate not trusted)
 *  - config:      Colony's own settings for it are wrong or incomplete
 * `message` is for the admin (test button, logs): it never holds a password or secret.
 */
export class ExternalAuthError extends Error {
  constructor(
    readonly code: 'denied' | 'unreachable' | 'config',
    message: string,
  ) {
    super(message);
  }
}

/** Accepts what people paste: "team", "team.cloudflareaccess.com" or the full https address. */
const teamDomain = z
  .string()
  .trim()
  .toLowerCase()
  .transform((v) => v.replace(/^https:\/\//, '').replace(/\/.*$/, ''))
  .transform((v) => (/^[a-z0-9-]+$/.test(v) ? `${v}.cloudflareaccess.com` : v))
  .refine(
    (v) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?\.cloudflareaccess\.com$/.test(v),
    'Use your team domain, like yourteam.cloudflareaccess.com.',
  );

const common = {
  /** Make a viewer for someone the method lets in who has no linked Colony account yet. */
  createViewers: z.boolean().default(false),
};

export const CloudflareAccessConfig = z
  .object({
    teamDomain,
    /** The Access application's Audience (AUD) tag. */
    audience: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[0-9a-f]{64}$/, 'The AUD tag is 64 characters, 0–9 and a–f.'),
    /** The method has its own second factor, so Colony doesn't ask for another. */
    trustMfa: z.boolean().default(false),
    ...common,
  })
  .strict();
export type CloudflareAccessConfig = z.infer<typeof CloudflareAccessConfig>;

export const LdapConfig = z
  .object({
    /** ldaps://host[:636], or ldap://host[:389], which is always upgraded with STARTTLS. */
    url: z
      .string()
      .trim()
      .max(300)
      .regex(
        /^ldaps?:\/\/([a-z0-9._-]+|\[[0-9a-f:]+\])(:\d{1,5})?\/?$/i,
        'Use ldaps://server or ldap://server.',
      )
      .transform((v) => v.replace(/\/$/, '')),
    /** Where to look for people, e.g. "DC=example,DC=lan". */
    baseDn: z.string().trim().min(1).max(500),
    /** The account Colony searches with: a DN, or user@domain for Active Directory. */
    bindDn: z.string().trim().min(1).max(500),
    usernameAttribute: z
      .string()
      .trim()
      .regex(/^[a-zA-Z][a-zA-Z0-9-]{0,63}$/, 'Use an attribute name, like sAMAccountName or uid.')
      .default('sAMAccountName'),
    /** Only members of this group may sign in (its DN). Empty = everyone the search finds. */
    groupDn: z.string().trim().max(500).default(''),
    /** PEM certificate(s) of a private CA, trusted besides the usual ones. */
    caCert: z.string().trim().max(65_536).default(''),
    ...common,
  })
  .strict();
export type LdapConfig = z.infer<typeof LdapConfig>;

export const RadiusConfig = z
  .object({
    host: z
      .string()
      .trim()
      .max(253)
      .regex(/^[a-z0-9._:-]+$/i, 'Use a host name or IP address.'),
    port: z.number().int().min(1).max(65_535).default(1812),
    /** Raise it when people confirm the sign-in on their phone. */
    timeoutSec: z.number().int().min(3).max(60).default(10),
    trustMfa: z.boolean().default(false),
    ...common,
  })
  .strict();
export type RadiusConfig = z.infer<typeof RadiusConfig>;
