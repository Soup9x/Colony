/** Where Google returns to when Colony isn't reached over https; nothing listens there. */
export const LOOPBACK = 'http://localhost';

/** Google takes https addresses with a public name, or this computer. */
export function redirectProblem(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "That isn't an address.";
  }
  if (raw === LOOPBACK) return null;
  if (u.protocol !== 'https:' || u.username || u.hash || u.search)
    return 'Google only returns to https addresses.';
  if (/^[\d.]+$|^\[/.test(u.hostname) || !u.hostname.includes('.'))
    return "Google doesn't return to an IP address or a name without a dot.";
  return null;
}
