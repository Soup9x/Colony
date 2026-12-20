import { QueryClient } from '@tanstack/react-query';
import { ApiError } from './api.js';

/** How long queries keep asking while Colony says it is starting (a restart or an update). */
export const STARTING_PATIENCE_MS = 5 * 60_000;
const STARTING_WAIT_MS = 2000;

/** Colony answered "starting" (503): it is up but not ready yet, and says when to ask again. */
export const isStarting = (err: unknown): err is ApiError =>
  err instanceof ApiError && err.code === 'starting';

/**
 * Whether a failed query is tried again. "Starting" is not a failure: keep asking until
 * Colony is ready (for as long as a slow database migration may take) instead of showing an
 * error page. Other answers below 500 (signed out, not found…) are final; server errors and
 * network blips get two more tries.
 */
export function retryQuery(failures: number, err: unknown): boolean {
  if (isStarting(err)) return failures * startingDelay(err) < STARTING_PATIENCE_MS;
  return !(err instanceof ApiError && err.status < 500) && failures < 2;
}

const startingDelay = (err: ApiError) =>
  Math.min(Math.max((err.retryAfter ?? 0) * 1000, STARTING_WAIT_MS), 30_000);

/** The wait before the next try: what the server asked for while starting, else a backoff. */
export function retryDelay(failures: number, err: unknown): number {
  if (isStarting(err)) return startingDelay(err);
  return Math.min(1000 * 2 ** failures, 30_000);
}

export function makeQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: retryQuery, retryDelay, refetchOnWindowFocus: false },
    },
  });
}
