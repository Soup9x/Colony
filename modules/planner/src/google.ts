import { redirectProblem } from './redirect.ts';
import { createHash, randomBytes } from 'node:crypto';
import type { HttpResponse, Json, Sdk } from '@colony/sdk';
import { PlannerError } from './store.ts';

/**
 * Google's sign-in and Calendar API for one or more people. The admin registers Colony once as
 * an app of their own (a client ID and secret); each person then signs in to their account.
 *
 * Colony asks for the least that does the job: to see the calendars and their events, and to
 * make calendars of its own and change what's on those. It can't change anything on the
 * calendars someone already has, and Google enforces that.
 */

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const REVOKE = 'https://oauth2.googleapis.com/revoke';
const API = 'https://www.googleapis.com/calendar/v3';
const SCOPE = 'https://www.googleapis.com/auth/calendar.';
export const SCOPES = ['app.created', 'calendarlist.readonly', 'events.readonly'].map(
  (s) => SCOPE + s,
);
const PENDING_MS = 15 * 60_000;

export class GoogleError extends PlannerError {
  constructor(
    message: string,
    readonly status = 0,
    readonly reason: '' | 'SIGN_IN' | 'PAUSED' = '',
  ) {
    super(message);
  }
}

export interface App {
  clientId: string;
  clientSecret: string;
}
interface Pending {
  redirectUri: string;
  state: string;
  verifier: string;
  clientId: string;
  at: number;
}
interface Token {
  value: string;
  until: number;
}

const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

