/**
 * Thin fetch wrapper for /api/v1. Sends the session cookie, the CSRF token on writes,
 * and turns error responses into ApiError with a stable machine code (for i18n).
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryAfter?: number,
  ) {
    super(message);
  }
}

let csrfToken = '';
export const setCsrfToken = (token: string) => {
  csrfToken = token;
};

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['x-colony-csrf'] = csrfToken;
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    throw new ApiError(
      res.status,
      String(json.error ?? 'unknown'),
      String(json.message ?? res.statusText),
      typeof json.retryAfter === 'number' ? json.retryAfter : undefined,
    );
  }
  if (typeof json.csrfToken === 'string') setCsrfToken(json.csrfToken);
  return json as T;
}

export const get = <T>(path: string) => api<T>('GET', path);
export const post = <T>(path: string, body: unknown = {}) => api<T>('POST', path, body);
export const patch = <T>(path: string, body: unknown) => api<T>('PATCH', path, body);

// ---- API types (mirrors of the core's responses) ---------------------------------------

export type SessionState = 'ok' | 'mfa_required' | 'mfa_enroll' | 'password_change';
export type PublicUser = {
  id: string;
  username: string;
  role: 'admin' | 'viewer';
  twoFactorEnabled: boolean;
  mustChangePassword: boolean;
};
export type Me = { user: PublicUser; state: SessionState; csrfToken: string };
export type SetupStatus = { setupComplete: boolean; wizardComplete: boolean };
export type Settings = {
  timezone: string;
  timeFormat: '24h' | '12h';
  dateFormat: 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY' | 'DD.MM.YYYY';
  temperatureUnit: 'C' | 'F';
  dataUnit: 'iec' | 'si';
  require2fa: boolean;
};
