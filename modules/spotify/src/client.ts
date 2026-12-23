import { createHash, randomBytes } from 'node:crypto';
import type { HttpResponse, Json, Sdk } from '@colony/sdk';

/**
 * Spotify's Web API for one account: signing in (Authorization Code with PKCE, so there's no
 * client secret), keeping the access token fresh, and requests with errors people can act on.
 * https://developer.spotify.com/documentation/web-api
 */

const AUTH = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';

export const SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-read-recently-played',
  'playlist-read-private',
];

/** Spotify ends a sign-in six months after it was given, however often it's used. */
export const SIGN_IN_MS = 180 * 86_400_000;
const PENDING_MS = 15 * 60_000;

/** An error whose message is meant for the person looking at the widget. */
export class SpotifyError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly reason = '',
  ) {
    super(message);
  }
}

export interface Account {
  clientId: string;
  name: string;
  /** When the owner signed in (ISO). */
  connectedAt: string;
  /** Set once Spotify no longer accepts the sign-in. */
  expired?: boolean;
}

interface Pending {
  clientId: string;
  redirectUri: string;
  state: string;
  verifier: string;
  at: number;
}

interface Tokens {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

/** The API's JSON, or null for an empty or unreadable answer. */
function parse(r: HttpResponse): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(r.body);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** https anywhere, or plain http on a loopback address: what Spotify accepts. */
export function redirectOk(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.protocol === 'https:') return u.hostname !== 'localhost';
    return u.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(u.hostname) && u.port !== '';
  } catch {
    return false;
  }
}

export class Spotify {
  #token: { value: string; until: number } | null = null;
  #refreshing: Promise<string> | null = null;
  /** Raised when the account changes: a renewal still on its way then belongs to the old one. */
  #generation = 0;
  /** Spotify asked for a break until then. */
  pausedUntil = 0;
  /** The break is for the account's quota, which can last hours. */
  quota = false;

  /** `onExpired` runs once, when Spotify no longer accepts the sign-in. */
  constructor(private readonly onExpired: (sdk: Sdk) => Promise<void> = async () => {}) {}

  async account(sdk: Sdk): Promise<Account | null> {
    return (await sdk.kv.get<Account>('account')) ?? null;
  }

  // ---- signing in ----------------------------------------------------------------------------

  /** The address where the owner approves Colony. */
  async begin(sdk: Sdk, clientId: string, redirectUri: string): Promise<string> {
    if (!/^[0-9a-f]{32}$/i.test(clientId))
      throw new SpotifyError(
        "That isn't a Client ID: it has 32 letters and digits. Copy it from your app in Spotify's dashboard (the Client ID, not the secret).",
      );
    if (!redirectOk(redirectUri))
      throw new SpotifyError('Spotify only accepts https addresses or http://127.0.0.1 here.');
    const pending: Pending = {
      clientId,
      redirectUri,
      state: randomBytes(16).toString('base64url'),
      verifier: randomBytes(48).toString('base64url'),
      at: Date.now(),
    };
    await sdk.secrets.set('pending', JSON.stringify(pending));
    return `${AUTH}/authorize?${form({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      state: pending.state,
      scope: SCOPES.join(' '),
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(pending.verifier).digest('base64url'),
    })}`;
  }