function parse(r: HttpResponse): Record<string, unknown> | null {
  try {
    const v = JSON.parse(r.body) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const WAITING: (() => void)[] = [];
let running = 0;

/**
 * Colony lets a module make five requests a second. A first sync or a board with several
 * calendars needs more: those take turns, instead of failing.
 */
export async function paced(
  sdk: Sdk,
  ...request: Parameters<Sdk['http']['fetch']>
): ReturnType<Sdk['http']['fetch']> {
  if (running >= 3) await new Promise<void>((go) => WAITING.push(go));
  else running++;
  try {
    for (let n = 0; ; n++) {
      try {
        return await sdk.http.fetch(...request);
      } catch (err) {
        if ((err as { code?: string }).code !== 'ERR_RATE_LIMIT' || n >= 30) throw err;
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  } finally {
    // The next one takes over this place.
    const next = WAITING.shift();
    if (next) next();
    else running--;
  }
}

export class Google {
  readonly #tokens = new Map<string, Token>();
  readonly #refreshing = new Map<string, Promise<string>>();
  readonly #paused = new Map<string, number>();
  readonly #onExpired: (sdk: Sdk, user: string) => Promise<void>;

  constructor(onExpired: (sdk: Sdk, user: string) => Promise<void>) {
    this.#onExpired = onExpired;
  }

  async app(sdk: Sdk): Promise<App | null> {
    const raw = await sdk.secrets.get('google-app');
    return raw ? (JSON.parse(raw) as App) : null;
  }

  async setApp(sdk: Sdk, clientId: string, clientSecret: string): Promise<void> {
    if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId))
      throw new PlannerError(
        "That isn't a client ID: it ends in .apps.googleusercontent.com. Copy it from the client you made in Google's console.",
      );
    const had = await this.app(sdk);
    const secret = clientSecret || (had?.clientId === clientId ? had.clientSecret : '');
    if (!secret) throw new PlannerError('Enter the client secret too.');
    await sdk.secrets.set('google-app', JSON.stringify({ clientId, clientSecret: secret }));
  }

  // ---- signing in ----------------------------------------------------------------------------

  async begin(sdk: Sdk, user: string, redirectUri: string): Promise<string> {
    const app = await this.app(sdk);
    if (!app) throw new PlannerError('An admin has to set up Google Calendar first.');
    const wrong = redirectProblem(redirectUri);
    if (wrong) throw new PlannerError(wrong);
    const pending: Pending = {
      redirectUri,
      state: randomBytes(16).toString('base64url'),
      verifier: randomBytes(48).toString('base64url'),
      clientId: app.clientId,
      at: Date.now(),
    };
    await sdk.secrets.set(`pending.${user}`, JSON.stringify(pending));
    return `${AUTH}?${form({
      client_id: app.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: SCOPES.join(' '),
      // Offline with consent: the only way to be sure of a lasting sign-in.
      access_type: 'offline',
      prompt: 'consent',
      state: pending.state,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(pending.verifier).digest('base64url'),
    })}`;
  }

  async finish(sdk: Sdk, user: string, code: string, state: string): Promise<void> {
    const raw = await sdk.secrets.get(`pending.${user}`);
    const pending = raw ? (JSON.parse(raw) as Pending) : null;
    if (!pending || Date.now() - pending.at > PENDING_MS)
      throw new PlannerError('This sign-in took too long or was already used. Start it again.');
    if (state !== pending.state)
      throw new PlannerError('That address is from another sign-in. Use the one you just got.');
    await sdk.secrets.delete(`pending.${user}`);
    const app = await this.app(sdk);
    if (!app || app.clientId !== pending.clientId)
      throw new PlannerError('The Google setup changed meanwhile. Start again.');
    const r = await this.#post(sdk, TOKEN, {
      grant_type: 'authorization_code',
      client_id: app.clientId,
      client_secret: app.clientSecret,
      code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.verifier,
    });
    const t = parse(r);
    if (!r.ok || typeof t?.access_token !== 'string' || typeof t.refresh_token !== 'string')
      throw new GoogleError(`Google refused the sign-in: ${oauthReason(r)}`, r.status);
    const got = String(t.scope ?? '').split(' ');
    if (!SCOPES.every((s) => got.includes(s))) {
      await this.#post(sdk, REVOKE, { token: t.refresh_token }).catch(() => {});
      throw new PlannerError(
        "Google's page has a box for each permission, and Colony needs all three. Sign in again and tick them all.",
      );
    }
    await sdk.secrets.set(`google.${user}`, t.refresh_token);
    this.#paused.delete(user);
    this.#refreshing.delete(user);
    this.#keep(user, t);
  }

  async forget(sdk: Sdk, user: string): Promise<void> {
    const refresh = await sdk.secrets.get(`google.${user}`);
    this.#tokens.delete(user);
    this.#refreshing.delete(user);
    await sdk.secrets.delete(`google.${user}`);
    if (refresh) await this.#post(sdk, REVOKE, { token: refresh }).catch(() => {});
  }

  #keep(user: string, t: Record<string, unknown>): string {
    const seconds = typeof t.expires_in === 'number' ? t.expires_in : 3000;
    const value = String(t.access_token);
    this.#tokens.set(user, { value, until: Date.now() + seconds * 1000 });
    return value;
  }

  #post(sdk: Sdk, url: string, body: Record<string, string>): Promise<HttpResponse> {
    return paced(sdk, url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form(body),
    });
  }

  async #access(sdk: Sdk, user: string): Promise<string> {
    const t = this.#tokens.get(user);
    if (t && t.until - 60_000 > Date.now()) return t.value;
    let run = this.#refreshing.get(user);
    if (!run) {
      run = this.#refresh(sdk, user);
      this.#refreshing.set(user, run);
    }
    try {
      return await run;
    } finally {
      if (this.#refreshing.get(user) === run) this.#refreshing.delete(user);
    }
  }

  async #refresh(sdk: Sdk, user: string): Promise<string> {
    const [app, refresh] = await Promise.all([this.app(sdk), sdk.secrets.get(`google.${user}`)]);
    if (!app || !refresh) throw new GoogleError('Sign in to Google again.', 401, 'SIGN_IN');
    const r = await this.#post(sdk, TOKEN, {
      grant_type: 'refresh_token',
      client_id: app.clientId,
      client_secret: app.clientSecret,
      refresh_token: refresh,
    });
    const t = parse(r);
    if (t?.error === 'invalid_grant') {
      // Unless a new sign-in replaced it while Google was answering.
      if ((await sdk.secrets.get(`google.${user}`)) === refresh) {
        await sdk.secrets.delete(`google.${user}`);
        await this.#onExpired(sdk, user);
      }
      throw new GoogleError('Sign in to Google again.', 401, 'SIGN_IN');
    }
    if (!r.ok || typeof t?.access_token !== 'string')
      throw new GoogleError(`Google didn't renew the sign-in: ${oauthReason(r)}`, r.status);
    return this.#keep(user, t);
  }

  // ---- requests ------------------------------------------------------------------------------

  async call(
    sdk: Sdk,
    user: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    path: string,
    { query = {}, body }: { query?: Record<string, string>; body?: Json } = {},
  ): Promise<Record<string, unknown>> {
    const wait = this.#paused.get(user) ?? 0;
    if (wait > Date.now()) throw this.#pauseError();
    const send = async () => {
      const token = await this.#access(sdk, user);
      const q = form(query);
      return paced(sdk, `${API}${path}${q ? `?${q}` : ''}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    };
    let r = await send();
    if (r.status === 401) {
      this.#tokens.delete(user);
      r = await send();
    }
    if (r.ok) return parse(r) ?? {};
    const e = parse(r)?.error as { message?: unknown; errors?: { reason?: unknown }[] } | undefined;
    const reason = String(e?.errors?.[0]?.reason ?? '');
    if (r.status === 429 || (r.status === 403 && /rateLimit|quota/i.test(reason))) {
      const after = Number(r.headers['retry-after']);
      this.#paused.set(user, Date.now() + (after > 0 ? Math.min(after, 3600) : 60) * 1000);
      throw this.#pauseError();
    }
    const said = typeof e?.message === 'string' ? e.message.slice(0, 300) : `HTTP ${r.status}`;
    throw new GoogleError(
      reason === 'accessNotConfigured'
        ? "The Google Calendar API isn't turned on for your app. Turn it on in Google's console, then try again in a few minutes."
        : r.status >= 500
          ? `Google has a problem at the moment (HTTP ${r.status}).`
          : `Google said: ${said}`,
      r.status,
    );
  }

  #pauseError() {
    return new GoogleError('Google asked Colony to slow down for a moment.', 429, 'PAUSED');
  }
}

function oauthReason(r: HttpResponse): string {
  const p = parse(r);
  if (p?.error === 'invalid_client') return 'the client ID or secret is wrong.';
  if (p?.error === 'redirect_uri_mismatch')
    return "the address isn't among the redirect URIs of your app.";
  const said = p?.error_description ?? p?.error;
  return typeof said === 'string' ? said : `HTTP ${r.status}`;
}
