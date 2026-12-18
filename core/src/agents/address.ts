import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** Whether an address Colony might give agents works, as seen from the Colony server. */
export interface AddressCheck {
  url: string;
  /** The name resolves in DNS (always true for an IP address). */
  resolves: boolean;
  /** `GET <url>/readyz` answered with success. */
  responds: boolean;
  /** Why not, in a sentence; null when it works. */
  problem: string | null;
}

const TIMEOUT_MS = 4000;

/**
 * Check an address for agent install commands: DNS, then Colony's own `/readyz` on it. Only
 * that fixed path is requested and only yes/no comes back, so this can't be used to read
 * other services. A name that resolves for the admin's browser (hosts file, split DNS) can
 * still fail here, which is the point: hosts should be able to reach it too.
 */
export async function checkAddress(raw: string): Promise<AddressCheck> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { url: raw, resolves: false, responds: false, problem: 'Not a valid address.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return {
      url: raw,
      resolves: false,
      responds: false,
      problem: 'Use an http:// or https:// address.',
    };
  }
  const origin = url.origin;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!isIP(host)) {
    try {
      await Promise.race([
        lookup(host),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS).unref(),
        ),
      ]);
    } catch {
      return {
        url: origin,
        resolves: false,
        responds: false,
        problem: `${host} doesn't resolve from the Colony server.`,
      };
    }
  }
  try {
    const res = await fetch(`${origin}/readyz`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.body?.cancel();
    if (res.ok) return { url: origin, resolves: true, responds: true, problem: null };
    return {
      url: origin,
      resolves: true,
      responds: false,
      problem: `${origin} answered with HTTP ${res.status} instead of Colony.`,
    };
  } catch (err) {
    const cause = (err as { cause?: { code?: string } }).cause?.code;
    return {
      url: origin,
      resolves: true,
      responds: false,
      problem: `${origin} doesn't respond from the Colony server${cause ? ` (${cause})` : ''}.`,
    };
  }
}
