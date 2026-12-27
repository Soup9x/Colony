import type { HttpResponse, Json, Sdk } from '@colony/sdk';

/**
 * One Xbox account: signing in with a code (OAuth device flow, so there's no client secret and
 * no address to come back to), trading Microsoft's token for an Xbox one, and requests with
 * errors people can act on.
 *
 * Microsoft documents the sign-in
 * (https://learn.microsoft.com/entra/identity-platform/v2-oauth2-device-code) but not Xbox's own
 * part for apps like this one. That follows https://github.com/tr4nt0r/python-xbox, which Home
 * Assistant uses.
 */

const LOGIN = 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
const SCOPE = 'XboxLive.signin offline_access';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

/** An error whose message is meant for the person looking at the widget or the page. */
export class XboxError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly reason: '' | 'SIGN_IN' | 'PAUSED' = '',
  ) {
    super(message);
  }
}

export interface Account {
  clientId: string;
  gamertag: string;
  /** When the owner signed in (ISO). */
  connectedAt: string;
  /** Set once Microsoft no longer accepts the sign-in. */
  expired?: boolean;
}

/** A sign-in that waits for the owner to enter the code at Microsoft. */
export interface Pending {
  clientId: string;
  code: string;
  url: string;
  /** ISO. */
  until: string;
}

interface Session {
  xuid: string;
  gamertag: string;
  authorization: string;
  until: number;
}

type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
export const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
export const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function parse(r: HttpResponse): Obj {
  try {
    return obj(JSON.parse(r.body));
  } catch {
    return {};
  }
}

/** Why Xbox doesn't let an account in (XErr). */
const XERR: Record<string, string> = {
  '2148916233':
    'This Microsoft account has no Xbox profile. Sign in once at xbox.com to make one, or use the account you play with.',
  '2148916235': 'Xbox isn’t available in this account’s country.',
  '2148916236': 'Xbox wants this account to confirm its age first. Sign in at xbox.com.',
  '2148916237': 'Xbox wants this account to confirm its age first. Sign in at xbox.com.',
  '2148916238':
    'This is a child account. Xbox only lets it in after an adult adds it to a Microsoft family.',
};

/** What Microsoft's sign-in refuses, in words that say what to change. */
function oauthError(r: HttpResponse): XboxError {
  const p = parse(r);
  const code = str(p.error);
  const said = str(p.error_description).split(/\r?\n/)[0]!;
  if (/AADSTS(7000218|70002)\b/.test(said))
    return new XboxError(
      'Your app doesn’t allow this kind of sign-in yet. In step 1, turn on “Allow public client flows” and save.',
      r.status,
    );
  if (code === 'unauthorized_client' || /AADSTS(700016|9002331|9002346)\b/.test(said))
    return new XboxError(
      'Microsoft doesn’t know this app for personal accounts. Check the ID, and that the app was registered for personal Microsoft accounts. A new app can take a few minutes.',
      r.status,
    );
  return new XboxError(
    r.status >= 500 || !code
      ? `Microsoft has a problem with the sign-in at the moment (HTTP ${r.status}).`
      : `Microsoft refused the sign-in: ${(said || code).slice(0, 300)}`,
    r.status,
  );
}

export class Xbox {
  #session: Session | null = null;
  #renewing: Promise<Session> | null = null;
  /** Raised when the account changes: what is still on its way then belongs to the old one. */
  #generation = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  pending: Pending | null = null;
  /** Why the last sign-in didn't work. */
  problem: string | null = null;
  /** Xbox asked for a break until then. */
  pausedUntil = 0;

  constructor(
    private readonly on: {
      connected(sdk: Sdk): Promise<void>;
      /** Runs once, when Microsoft no longer accepts the sign-in. */
      expired(sdk: Sdk): Promise<void>;
    },
  ) {}

  async account(sdk: Sdk): Promise<Account | null> {
    return (await sdk.kv.get<Account>('account')) ?? null;
  }

