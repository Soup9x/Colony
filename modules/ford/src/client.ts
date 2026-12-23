import { randomBytes } from 'node:crypto';
import type { HttpResponse, Json, Sdk } from '@colony/sdk';

/**
 * FordConnect Query, Ford's read-only service for owners who want their own car's data. The
 * owner registers a free app at Ford and approves it for one car. There is nothing in it that
 * can control a car. https://developer.ford.com/apis/fordconnect-query
 *
 * Ford shows its documentation only after signing in; the addresses and the sign-in here follow
 * what marq24/ha-fordconnect-query and darkrain-nl/aiofordconnect use against real cars.
 */

const HOST = 'https://api.vehicle.ford.com';
const AUTHORIZE = `${HOST}/fcon-public/v1/auth/init`;
const TOKEN = `${HOST}/dah2vb2cprod.onmicrosoft.com/oauth2/v2.0/token?p=B2C_1A_FCON_AUTHORIZE`;
const API = `${HOST}/fcon-query/v1`;

/** Ford ends an approval a year after the owner signed in. */
export const SIGN_IN_MS = 365 * 86_400_000;
const PENDING_MS = 30 * 60_000;
const TIMEOUT_MS = 20_000;

/** An error whose message is meant for the person looking at the widget. */
export class FordError extends Error {
  constructor(
    message: string,
    /** `refused`: Ford doesn't take the sign-in. `slow`: Colony has to wait. */
    readonly kind: 'refused' | 'slow' | 'other' = 'other',
  ) {
    super(message);
  }
}

export interface Account {
  clientId: string;
  /** When Ford ends the approval (ISO). */
  until: string;
  /** Since when Ford refuses to renew the sign-in (ISO). Ford's outages look like that too. */
  refusedSince?: string;
}

interface Pending {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  state: string;
  at: number;
}

interface Tokens {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number | string;
}

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

function parse(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** https anywhere, or http on this computer itself: what Ford accepts. */
export function redirectOk(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === 'localhost');
  } catch {
    return false;
  }
}

/** When the owner last signed in at Ford, which the year counts from. */
function signedInAt(idToken: string | undefined): number {
  const claims = parse(Buffer.from(idToken?.split('.')[1] ?? '', 'base64url').toString());
  const at = Number(claims?.auth_time) * 1000;
  return at > 0 && at <= Date.now() ? at : Date.now();
}

/** Ford's own words, short: the rest of its messages are ids for its support. */
function reason(r: HttpResponse): string {
  const p = parse(r.body);
  const said = p?.error_description ?? p?.message ?? p?.error;
  return typeof said === 'string' && said.trim()
    ? said.trim().split(/\r?\n/)[0]!.slice(0, 200)
    : `HTTP ${r.status}`;
}

export class Ford {
  #token: { value: string; until: number } | null = null;
  /** Ford asked for a break until then. */
  #pausedUntil = 0;

  async account(sdk: Sdk): Promise<Account | null> {
    return (await sdk.kv.get<Account>('account')) ?? null;
  }

  // ---- signing in ----------------------------------------------------------------------------

  /** The address where the owner approves Colony. No secret given: the stored one is used. */
  async begin(sdk: Sdk, clientId: string, secret: string, redirectUri: string): Promise<string> {
    const account = await this.account(sdk);
    const clientSecret =
      secret || (account?.clientId === clientId ? await sdk.secrets.get('client') : null);
    if (!clientId || !clientSecret)
      throw new FordError('Enter both the Client ID and the Client Secret of your app at Ford.');
    if (!redirectOk(redirectUri))
      throw new FordError('Ford only returns to https addresses or http://localhost.');
    const pending: Pending = {
      clientId,
      clientSecret,
      redirectUri,
      // Ford takes at most 16 characters.
      state: randomBytes(8).toString('hex'),
      at: Date.now(),
    };
    await sdk.secrets.set('pending', JSON.stringify(pending));
    return `${AUTHORIZE}?${form({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      state: pending.state,
    })}`;
  }

