/** Every API error has the same shape: a stable machine code (for i18n) and an English message. */
export type ApiError = { error: string; message: string; retryAfter?: number; details?: unknown };

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly extra: Partial<ApiError> = {},
  ) {
    super(message);
  }
}

export const unauthorized = (message = 'Sign in first.') =>
  new HttpError(401, 'unauthorized', message);
export const forbidden = (message = 'You are not allowed to do that.') =>
  new HttpError(403, 'forbidden', message);
export const tooManyAttempts = (retryAfter: number) =>
  new HttpError(429, 'too_many_attempts', `Too many attempts. Try again in ${retryAfter} s.`, {
    retryAfter,
  });