  /** Stop waiting for a code. An account that is connected stays. */
  stop() {
    clearTimeout(this.#timer);
    this.pending = null;
    this.problem = null;
  }

  // ── Signing in ─────────────────────────────────────────────────────────────────────────

  /** Ask for a code, then keep asking in the background whether the owner has entered it. */
  async begin(sdk: Sdk, clientId: string): Promise<Pending> {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(clientId))
      throw new XboxError(
        'That isn’t an application ID. It looks like 00000000-0000-0000-0000-000000000000; copy “Application (client) ID” from your app’s overview.',
      );
    this.stop();
    const r = await this.#login(sdk, 'devicecode', { client_id: clientId, scope: SCOPE });
    const p = parse(r);
    const [device, code, url] = [str(p.device_code), str(p.user_code), str(p.verification_uri)];
    if (!r.ok || !device || !code || !url.startsWith('https://')) throw oauthError(r);
    const seconds = Number(p.expires_in) || 900;
    const pending: Pending = {
      clientId,
      code,
      url,
      until: new Date(Date.now() + seconds * 1000).toISOString(),
    };
    // Two clicks at once: the last code is the one that counts.
    clearTimeout(this.#timer);
    this.pending = pending;
    this.#wait(sdk, pending, device, Math.max(Number(p.interval) || 5, 1));
    return pending;
  }

  #wait(sdk: Sdk, pending: Pending, device: string, seconds: number) {
    this.#timer = setTimeout(() => void this.#ask(sdk, pending, device, seconds), seconds * 1000);
  }

