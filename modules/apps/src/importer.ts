import type { NewBoardItem } from '@colony/sdk';

/**
 * Turning lists and Homarr exports into board items. Pure functions: the page shows the
 * plan, then hands the items to `context.boards.addItems`.
 */

export interface ImportPlan {
  items: NewBoardItem[];
  apps: number;
  sections: number;
  widgets: number;
  /** What couldn't be brought over, in words. */
  skipped: string[];
}

const TILE = 'apps.tile';
const MAX_NAME = 60;

function cleanUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `http://${s}`);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

const hasScheme = (s: string) => /^https?:\/\/[^\s/]/i.test(s);

/**
 * Whether a field of a list line is an address rather than a name or a description. With
 * http(s):// it is. Without, it has to look like a host: no spaces, and an IP address,
 * `localhost`, a host with a port, or a dotted name ending in a top-level domain. ("Draw.io"
 * does look like one, which is why `parseList` also goes by position.)
 */
export function looksLikeUrl(raw: string): boolean {
  const s = raw.trim();
  if (!s || /\s/.test(s)) return false;
  if (hasScheme(s)) return cleanUrl(s) !== null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return false; // ftp://, file:// …
  const url = cleanUrl(s);
  if (!url) return false;
  // What was typed as the host, without credentials, path, query or fragment.
  const authority = s.split(/[/?#]/)[0]!;
  if (authority.includes('@')) return false; // an e-mail address, not a site
  const u = new URL(url);
  const host = u.hostname;
  if (u.port || host === 'localhost') return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.startsWith('[')) return true;
  return /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(authority);
}

/**
 * Which field of a list line holds the address. The format is `Name | URL | …` or
 * `URL | …`, so: the first field when it has a scheme; else the second when it looks like an
 * address (so "Draw.io | https://draw.example.com" keeps Draw.io as the name); else the
 * first; else a later one.
 */
function urlIndex(parts: string[]): number {
  if (hasScheme(parts[0] ?? '') && looksLikeUrl(parts[0]!)) return 0;
  if (parts.length > 1 && looksLikeUrl(parts[1]!)) return 1;
  return parts.findIndex(looksLikeUrl);
}

const nameFrom = (url: string) => {
  const host = new URL(url).hostname.replace(/^www\./, '');
  const first = host.split('.')[0] ?? host;
  return first.charAt(0).toUpperCase() + first.slice(1);
};

/**
 * An icon reference Colony accepts: dashboard-icons CDN URLs become `di:<file>`, other http(s)
 * URLs stay, anything else (Homarr-local paths) is dropped.
 */
export function iconRef(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const s = raw.trim();
  // Already one of Colony's references.
  if (/^(?:di|sh|si):[a-z0-9][a-z0-9._-]*\.(?:svg|png|webp)$/.test(s)) return s;
  if (/^\/uploads\/[0-9a-f]{64}\.(?:png|jpe?g|webp|gif)$/.test(s)) return s;
  const di =
    /(?:walkxcode|homarr-labs)\/dashboard-icons(?:@[^/]+)?\/(?:png|svg|webp)\/([a-z0-9][a-z0-9._-]*\.(?:png|svg|webp))$/i.exec(
      s,
    );
  if (di) return `di:${di[1]!.toLowerCase()}`;
  if (/^https?:\/\/\S{1,440}$/i.test(s)) return s;
  return undefined;
}

/**
 * Bulk add: one app per line, `Name | URL | icon | description` (all but the URL optional;
 * a bare URL works too). Blank lines and `#` comments are ignored.
 */
export function parseList(text: string, section?: string): ImportPlan {
  const plan: ImportPlan = { items: [], apps: 0, sections: 0, widgets: 0, skipped: [] };
  const parent = section?.trim() ? 'section' : undefined;
  if (parent) {
    plan.items.push({ ref: parent, kind: 'section', title: section!.trim(), w: 12, h: 1 });
    plan.sections++;
  }
  text.split(/\r?\n/).forEach((line, i) => {
    const s = line.trim();
    if (!s || s.startsWith('#')) return;
    const parts = s.split('|').map((p) => p.trim());
    const urlAt = urlIndex(parts);
    if (urlAt < 0) {
      plan.skipped.push(`Line ${i + 1}: no address in "${s.slice(0, 60)}".`);
      return;
    }
    const url = cleanUrl(parts[urlAt])!;
    const rest = parts.filter((_, j) => j !== urlAt);
    const name = (urlAt === 0 ? undefined : rest[0]) || nameFrom(url);
    const icon = iconRef(urlAt === 0 ? rest[0] : rest[1]);
    const description = urlAt === 0 ? rest[1] : rest[2];
    plan.items.push({
      kind: 'widget',
      widget: TILE,
      ...(parent ? { parent } : {}),
      options: {
        name: name.slice(0, MAX_NAME),
        url,
        ...(icon ? { icon } : {}),
        ...(description ? { description: description.slice(0, 200) } : {}),
      },
      w: 2,
      h: 1,
    });
    plan.apps++;
  });
  return plan;
}

// ---- Homarr ------------------------------------------------------------------------------

interface HomarrShape {
  location?: { x?: number; y?: number };
  size?: { width?: number; height?: number };
}
interface HomarrArea {
  type?: string;
  properties?: { id?: string };
}
interface HomarrApp {
  name?: string;
  url?: string;
  appearance?: { iconUrl?: string };
  network?: { enabledStatusChecker?: boolean };
  behaviour?: { externalUrl?: string; isOpeningNewTab?: boolean; tooltipDescription?: string };
  area?: HomarrArea;
  shape?: { lg?: HomarrShape };
}
interface HomarrWidget {
  type?: string;
  properties?: Record<string, unknown>;
  area?: HomarrArea;
  shape?: { lg?: HomarrShape };
}
interface HomarrConfig {
  categories?: { id?: string; name?: string; position?: number }[];
  apps?: HomarrApp[];
  widgets?: HomarrWidget[];
}

/** Homarr widget types Colony's Essentials covers, and how their settings carry over. */
const WIDGETS: Record<
  string,
  { key: string; options: (p: Record<string, unknown>) => Record<string, unknown> | null }
> = {
  date: {
    key: 'essentials.clock',
    options: (p) => ({ timeFormat: p.display24HourFormat === false ? '12h' : 'global' }),
  },
  weather: {
    key: 'essentials.weather',
    options: (p) => {
      const loc = (p.location ?? {}) as { name?: string; latitude?: number; longitude?: number };
      return {
        ...(loc.name ? { place: String(loc.name).slice(0, 100) } : {}),
        ...(typeof loc.latitude === 'number' ? { latitude: loc.latitude } : {}),
        ...(typeof loc.longitude === 'number' ? { longitude: loc.longitude } : {}),
        ...(p.displayInFahrenheit === true ? { unit: 'F' } : {}),
      };
    },
  },
  rss: {
    key: 'essentials.rss',
    options: (p) => {
      const feeds = Array.isArray(p.rssFeedUrl) ? p.rssFeedUrl : [p.rssFeedUrl];
      const url = feeds.map(cleanUrl).find(Boolean);
      return url ? { url } : null;
    },
  },
  iframe: {
    key: 'essentials.iframe',
    options: (p) => {
      const url = cleanUrl(p.embedUrl);
      return url ? { url } : null;
    },
  },
  bookmark: {
    key: 'essentials.bookmarks',
    options: (p) => {
      const items = Array.isArray(p.items) ? (p.items as Record<string, unknown>[]) : [];
      const lines = items
        .map((b) => {
          const url = cleanUrl(b.href);
          return url ? `${String(b.name ?? nameFrom(url)).replace(/\|/g, ' ')} | ${url}` : null;
        })
        .filter(Boolean);
      return lines.length ? { links: lines.join('\n').slice(0, 10_000) } : null;
    },
  },
  notebook: {
    key: 'essentials.notes',
    options: (p) => (typeof p.content === 'string' ? { text: p.content.slice(0, 20_000) } : {}),
  },
};

const snap = (n: unknown, lo: number, hi: number, d: number) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;

const order = (a: { shape?: { lg?: HomarrShape } }, b: { shape?: { lg?: HomarrShape } }) => {
  const pa = a.shape?.lg?.location ?? {};
  const pb = b.shape?.lg?.location ?? {};
  return (pa.y ?? 0) - (pb.y ?? 0) || (pa.x ?? 0) - (pb.x ?? 0);
};

/**
 * A Homarr board configuration (the JSON from Homarr's classic `data/configs` folder, or its
 * "export" download). Categories become sections, apps become tiles, and the widgets
 * Essentials covers come along; positions follow Homarr's order. `installed` is the set of
 * widget keys this Colony has: anything else is listed as skipped.
 */
export function parseHomarr(json: unknown, installed: Set<string>): ImportPlan {
  const plan: ImportPlan = { items: [], apps: 0, sections: 0, widgets: 0, skipped: [] };
  if (!json || typeof json !== 'object')
    throw new Error("That isn't a Homarr configuration (expected a JSON object).");
  const c = json as HomarrConfig;
  if (!Array.isArray(c.apps) && !Array.isArray(c.widgets))
    throw new Error("That isn't a Homarr configuration: it has no apps or widgets.");

  const sectionRef = new Map<string, string>();
  const categories = [...(c.categories ?? [])].sort(
    (a, b) => (a.position ?? 0) - (b.position ?? 0),
  );
  const parentOf = (area?: HomarrArea) => {
    if (area?.type === 'category' && area.properties?.id) return sectionRef.get(area.properties.id);
    return undefined;
  };

  // Top-level things (Homarr's "wrappers") first, then each category as a section.
  const top = <T extends { area?: HomarrArea }>(xs: T[]) =>
    xs.filter((x) => x.area?.type !== 'category' && x.area?.type !== 'sidebar');
  const inCat = <T extends { area?: HomarrArea }>(xs: T[], id: string) =>
    xs.filter((x) => x.area?.type === 'category' && x.area.properties?.id === id);
  const apps = (c.apps ?? []).filter(Boolean);
  const widgets = (c.widgets ?? []).filter(Boolean);

  const addApp = (a: HomarrApp) => {
    const url = cleanUrl(a.behaviour?.externalUrl) ?? cleanUrl(a.url);
    if (!url) {
      plan.skipped.push(`App "${a.name ?? '?'}": no usable address.`);
      return;
    }
    const internal = cleanUrl(a.url);
    const icon = iconRef(a.appearance?.iconUrl);
    const size = a.shape?.lg?.size ?? {};
    const parent = parentOf(a.area);
    plan.items.push({
      kind: 'widget',
      widget: TILE,
      ...(parent ? { parent } : {}),
      options: {
        name: (a.name || nameFrom(url)).slice(0, MAX_NAME),
        url,
        ...(icon ? { icon } : {}),
        ...(a.behaviour?.tooltipDescription
          ? { description: a.behaviour.tooltipDescription.slice(0, 200) }
          : {}),
        open: a.behaviour?.isOpeningNewTab === false ? 'same' : 'tab',
        status: a.network?.enabledStatusChecker !== false,
        ...(internal && internal !== url ? { checkUrl: internal } : {}),
      },
      w: snap(size.width, 1, 4, 1),
      h: snap(size.height, 1, 2, 1),
    });
    plan.apps++;
  };

  const addWidget = (wd: HomarrWidget) => {
    const map = WIDGETS[wd.type ?? ''];
    if (!map) {
      plan.skipped.push(`Widget "${wd.type ?? '?'}": Colony has no equivalent yet.`);
      return;
    }
    if (!installed.has(map.key)) {
      plan.skipped.push(`Widget "${wd.type}": install the module that provides ${map.key}.`);
      return;
    }
    const options = map.options(wd.properties ?? {});
    if (!options) {
      plan.skipped.push(`Widget "${wd.type}": its settings couldn't be read.`);
      return;
    }
    const size = wd.shape?.lg?.size ?? {};
    const parent = parentOf(wd.area);
    plan.items.push({
      kind: 'widget',
      widget: map.key,
      ...(parent ? { parent } : {}),
      options: options as NewBoardItem['options'],
      w: snap(size.width, 1, 12, 2),
      h: snap(size.height, 1, 8, 2),
    });
    plan.widgets++;
  };

  const both = (xs: (HomarrApp | HomarrWidget)[], isApp: Set<unknown>) =>
    [...xs].sort(order).forEach((x) => (isApp.has(x) ? addApp(x as HomarrApp) : addWidget(x)));
  const appSet = new Set<unknown>(apps);

  both([...top(apps), ...top(widgets)], appSet);
  for (const cat of categories) {
    if (!cat.id) continue;
    const ref = `cat:${cat.id}`;
    sectionRef.set(cat.id, ref);
    plan.items.push({
      ref,
      kind: 'section',
      title: (cat.name || 'Section').slice(0, 100),
      w: 12,
      h: 1,
    });
    plan.sections++;
    both([...inCat(apps, cat.id), ...inCat(widgets, cat.id)], appSet);
  }
  const sidebar = [...apps, ...widgets].filter((x) => x.area?.type === 'sidebar').length;
  if (sidebar) plan.skipped.push(`${sidebar} item(s) in Homarr's sidebars: add them by hand.`);
  return plan;
}