  async finish(sdk: Sdk, code: string, state: string): Promise<void> {
    const raw = await sdk.secrets.get('pending');
    const pending = raw ? (JSON.parse(raw) as Pending) : null;
    if (!pending || Date.now() - pending.at > PENDING_MS)
      throw new FordError('This sign-in took too long or was already used. Start it again.');
    if (state !== pending.state)
      throw new FordError('That address is from another sign-in. Use the one you just got.');
    const r = await this.#tokenCall(sdk, {
      grant_type: 'authorization_code',
      client_id: pending.clientId,
      client_secret: pending.clientSecret,
      code,
      redirect_uri: pending.redirectUri,
    });
    await sdk.secrets.delete('pending');
    const tokens = parse(r.body) as Tokens | null;
    if (!r.ok || !tokens?.access_token || !tokens.refresh_token)
      throw new FordError(
        `Ford approved the car but refused the sign-in: ${reason(r)}. Check the Client Secret. A new app at Ford can take a few hours before it works.`,
      );
    this.#keep(tokens);
    await sdk.secrets.set('client', pending.clientSecret);
    await sdk.secrets.set('refresh', tokens.refresh_token);
    const account: Account = {
      clientId: pending.clientId,
      until: new Date(signedInAt(tokens.id_token) + SIGN_IN_MS).toISOString(),
    };
    await sdk.kv.set('account', account as unknown as Json);
  }

  async forget(sdk: Sdk): Promise<void> {
    this.#token = null;
    this.#pausedUntil = 0;
    for (const name of ['refresh', 'client', 'pending']) await sdk.secrets.delete(name);
    await sdk.kv.delete('account');
  }

  #tokenCall(sdk: Sdk, body: Record<string, string>): Promise<HttpResponse> {
    return sdk.http.fetch(TOKEN, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form(body),
      timeoutMs: TIMEOUT_MS,
    });
  }

  #keep(tokens: Tokens) {
    // Without a length from Ford, assume a short one.
    const seconds = Number(tokens.expires_in) || 600;
    this.#token = { value: tokens.access_token!, until: Date.now() + seconds * 1000 };
  }

  async #access(sdk: Sdk): Promise<string> {
    if (this.#token && this.#token.until - 60_000 > Date.now()) return this.#token.value;
    const account = await this.account(sdk);
    const refresh = await sdk.secrets.get('refresh');
    const clientSecret = await sdk.secrets.get('client');
    if (!account || !refresh || !clientSecret)
      throw new FordError('Sign in to Ford again.', 'refused');
    const r = await this.#tokenCall(sdk, {
      grant_type: 'refresh_token',
      client_id: account.clientId,
      client_secret: clientSecret,
      refresh_token: refresh,
    });
    const tokens = parse(r.body) as Tokens | null;
    if (r.status >= 400 && r.status < 500 && r.status !== 429) {
      if (!account.refusedSince)
        await sdk.kv.set('account', {
          ...account,
          refusedSince: new Date().toISOString(),
        } as unknown as Json);
      throw new FordError(`Ford didn't renew the sign-in: ${reason(r)}`, 'refused');
    }
    if (!r.ok || !tokens?.access_token)
      throw new FordError(`Ford has a problem at the moment (${reason(r)}).`);
    // Ford may replace the refresh token with each renewal: keep the new one first.
    if (tokens.refresh_token && tokens.refresh_token !== refresh)
      await sdk.secrets.set('refresh', tokens.refresh_token);
    if (account.refusedSince)
      await sdk.kv.set('account', {
        clientId: account.clientId,
        until: account.until,
      } as unknown as Json);
    this.#keep(tokens);
    return this.#token!.value;
  }

  // ---- reading -------------------------------------------------------------------------------

  async get(sdk: Sdk, path: 'telemetry' | 'garage'): Promise<unknown> {
    if (this.#pausedUntil > Date.now())
      throw new FordError('Ford asked Colony to slow down for a moment.', 'slow');
    let r = await this.#send(sdk, path);
    if (r.status === 401) {
      this.#token = null;
      r = await this.#send(sdk, path);
    }
    if (r.status === 429) {
      const wait = Number(r.headers['retry-after']);
      this.#pausedUntil = Date.now() + (wait > 0 ? wait : 300) * 1000;
      throw new FordError('Ford asked Colony to slow down for a moment.', 'slow');
    }
    if (r.status >= 500) throw new FordError(`Ford has a problem at the moment (${reason(r)}).`);
    if (!r.ok) throw new FordError(`Ford said: ${reason(r)}`);
    return parse(r.body);
  }

  async #send(sdk: Sdk, path: string) {
    return sdk.http.fetch(`${API}/${path}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${await this.#access(sdk)}` },
      timeoutMs: TIMEOUT_MS,
    });
  }
}