  async #ask(sdk: Sdk, pending: Pending, device: string, seconds: number) {
    const over = () => this.pending !== pending;
    try {
      if (Date.now() >= Date.parse(pending.until))
        throw new XboxError('The code ran out before it was used. Get a new one.');
      let r: HttpResponse;
      try {
        r = await this.#login(sdk, 'token', {
          grant_type: DEVICE_GRANT,
          client_id: pending.clientId,
          device_code: device,
        });
      } catch {
        // No connection for a moment: the code is still good.
        if (!over()) this.#wait(sdk, pending, device, seconds);
        return;
      }
      if (over()) return;
      const p = parse(r);
      const refresh = str(p.refresh_token);
      if (r.ok && p.access_token && refresh) {
        const session = await this.#enter(sdk, str(p.access_token));
        if (over()) return;
        await this.#connect(sdk, pending.clientId, refresh, session);
        this.stop();
        await this.on.connected(sdk);
        return;
      }
      switch (str(p.error)) {
        case 'authorization_pending':
          return this.#wait(sdk, pending, device, seconds);
        case 'slow_down':
          return this.#wait(sdk, pending, device, seconds + 5);
        case 'authorization_declined':
        case 'access_denied':
          throw new XboxError('The sign-in was declined on Microsoft’s page.');
        case 'expired_token':
          throw new XboxError('The code ran out before it was used. Get a new one.');
      }
      if (r.status >= 500 || r.status === 429) return this.#wait(sdk, pending, device, seconds + 5);
      throw oauthError(r);
    } catch (err) {
      if (over()) return;
      this.pending = null;
      this.problem = err instanceof XboxError ? err.message : 'The sign-in failed. Try again.';
      if (!(err instanceof XboxError))
        sdk.log.warn('Xbox sign-in failed', {
          error: err instanceof Error ? err.message : String(err),
        });
    }
  }

  async #connect(sdk: Sdk, clientId: string, refresh: string, session: Session) {
    this.#generation++;
    this.#session = session;
    this.#renewing = null;
    this.pausedUntil = 0;
    await sdk.secrets.set('refresh', refresh);
    const account: Account = {
      clientId,
      gamertag: session.gamertag,
      connectedAt: new Date().toISOString(),
    };
    await sdk.kv.set('account', account as unknown as Json);
  }

  async forget(sdk: Sdk): Promise<void> {
    this.stop();
    this.#generation++;
    this.#session = null;
    this.#renewing = null;
    this.pausedUntil = 0;
    await sdk.secrets.delete('refresh');
    await sdk.kv.delete('account');
  }

  #login(sdk: Sdk, path: string, body: Record<string, string>): Promise<HttpResponse> {
    return sdk.http.fetch(`${LOGIN}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body).toString(),
    });
  }

  // ── Staying signed in ──────────────────────────────────────────────────────────────────

  /** Microsoft's token → Xbox's user token → the one its services accept, for about 16 hours. */
  async #enter(sdk: Sdk, accessToken: string): Promise<Session> {
    const ask = (url: string, relyingParty: string, properties: Json) =>
      sdk.http.fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'x-xbl-contract-version': '1',
        },
        body: JSON.stringify({
          RelyingParty: relyingParty,
          TokenType: 'JWT',
          Properties: properties,
        }),
      });
    const refused = (r: HttpResponse) => {
      const why = XERR[String(parse(r).XErr)];
      return new XboxError(
        why ??
          (r.status >= 500 || r.status === 429
            ? `Xbox has a problem with the sign-in at the moment (HTTP ${r.status}).`
            : `Xbox refused the sign-in (HTTP ${r.status}).`),
        r.status,
      );
    };
    const user = await ask(
      'https://user.auth.xboxlive.com/user/authenticate',
      'http://auth.xboxlive.com',
      { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: `d=${accessToken}` },
    );
    const userToken = str(parse(user).Token);
    if (!user.ok || !userToken) throw refused(user);
    const xsts = await ask('https://xsts.auth.xboxlive.com/xsts/authorize', 'http://xboxlive.com', {
      UserTokens: [userToken],
      SandboxId: 'RETAIL',
    });
    const p = parse(xsts);
    const who = arr(obj(p.DisplayClaims).xui)[0] ?? {};
    const [token, hash, xuid] = [str(p.Token), str(who.uhs), str(who.xid)];
    if (!xsts.ok || !token || !hash || !xuid) throw refused(xsts);
    const until = Date.parse(str(p.NotAfter));
    return {
      xuid,
      gamertag: str(who.gtg) || 'Xbox',
      authorization: `XBL3.0 x=${hash};${token}`,
      until: Number.isFinite(until) ? until : Date.now() + 3_600_000,
    };
  }

  /** A new sign-in ends after 90 days without use: this uses it, whether a board is open or not. */
  async keepAlive(sdk: Sdk): Promise<void> {
    const account = await this.account(sdk);
    if (account && !account.expired) await this.#renewed(sdk);
  }

  async #access(sdk: Sdk): Promise<Session> {
    if (this.#session && this.#session.until - 5 * 60_000 > Date.now()) return this.#session;
    return this.#renewed(sdk);
  }

  /** One at a time: Microsoft gives a new refresh token with each. */
  async #renewed(sdk: Sdk): Promise<Session> {
    const run = (this.#renewing ??= this.#renew(sdk));
    try {
      return await run;
    } finally {
      if (this.#renewing === run) this.#renewing = null;
    }
  }

  async #renew(sdk: Sdk): Promise<Session> {
    const generation = this.#generation;
    const account = await this.account(sdk);
    const refresh = await sdk.secrets.get('refresh');
    if (!account || account.expired || !refresh)
      throw new XboxError('Sign in to Xbox again.', 401, 'SIGN_IN');
    const r = await this.#login(sdk, 'token', {
      grant_type: 'refresh_token',
      client_id: account.clientId,
      refresh_token: refresh,
      scope: SCOPE,
    });
    const changed = () => generation !== this.#generation;
    if (changed()) return this.#access(sdk);
    const p = parse(r);
    if (p.error === 'invalid_grant' || p.error === 'interaction_required') {
      await sdk.kv.set('account', { ...account, expired: true } as unknown as Json);
      await sdk.secrets.delete('refresh');
      this.#session = null;
      await this.on.expired(sdk);
      throw new XboxError('Sign in to Xbox again.', 401, 'SIGN_IN');
    }
    if (!r.ok || !p.access_token) throw oauthError(r);
    if (str(p.refresh_token) && p.refresh_token !== refresh)
      await sdk.secrets.set('refresh', str(p.refresh_token));
    const session = await this.#enter(sdk, str(p.access_token));
    if (changed()) return this.#access(sdk);
    this.#session = session;
    return session;
  }

  // ── Requests ───────────────────────────────────────────────────────────────────────────

  /** Whose account it is. */
  async who(sdk: Sdk): Promise<{ xuid: string; gamertag: string }> {
    const { xuid, gamertag } = await this.#access(sdk);
    return { xuid, gamertag };
  }

  /** One GET, or a POST of `body`. `url` may need the account's own ID. */
  async get(
    sdk: Sdk,
    url: string | ((xuid: string) => string),
    version: string,
    body?: Json,
  ): Promise<Obj> {
    if (this.pausedUntil > Date.now()) throw this.#pause();
    const send = (s: Session) =>
      sdk.http.fetch(typeof url === 'string' ? url : url(s.xuid), {
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          authorization: s.authorization,
          accept: 'application/json',
          'accept-language': 'en-US',
          'x-xbl-contract-version': version,
        },
        timeoutMs: 15_000,
      });
    const session = await this.#access(sdk);
    let r = await send(session);
    if (r.status === 401) {
      if (this.#session === session) this.#session = null;
      r = await send(await this.#access(sdk));
    }
    if (r.status === 429) {
      const wait = Number(r.headers['retry-after']);
      this.pausedUntil = Date.now() + (Number.isFinite(wait) && wait > 0 ? wait : 60) * 1000;
      throw this.#pause();
    }
    if (!r.ok)
      throw new XboxError(
        r.status >= 500
          ? `Xbox has a problem at the moment (HTTP ${r.status}).`
          : `Xbox answered HTTP ${r.status}.`,
        r.status,
      );
    return parse(r);
  }

  #pause() {
    return new XboxError('Xbox asked Colony to slow down for a moment.', 429, 'PAUSED');
  }
}
