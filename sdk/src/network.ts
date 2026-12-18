/** Does `allow` (manifest permissions.network + integration hosts) permit this URL? Shared by
 * the core's HTTP proxy and the fake core, so tests and production agree. */
/**
 * What `"integration"` in permissions.network allows for one integration: `hostname:port` of
 * each top-level config value that is an http(s) URL. Shared by the core and the fake core.
 */
export function integrationHosts(config: Record<string, unknown>): string[] {
  const out = new Set<string>();
  for (const v of Object.values(config)) {
    if (typeof v !== 'string' || !/^https?:\/\//i.test(v)) continue;
    try {
      const u = new URL(v);
      const port = u.port || (u.protocol === 'https:' ? '443' : '80');
      out.add(`${u.hostname.replace(/^\[|\]$/g, '').toLowerCase()}:${port}`);
    } catch {
      // not a URL after all
    }
  }
  return [...out];
}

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
