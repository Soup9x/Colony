import {
  AndFilter,
  Client,
  EqualityFilter,
  ExtensibleFilter,
  InvalidCredentialsError,
  ResultCodeError,
  SizeLimitExceededError,
  type Filter,
} from 'ldapts';
import { trustedWith } from '../../modules/http.js';
import { ExternalAuthError, type LdapConfig } from './types.js';

const TIMEOUT_MS = 8_000;
/** Active Directory's "member of, also through nested groups" matching rule. */
const IN_CHAIN = '1.2.840.113556.1.4.1941';

/** What the search asks for. Built from filter objects, so a user name can't change its shape. */
export function personFilter(config: LdapConfig, username: string): Filter {
  const filters: Filter[] = [
    new EqualityFilter({ attribute: config.usernameAttribute, value: username }),
  ];
  if (config.groupDn) {
    filters.push(
      config.usernameAttribute.toLowerCase() === 'samaccountname'
        ? new ExtensibleFilter({ rule: IN_CHAIN, matchType: 'memberOf', value: config.groupDn })
        : new EqualityFilter({ attribute: 'memberOf', value: config.groupDn }),
    );
  }
  return new AndFilter({ filters });
}

function readable(err: unknown, config: LdapConfig): ExternalAuthError {
  if (err instanceof ExternalAuthError) return err;
  if (err instanceof ResultCodeError)
    return new ExternalAuthError('config', `The directory answered: ${err.message.slice(0, 300)}`);
  const e = err as NodeJS.ErrnoException;
  const code = e?.code ?? '';
  if (/CERT|SELF_SIGNED|UNABLE_TO|ERR_TLS|SSL/.test(code)) {
    return new ExternalAuthError(
      'unreachable',
      `The directory's certificate isn't trusted (${code}). Paste the certificate of the CA that ` +
        'issued it, and use the server name that is in the certificate.',
    );
  }
  return new ExternalAuthError(
    'unreachable',
    `No connection to ${config.url}${code ? ` (${code})` : ''}. ` +
      'Check the address, and that the server offers LDAPS or STARTTLS.',
  );
}

/**
 * Check a user name and password against the directory: find the one entry as the service
 * account, then sign in as that entry. Always over TLS with the certificate checked, since
 * the password travels to the directory. Returns the name as the directory spells it.
 * Without `username`, only the connection and the service account are checked.
 */
export async function ldapSignIn(
  config: LdapConfig,
  bindPassword: string,
  person: { username: string; password: string } | null,
): Promise<{ username: string }> {
  // A bind with an empty password "succeeds" as anonymous (RFC 4513 §5.1.2).
  if (!bindPassword)
    throw new ExternalAuthError('config', "The service account's password is missing.");
  if (person && !person.password) throw new ExternalAuthError('denied', 'No password given.');

  let tls: { ca?: string[] };
  try {
    tls = config.caCert ? { ca: trustedWith(config.caCert) } : {};
  } catch {
    throw new ExternalAuthError('config', "The CA certificate can't be read. Paste it as PEM.");
  }
  const secure = config.url.toLowerCase().startsWith('ldaps://');
  const client = new Client({
    url: config.url,
    timeout: TIMEOUT_MS,
    connectTimeout: TIMEOUT_MS,
    // Only for ldaps://: the client takes them as "speak TLS from the first byte".
    ...(secure ? { tlsOptions: tls } : {}),
    strictDN: false, // Active Directory also takes user@domain
  });
  try {
    if (!secure) await client.startTLS(tls);
    try {
      await client.bind(config.bindDn, bindPassword);
    } catch (err) {
      if (err instanceof InvalidCredentialsError)
        throw new ExternalAuthError(
          'config',
          "The directory refused the service account's name or password.",
        );
      throw err;
    }
    if (!person) {
      // Also proves the base DN exists.
      await client.search(config.baseDn, { scope: 'base', attributes: ['1.1'] });
      return { username: '' };
    }

    const { searchEntries } = await client
      .search(config.baseDn, {
        scope: 'sub',
        filter: personFilter(config, person.username),
        attributes: [config.usernameAttribute],
        sizeLimit: 2,
      })
      .catch((err: unknown) => {
        if (err instanceof SizeLimitExceededError)
          throw new ExternalAuthError('config', 'More than one entry has that user name.');
        throw err;
      });
    if (searchEntries.length > 1)
      throw new ExternalAuthError('config', 'More than one entry has that user name.');
    const entry = searchEntries[0];
    if (!entry)
      throw new ExternalAuthError(
        'denied',
        config.groupDn
          ? 'No such user under the base DN, or not in the group.'
          : 'No such user under the base DN.',
      );
    try {
      await client.bind(entry.dn, person.password);
    } catch (err) {
      if (err instanceof InvalidCredentialsError)
        throw new ExternalAuthError('denied', 'The directory refused the password.');
      throw err;
    }
    const key = Object.keys(entry).find(
      (k) => k.toLowerCase() === config.usernameAttribute.toLowerCase(),
    );
    const value = key ? entry[key] : undefined;
    const name = Array.isArray(value) ? value[0] : value;
    return { username: (name ? String(name) : person.username).trim().toLowerCase() };
  } catch (err) {
    throw readable(err, config);
  } finally {
    await client.unbind().catch(() => {});
  }
}
