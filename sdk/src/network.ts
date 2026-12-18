/** Does `allow` (manifest permissions.network + integration hosts) permit this URL? Shared by
 * the core's HTTP proxy and the fake core, so tests and production agree. */
export function hostAllowed(url: URL, allow: string[]): boolean {
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const port = url.port || (url.protocol === 'https:' ? '443' : '80');
  return allow.some((entry) => {
    const [h = '', p] = entry.toLowerCase().split(/:(?=\d+$)/);
    if (p && p !== port) return false;
    if (h.startsWith('*.')) return host.endsWith(h.slice(1)) && host.length > h.length - 1;
    return host === h;
  });
}