  async finish(sdk: Sdk, code: string, state: string): Promise<Account> {
    const raw = await sdk.secrets.get('pending');
    const pending = raw ? (JSON.parse(raw) as Pending) : null;
    if (!pending || Date.now() - pending.at > PENDING_MS)
      throw new SpotifyError('This sign-in took too long or was already used. Start it again.');
    if (state !== pending.state)
      throw new SpotifyError('That address is from another sign-in. Use the one you just got.');
    // A code works once, so this attempt is over either way.
    await sdk.secrets.delete('pending');
    const r = await this.#tokenCall(sdk, {
      grant_type: 'authorization_code',
      client_id: pending.clientId,
      code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.verifier,
    });
    const tokens = parse(r) as unknown as Tokens | null;
    if (!r.ok || !tokens?.access_token || !tokens.refresh_token)
      throw new SpotifyError(`Spotify refused the sign-in: ${oauthReason(r)}`, r.status);

    // Ask who it is before replacing a sign-in that works: an app or account Spotify doesn't
    // let in fails here.
    const me = await this.#send(sdk, tokens.access_token, 'GET', '/me');
    if (!me.ok) throw errorOf(me);
    const name = parse(me)?.display_name;
    this.#generation++;
    this.#token = { value: tokens.access_token, until: Date.now() + tokens.expires_in * 1000 };
    this.#refreshing = null;
    this.pausedUntil = 0;
    await sdk.secrets.set('refresh', tokens.refresh_token);
    const account: Account = {
      clientId: pending.clientId,
      name: typeof name === 'string' && name ? name : 'Spotify',
      connectedAt: new Date().toISOString(),
    };
    await sdk.kv.set('account', account as unknown as Json);
    return account;
  }

  async forget(sdk: Sdk): Promise<void> {
    this.#generation++;
    this.#token = null;
    this.#refreshing = null;
    this.pausedUntil = 0;
    await sdk.secrets.delete('refresh');
    await sdk.secrets.delete('pending');
    await sdk.kv.delete('account');
  }

  #tokenCall(sdk: Sdk, body: Record<string, string>): Promise<HttpResponse> {
    return sdk.http.fetch(`${AUTH}/api/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form(body),
    });
  }

  async #access(sdk: Sdk): Promise<string> {
    if (this.#token && this.#token.until - 60_000 > Date.now()) return this.#token.value;
    // One refresh at a time: Spotify may replace the refresh token with each.
    const run = (this.#refreshing ??= this.#refresh(sdk));
    try {
      return await run;
    } finally {
      if (this.#refreshing === run) this.#refreshing = null;
    }
  }

  async #refresh(sdk: Sdk): Promise<string> {
    const generation = this.#generation;
    const account = await this.account(sdk);
    const refresh = await sdk.secrets.get('refresh');
    if (!account || account.expired || !refresh)
      throw new SpotifyError('Sign in to Spotify again.', 401, 'SIGN_IN');
    const r = await this.#tokenCall(sdk, {
      grant_type: 'refresh_token',
      client_id: account.clientId,
      refresh_token: refresh,
    });
    if (generation !== this.#generation) return this.#access(sdk);
    const tokens = parse(r) as unknown as (Tokens & { error?: string }) | null;
    if (tokens?.error === 'invalid_grant') {
      await sdk.kv.set('account', { ...account, expired: true } as unknown as Json);
      await sdk.secrets.delete('refresh');
      await this.onExpired(sdk);
      throw new SpotifyError('Sign in to Spotify again.', 401, 'SIGN_IN');
    }
    if (!r.ok || !tokens?.access_token)
      throw new SpotifyError(`Spotify didn't renew the sign-in: ${oauthReason(r)}`, r.status);
    if (tokens.refresh_token && tokens.refresh_token !== refresh)
      await sdk.secrets.set('refresh', tokens.refresh_token);
    this.#token = { value: tokens.access_token, until: Date.now() + tokens.expires_in * 1000 };
    return this.#token.value;
  }

  // ---- requests ------------------------------------------------------------------------------

  /** One API call. An empty answer (204) is null. */
  async call(
    sdk: Sdk,
    method: 'GET' | 'PUT' | 'POST',
    path: string,
    body?: Json,
  ): Promise<Record<string, unknown> | null> {
    if (this.pausedUntil > Date.now()) throw this.#pauseError();
    let r = await this.#send(sdk, await this.#access(sdk), method, path, body);
    if (r.status === 401) {
      this.#token = null;
      r = await this.#send(sdk, await this.#access(sdk), method, path, body);
    }
    if (r.status === 429) {
      const wait = Number(r.headers['retry-after']);
      this.quota = r.body.includes('QUOTA_EXCEEDED');
      const seconds = Number.isFinite(wait) && wait > 0 ? wait : this.quota ? 3600 : 30;
      this.pausedUntil = Date.now() + seconds * 1000;
      throw this.#pauseError();
    }
    if (!r.ok) throw errorOf(r);
    return parse(r);
  }

  #pauseError() {
    return new SpotifyError(
      this.quota
        ? "Your Spotify app has used up its quota, so Spotify isn't answering for now."
        : 'Spotify asked Colony to slow down for a moment.',
      429,
      'PAUSED',
    );
  }

  #send(sdk: Sdk, token: string, method: 'GET' | 'PUT' | 'POST', path: string, body?: Json) {
    return sdk.http.fetch(`${API}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      // Spotify wants a length on every PUT and POST, so an empty body is sent as one.
      ...(method === 'GET' ? {} : { body: body === undefined ? '' : JSON.stringify(body) }),
    });
  }
}

function oauthReason(r: HttpResponse): string {
  const p = parse(r);
  const said = p?.error_description ?? p?.error;
  return typeof said === 'string' ? said : `HTTP ${r.status}`;
}

function errorOf(r: HttpResponse): SpotifyError {
  const p = parse(r);
  const e = (p?.error && typeof p.error === 'object' ? p.error : p) as {
    message?: unknown;
    reason?: unknown;
  } | null;
  const said = typeof e?.message === 'string' ? e.message : r.body.trim().slice(0, 200);
  const reason = typeof e?.reason === 'string' ? e.reason : '';
  if (reason === 'NO_ACTIVE_DEVICE' || (r.status === 404 && /device/i.test(said)))
    return new SpotifyError(
      'No device is ready to play. Open Spotify on one, or pick one under Devices.',
      404,
      'NO_ACTIVE_DEVICE',
    );
  if (reason === 'PREMIUM_REQUIRED' || (r.status === 403 && /premium/i.test(said)))
    return new SpotifyError('Spotify only allows this with Premium.', 403, 'PREMIUM_REQUIRED');
  if (r.status === 403 && /registered|allowlist|dashboard/i.test(said))
    return new SpotifyError(
      "Your Spotify app doesn't know this account. Add it under User Management in Spotify's dashboard.",
      403,
    );
  if (r.status === 403 && /restriction/i.test(said))
    return new SpotifyError("Spotify doesn't allow that right now.", 403, reason);
  return new SpotifyError(
    r.status >= 500
      ? `Spotify has a problem at the moment (HTTP ${r.status}).`
      : `Spotify said: ${said || `HTTP ${r.status}`}`,
    r.status,
    reason,
  );
}
