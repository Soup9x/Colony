import type { JsonSchemaObject } from './manifest.ts';

/** Does `allow` (manifest permissions.network + integration hosts) permit this URL? Shared by
 * the core's HTTP proxy and the fake core, so tests and production agree. */
/**
 * What `"integration"` in permissions.network allows for one integration: `hostname:port` of
 * each top-level config value that is an http(s) URL. Shared by the core and the fake core.
 * With the type's configSchema, fields marked `"x-colony-link": true` are left out (only the
 * browser opens those addresses), and one marked `"x-colony-host": true` holds a bare host name
 * or IPv4 address, which allows every port of it: a device that isn't reached over http.
 */
export function integrationHosts(
  config: Record<string, unknown>,
  schema?: JsonSchemaObject,
): string[] {
  const props = (schema?.properties ?? {}) as Record<string, Record<string, unknown> | undefined>;
  const out = new Set<string>();
  for (const [k, v] of Object.entries(config)) {
    if (Object.hasOwn(props, k) && props[k]?.['x-colony-link'] === true) continue;
    if (typeof v !== 'string') continue;
    if (Object.hasOwn(props, k) && props[k]?.['x-colony-host'] === true) {
      if (/^[a-z0-9](?:[a-z0-9._-]{0,251}[a-z0-9])?$/i.test(v)) out.add(v.toLowerCase());
      continue;
    }
    if (!/^https?:\/\//i.test(v)) continue;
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

/**
 * What `"widgets"` in permissions.network allows for one widget: `hostname:port` of each http(s)
 * URL among its options, also those in a list of strings (API revision 18). Shared by the core
 * and the fake core.
 */
export function widgetHosts(options: Record<string, unknown>): string[] {
  const values = Object.values(options).flat();
  return integrationHosts(Object.fromEntries(values.map((v, i) => [String(i), v])));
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

/**
 * What is wrong with a module's live video address, or null. `fixed` are the hosts named in
 * permissions.network, `integrations` those of its integrations: there the video may come from
 * another port than the web page's. Shared by the core and the fake core.
 */
export function videoProblem(raw: unknown, fixed: string[], integrations: string[]): string | null {
  let url: URL;
  try {
    url = new URL(String(raw));
  } catch {
    return "The module's video address isn't one.";
  }
  if (url.protocol !== 'rtsps:' || !url.hostname || !url.port || url.username || url.password)
    return 'Live video needs an rtsps://host:port address.';
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return hostAllowed(url, fixed) || integrations.some((h) => h.replace(/:\d+$/, '') === host)
    ? null
    : `This module may not connect to ${url.host}.`;
}

/**
 * May a module open `sdk.tls.connect` to this host and port? Null, or what is wrong. Shared by
 * the core and the fake core.
 */
export function tlsProblem(host: string, port: number, allow: string[]): string | null {
  let url: URL;
  try {
    url = new URL(`https://${host.includes(':') ? `[${host}]` : host}:${port}`);
  } catch {
    return `"${host}" isn't a host name or address.`;
  }
  // "user@host" and "host/path" would be read as something else than they say.
  if (url.hostname.replace(/^\[|\]$/g, '') !== host.toLowerCase())
    return `"${host}" isn't a host name or address.`;
  return hostAllowed(url, allow) ? null : `This module may not connect to ${host}:${port}.`;
}

/** Collectors that read what a module chooses (`sdk.agents.setTargets`). */
const TARGET_COLLECTORS = ['ups'];
const MAX_TARGETS = 16;

/**
 * What is wrong with an `sdk.agents.setTargets` call, or null. Shared by the core and the
 * fake core; the agent checks each target again before it connects anywhere.
 */
export function targetsProblem(collector: string, targets: unknown): string | null {
  if (!TARGET_COLLECTORS.includes(collector)) return `"${collector}" doesn't take targets.`;
  if (!targets || typeof targets !== 'object' || Array.isArray(targets))
    return 'Targets must be lists by agent id.';
  for (const list of Object.values(targets)) {
    if (!Array.isArray(list)) return 'Targets must be lists by agent id.';
    if (list.length > MAX_TARGETS) return `At most ${MAX_TARGETS} per agent.`;
    const ids = new Set<unknown>();
    for (const t of list as Record<string, unknown>[]) {
      if (typeof t?.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(t.id) || ids.has(t.id))
        return 'Every target needs an id of its own: lowercase letters, digits and "-".';
      ids.add(t.id);
      if (t.source !== 'nut' && t.source !== 'apcupsd') return 'source must be nut or apcupsd.';
      if (t.unit !== undefined && !/^[A-Za-z0-9._-]{0,64}$/.test(String(t.unit)))
        return `"${String(t.unit)}" can't be a UPS name.`;
      if (t.address !== undefined && t.address !== '' && !validAddress(t.address))
        return `"${String(t.address)}" isn't a host:port address.`;
    }
  }
  return null;
}

/** `host:port` or `[IPv6]:port`, and nothing else. */
function validAddress(v: unknown): boolean {
  const m =
    typeof v === 'string' &&
    /^(?:\[[0-9A-Fa-f:.]{2,45}\]|[A-Za-z0-9](?:[A-Za-z0-9._-]{0,251}[A-Za-z0-9])?):(\d{1,5})$/.exec(
      v,
    );
  return Boolean(m && Number(m[1]) >= 1 && Number(m[1]) <= 65535);
}
