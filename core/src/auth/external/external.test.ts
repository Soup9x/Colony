import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { exportJWK, SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSelfSigned } from '../../agents/cert.js';
import { fakeLdap, fakeRadius, type RadiusBehavior } from '../../test/directory.js';
import { forgetAccessKeys, verifyAccessToken } from './cloudflareAccess.js';
import { ldapSignIn, personFilter } from './ldap.js';
import { radiusSignIn } from './radius.js';
import { accountName } from './service.js';
import { CloudflareAccessConfig, LdapConfig, RadiusConfig } from './types.js';

const AUD = 'a'.repeat(64);
const ISS = 'https://team.cloudflareaccess.com';

describe('Cloudflare Access tokens', () => {
  const ours = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const config = { teamDomain: 'team.cloudflareaccess.com', audience: AUD };

  const token = (
    claims: Record<string, unknown> = {},
    opts: { key?: KeyObject; iss?: string; aud?: string; exp?: string } = {},
  ) =>
    new SignJWT({ type: 'app', email: 'Nolan@Example.com', ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(opts.iss ?? ISS)
      .setAudience([opts.aud ?? AUD])
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? '1h')
      .sign(opts.key ?? ours.privateKey);

  const serveKeys = async () => {
    const jwk = { ...(await exportJWK(ours.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
    const fetch = vi.fn(async (_url: string) => Response.json({ keys: [jwk] }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  };
  afterEach(() => {
    vi.unstubAllGlobals();
    forgetAccessKeys();
  });

  it("reads the e-mail from a token signed by the team, with the team's own keys", async () => {
    const fetch = await serveKeys();
    expect(await verifyAccessToken(config, await token())).toEqual({ email: 'nolan@example.com' });
    expect(String(fetch.mock.calls[0]![0])).toBe(`${ISS}/cdn-cgi/access/certs`);
  });

  it('refuses every other token', async () => {
    await serveKeys();
    const bad = {
      'signed by someone else': await token({}, { key: other.privateKey }),
      'for another application': await token({}, { aud: 'b'.repeat(64) }),
      'from another team': await token({}, { iss: 'https://evil.cloudflareaccess.com' }),
      expired: await token({}, { exp: '-5m' }),
      'a service token': await token({ email: undefined, common_name: 'x.access', sub: '' }),
      'the team-wide session': await token({ type: 'org' }),
      'not a token': 'nolan@example.com',
      unsigned: `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(
        JSON.stringify({ iss: ISS, aud: [AUD], email: 'nolan@example.com', type: 'app' }),
      ).toString('base64url')}.`,
    };
    for (const [what, t] of Object.entries(bad))
      await expect(verifyAccessToken(config, t), what).rejects.toMatchObject({ code: 'denied' });
  });

  it('says so when the keys cannot be fetched', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    await expect(verifyAccessToken(config, await token())).rejects.toMatchObject({
      code: 'unreachable',
    });
  });

  it('takes the team domain the way people paste it, and nothing outside Cloudflare', () => {
    const parse = (teamDomain: string) =>
      CloudflareAccessConfig.safeParse({ teamDomain, audience: AUD }).data?.teamDomain;
    expect(parse('Team')).toBe('team.cloudflareaccess.com');
    expect(parse('https://team.cloudflareaccess.com/cdn-cgi/access/certs')).toBe(
      'team.cloudflareaccess.com',
    );
    expect(parse('team.cloudflareaccess.com.evil.example')).toBeUndefined();
    expect(parse('evil.example')).toBeUndefined();
  });
});

describe('RADIUS', () => {
  const open: { close: () => Promise<void> }[] = [];
  afterEach(async () => {
    for (const s of open.splice(0)) await s.close();
  });
  const setup = async (behavior: RadiusBehavior = {}, timeoutSec = 3) => {
    const server = await fakeRadius({ nolan: 'a long pass phrase of 30 chars' }, behavior);
    open.push(server);
    const config = RadiusConfig.parse({ host: '127.0.0.1', port: server.port, timeoutSec });
    return (username: string, password: string) =>
      radiusSignIn(config, 'radius-secret', { username, password });
  };

  it('accepts the right password and refuses a wrong one', async () => {
    const signIn = await setup();
    expect(await signIn('nolan', 'a long pass phrase of 30 chars')).toEqual({ username: 'nolan' });
    await expect(signIn('nolan', 'wrong')).rejects.toMatchObject({ code: 'denied' });
    await expect(signIn('nobody', 'x')).rejects.toMatchObject({ code: 'denied' });
  });

  it('refuses an "accept" that is not signed (BlastRADIUS)', async () => {
    const signIn = await setup({ unsigned: true, code: 2 });
    await expect(signIn('nolan', 'x')).rejects.toMatchObject({
      code: 'unreachable',
      message: expect.stringContaining('Message-Authenticator'),
    });
  });

  it('gets no answer with a wrong secret, and refuses a challenge', async () => {
    const [silent, challenge] = await Promise.all([
      setup({ secret: 'another' }),
      setup({ code: 11 }),
    ]);
    await Promise.all([
      expect(silent('nolan', 'x')).rejects.toMatchObject({ code: 'unreachable' }),
      expect(challenge('nolan', 'x')).rejects.toMatchObject({ code: 'denied' }),
    ]);
  });
});

describe('LDAP', () => {
  const tls = createSelfSigned(new Date(), { dnsNames: ['localhost'] });
  const entries = {
    'CN=svc,DC=home': { password: 'service' },
    'CN=Nolan,DC=home': { password: 'right', username: 'Nolan' },
  };
  let server: Awaited<ReturnType<typeof fakeLdap>> | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });
  const setup = async (over: Record<string, unknown> = {}) => {
    server = await fakeLdap(tls, entries);
    return LdapConfig.parse({
      url: `ldaps://localhost:${server.port}`,
      baseDn: 'DC=home',
      bindDn: 'CN=svc,DC=home',
      caCert: tls.cert,
      ...over,
    });
  };

  it('signs in as the entry the search finds', async () => {
    const config = await setup();
    const signIn = (username: string, password: string) =>
      ldapSignIn(config, 'service', { username, password });
    expect(await signIn('nolan', 'right')).toEqual({ username: 'nolan' });
    await expect(signIn('nolan', 'wrong')).rejects.toMatchObject({ code: 'denied' });
    await expect(signIn('nobody', 'right')).rejects.toMatchObject({ code: 'denied' });
    // An empty password would be an anonymous bind, which servers answer with "success".
    await expect(signIn('nolan', '')).rejects.toMatchObject({ code: 'denied' });
  });

  it('upgrades ldap:// with STARTTLS before any password is sent', async () => {
    server = await fakeLdap(tls, entries, { startTls: true });
    const config = {
      url: `ldap://localhost:${server.port}`,
      baseDn: 'DC=home',
      bindDn: 'CN=svc,DC=home',
    };
    const person = { username: 'nolan', password: 'right' };
    const trusted = LdapConfig.parse({ ...config, caCert: tls.cert });
    expect(await ldapSignIn(trusted, 'service', person)).toEqual({ username: 'nolan' });
    await expect(ldapSignIn(LdapConfig.parse(config), 'service', person)).rejects.toMatchObject({
      message: expect.stringContaining('certificate'),
    });
  });

  it("refuses a trusted certificate that is for another server's name", async () => {
    const other = createSelfSigned(new Date(), { dnsNames: ['other.example'] });
    const person = { username: 'nolan', password: 'right' };
    for (const startTls of [false, true]) {
      const s = await fakeLdap(other, entries, { startTls });
      const config = LdapConfig.parse({
        url: `${startTls ? 'ldap' : 'ldaps'}://localhost:${s.port}`,
        baseDn: 'DC=home',
        bindDn: 'CN=svc,DC=home',
        caCert: other.cert,
      });
      await expect(ldapSignIn(config, 'service', person), config.url).rejects.toMatchObject({
        message: expect.stringContaining('ERR_TLS_CERT_ALTNAME_INVALID'),
      });
      await s.close();
    }
  });

  it('tells a wrong service account from a wrong password', async () => {
    const config = await setup();
    await expect(
      ldapSignIn(config, 'nope', { username: 'nolan', password: 'right' }),
    ).rejects.toMatchObject({ code: 'config' });
  });

  it("sends nothing to a server whose certificate isn't trusted", async () => {
    const config = await setup({ caCert: '' });
    await expect(
      ldapSignIn(config, 'service', { username: 'nolan', password: 'right' }),
    ).rejects.toMatchObject({
      code: 'unreachable',
      message: expect.stringContaining('certificate'),
    });
  });

  it("escapes the user name, so it can't change the search", () => {
    const config = LdapConfig.parse({ url: 'ldaps://dc', baseDn: 'DC=home', bindDn: 'x' });
    expect(personFilter(config, '*)(objectClass=*').toString()).toBe(
      '(&(sAMAccountName=\\2a\\29\\28objectClass=\\2a))',
    );
    expect(LdapConfig.safeParse({ ...config, url: 'http://dc' }).success).toBe(false);
  });
});

it('makes a valid Colony user name out of an outside one', () => {
  expect(accountName('nolan.r@example.com')).toBe('nolan.r');
  expect(accountName('HOME\\Nolan')).toBe('nolan');
  expect(accountName('jö')).toMatch(/^[a-z0-9][a-z0-9._-]{2,31}$/);
  expect(accountName('++')).toMatch(/^[a-z0-9][a-z0-9._-]{2,31}$/);
});
