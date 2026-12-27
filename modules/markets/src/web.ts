import type { HttpResponse, Sdk } from '@colony/sdk';

/** An error whose message is meant for the person looking at the widget. */
export class MarketsError extends Error {
  constructor(
    message: string,
    /** `key`: the service doesn't take the key. `limit`: too many requests. */
    readonly kind: 'key' | 'limit' | 'other' = 'other',
  ) {
    super(message);
  }
}

type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : {};
export const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
export const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** Also reads decimal strings. */
export const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

/** Colony allows a module 5 requests a second and 20 at once: stay below both. */
const BURST = 15;
const PER_SECOND = 4;
let tokens = BURST;
let filled = 0;
export function resetPace() {
  tokens = BURST;
  filled = Date.now();
}
async function pace() {
  const now = Date.now();
  tokens = Math.min(BURST, tokens + (Math.max(0, now - filled) / 1000) * PER_SECOND);
  filled = now;
  tokens -= 1;
  if (tokens < 0) await new Promise((r) => setTimeout(r, (-tokens / PER_SECOND) * 1000));
}

/** GET, the only thing this module ever does. `headers` may be made when it's really sent. */
export async function getJson(
  sdk: Sdk,
  service: string,
  url: string,
  headers: Record<string, string> | (() => Record<string, string>),
): Promise<{ status: number; ok: boolean; body: unknown }> {
  await pace();
  let r: HttpResponse;
  try {
    r = await sdk.http.fetch(url, {
      method: 'GET',
      headers: typeof headers === 'function' ? headers() : headers,
      timeoutMs: 8_000,
    });
  } catch (err) {
    sdk.log.warn(`${service} could not be reached`, {
      code: (err as { code?: string }).code ?? '',
    });
    throw new MarketsError(`Colony couldn't reach ${service}.`);
  }
  let body: unknown = null;
  try {
    body = JSON.parse(r.body);
  } catch {
    // Some refusals come as text.
  }
  if (!r.ok) sdk.log.warn(`${service} refused a request`, { status: r.status });
  return { status: r.status, ok: r.ok, body };
}
