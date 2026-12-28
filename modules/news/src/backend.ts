import { defineModule, type Json, type Sdk } from '@colony/sdk';
import { decodeBody, findFeed, looksLikeFeed, parseFeed, type FeedItem } from './feed.ts';

/**
 * News: headlines from the sites an admin lists in a widget, merged into one list. A site may be
 * given by its own address; its page then says where the feed is. What was read is kept in
 * memory and shared by all widgets, so a site is asked once in 10 minutes at most.
 */

export interface NewsItem extends FeedItem {
  /** Which entry of `sites` it is from. */
  site: number;
}

export interface NewsSite {
  name: string;
  /** What is wrong with it now; its last headlines stay. */
  problem: string | null;
  /** Not read yet. */
  pending: boolean;
}

export interface NewsData {
  sites: NewsSite[];
  items: NewsItem[];
  /** Headlines left out because of the words to hide. */
  hidden: number;
}

const FRESH_MS = 10 * 60_000;
const RETRY_MS = 2 * 60_000;
const MAX_RETRY_MS = 6 * 3_600_000;
const FORGET_MS = 24 * 3_600_000;
const FETCH_MS = 8_000;
/** How long a widget waits; what arrives later is there at its next refresh. */
const WAIT_MS = 10_000;
/** Below Colony's limit of 10 requests at a time for a module. */
const AT_ONCE = 6;
const MAX_SITES = 20;
const ACCEPT =
  'application/rss+xml, application/atom+xml, application/feed+json, application/xml;q=0.9, text/html;q=0.8, */*;q=0.5';

interface Entry extends FeedItem {
  /** For the order: undated headlines are spread over the past in the order of their feed. */
  time: number;
}

interface Source {
  /** Where the feed turned out to be. */
  feed: string | null;
  name: string;
  entries: Entry[];
  read: boolean;
  problem: string | null;
  failures: number;
  /** For "only if it changed". */
  tags: Record<string, string>;
  next: number;
  used: number;
  running: Promise<void> | null;
}

/** Something to tell the person, as it is. */
class Problem extends Error {
  constructor(
    message: string,
    readonly retryMs = 0,
  ) {
    super(message);
  }
}

const strings = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '') : [];
const bareHost = (u: URL) => u.hostname.replace(/^www\./, '');

function webAddress(s: string): URL | null {
  try {
    const u = new URL(s);
    return /^https?:\/\//i.test(s) ? u : null;
  } catch {
    return null;
  }
}

/** "The Verge - All Posts" → "The Verge" */
function siteName(title: string | null, fallback: string): string {
  const name = title
    ?.replace(
      /\s*[-–—|:»]\s*(?:all (?:posts|content|stories|news)|rss(?: feed)?|home(?: ?page)?)$/i,
      '',
    )
    .replace(/\s+rss(?: feed)?$/i, '')
    .trim();
  return (name || fallback).slice(0, 60);
}

/**
 * The feed's address as Colony may open it: only hosts the admin entered are allowed, though
 * those may redirect. A site entered without its "www." (or as http) can be asked for the same
 * path under the name that was entered.
 */
function reachable(feed: string, entered: URL): string {
  const u = new URL(feed);
  if (u.host === entered.host && u.protocol === entered.protocol) return feed;
  if (bareHost(u) === bareHost(entered)) return entered.origin + u.pathname + u.search;
  throw new Problem(`Its feed is at another address. Enter this one instead: ${feed}`);
}

/** "Retry-After", in seconds or as a date. */
function retryAfter(v: string | undefined, now: number): number {
  if (!v) return 0;
  const ms = /^\d+$/.test(v) ? Number(v) * 1000 : Date.parse(v) - now;
  return ms > 0 ? Math.min(ms, MAX_RETRY_MS) : 0;
}

async function get(sdk: Sdk, url: string, headers: Record<string, string> = {}) {
  let r;
  try {
    r = await sdk.http.fetch(url, {
      headers: { accept: ACCEPT, ...headers },
      timeoutMs: FETCH_MS,
      // Bytes, as not every feed is UTF-8.
      encoding: 'base64',
    });
  } catch (err) {
    const code = (err as { code?: string }).code;
    sdk.log.warn('Could not read a site', { host: new URL(url).host, code: code ?? '' });
    throw new Problem(
      code === 'ERR_TIMEOUT'
        ? 'It didn’t answer in time.'
        : code === 'ERR_TOO_LARGE'
          ? 'Its answer is too large to read (more than 5 MB).'
          : code === 'ERR_PERMISSION'
            ? 'Colony isn’t allowed to open this address.'
            : 'Colony can’t reach it.',
    );
  }
  if (r.status === 304) return null;
  if (!r.ok) {
    const why =
      r.status === 404 || r.status === 410
        ? 'There is nothing at this address'
        : r.status === 429
          ? 'It wants to be asked less often'
          : r.status >= 500
            ? 'It has a problem of its own'
            : 'It refused Colony';
    throw new Problem(
      `${why} (HTTP ${r.status}).`,
      retryAfter(r.headers['retry-after'], Date.now()),
    );
  }
  return {
    body: decodeBody(Buffer.from(r.body, 'base64'), r.headers['content-type']),
    headers: r.headers,
  };
}

async function read(sdk: Sdk, address: string, s: Source): Promise<void> {
  const entered = webAddress(address);
  if (!entered) throw new Problem('Enter its full address, starting with https://.');
  let from = s.feed ?? address;
  let answer = await get(sdk, from, s.tags);
  if (!answer) return; // nothing new
  if (!looksLikeFeed(answer.body)) {
    const feed = s.feed ? null : findFeed(answer.body, address);
    if (!feed)
      throw new Problem('No feed found there. Look for “RSS” on the site and enter that address.');
    from = reachable(feed, entered);
    answer = await get(sdk, from);
    if (!answer || !looksLikeFeed(answer.body))
      throw new Problem('The feed its page names isn’t one Colony can read.');
  }
  let parsed;
  try {
    parsed = parseFeed(answer.body, from);
  } catch {
    throw new Problem('Its feed is damaged.');
  }
  const now = Date.now();
  s.feed = from;
  s.name = siteName(parsed.title, bareHost(entered));
  s.entries = parsed.items.map((i, n) => {
    // A date in the future is a mistake (often a time zone): don't let it lead for hours.
    const at = i.date ? Math.min(Date.parse(i.date), now) : now - (n + 1) * 3 * 3_600_000;
    return { ...i, date: i.date && new Date(at).toISOString(), time: at };
  });
  const { etag, 'last-modified': modified } = answer.headers;
  s.tags = {
    ...(etag ? { 'if-none-match': etag } : {}),
    ...(modified ? { 'if-modified-since': modified } : {}),
  };
}

/** Whole words, whatever their case. */
function hides(words: string[]): (title: string) => boolean {
  if (!words.length) return () => false;
  const any = words.map((w) => w.trim().replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&')).join('|');
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${any})(?![\\p{L}\\p{N}])`, 'iu');
  return (title) => re.test(title);
}

function reader() {
  const sources = new Map<string, Source>();
  let active = 0;
  const waiting: (() => void)[] = [];
  const turn = async (fn: () => Promise<void>) => {
    if (active >= AT_ONCE) await new Promise<void>((go) => waiting.push(go));
    else active++;
    try {
      await fn();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };

  const refresh = async (sdk: Sdk, address: string, s: Source) => {
    try {
      await read(sdk, address, s);
      s.read = true;
      s.problem = null;
      s.failures = 0;
      s.next = Date.now() + FRESH_MS;
    } catch (err) {
      const p = err instanceof Problem ? err : null;
      if (!p) sdk.log.error('Reading a site failed', { error: String(err) });
      s.problem = p?.message ?? 'Colony couldn’t read it.';
      // The feed may have moved: start from the site's own address next time.
      s.feed = null;
      s.tags = {};
      s.next = Date.now() + Math.max(p?.retryMs ?? 0, RETRY_MS * Math.min(++s.failures, 15));
    }
  };

  return async (sdk: Sdk, addresses: string[]): Promise<Source[]> => {
    const now = Date.now();
    for (const [k, s] of sources) if (now - s.used > FORGET_MS) sources.delete(k);
    const wanted = addresses.map((address) => {
      let s = sources.get(address);
      if (!s) {
        const u = webAddress(address);
        s = {
          feed: null,
          name: u ? bareHost(u) : address.slice(0, 60),
          entries: [],
          read: false,
          problem: null,
          failures: 0,
          tags: {},
          next: 0,
          used: now,
          running: null,
        };
        sources.set(address, s);
      }
      s.used = now;
      if (!s.running && s.next <= now) {
        const it = s;
        it.running = turn(() => refresh(sdk, address, it)).finally(() => {
          it.running = null;
        });
      }
      return s;
    });
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(wanted.map((s) => s.running)),
      new Promise((done) => (timer = setTimeout(done, WAIT_MS))),
    ]);
    clearTimeout(timer);
    return wanted;
  };
}

const whole = (v: unknown, fallback: number, max: number) =>
  Math.min(max, Math.max(1, Math.floor(Number(v)) || fallback));

function combine(sources: Source[], o: Record<string, unknown>): NewsData {
  const hidden = hides(strings(o.hideWords));
  let left = 0;
  const all = sources.flatMap((s, site) =>
    s.entries
      .filter((e) => {
        if (!hidden(e.title)) return true;
        left++;
        return false;
      })
      .sort((a, b) => b.time - a.time)
      .slice(0, whole(o.perSite, 8, 50))
      .map((e) => ({ ...e, site })),
  );
  const links = new Set<string>();
  const titles = new Map<string, number>();
  const items = all
    .sort((a, b) => b.time - a.time)
    // A story shows once: by its address, and by its title when another site has it too. (One
    // site may well use a title again: "Update released".)
    .filter((e) => {
      const title = e.title.toLowerCase();
      if ((e.link && links.has(e.link)) || (titles.get(title) ?? e.site) !== e.site) return false;
      if (e.link) links.add(e.link);
      titles.set(title, e.site);
      return true;
    })
    .slice(0, whole(o.maxTotal, 30, 100))
    .map(({ time: _time, ...e }) => e);
  return {
    sites: sources.map((s) => ({
      name: s.name,
      problem: s.problem,
      pending: !s.read && !s.problem,
    })),
    items,
    hidden: left,
  };
}

const readSites = reader();

export default defineModule({
  widgets: {
    async headlines(o, { sdk }) {
      const sites = [...new Set(strings(o.urls).map((s) => s.trim()))].slice(0, MAX_SITES);
      return combine(await readSites(sdk, sites), o) as unknown as Json;
    },
  },
  mock: {
    widgets: {
      headlines: () => {
        const at = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
        const story = (site: number, h: number, title: string, summary: string): NewsItem => ({
          site,
          title,
          summary,
          link: 'https://example.com/',
          date: at(h),
          image: null,
        });
        return {
          sites: ['Example News', 'Homelab Weekly'].map((name) => ({
            name,
            problem: null,
            pending: false,
          })),
          items: [
            story(
              0,
              0.4,
              'City opens its new riverside park',
              'Three years of work, one long picnic.',
            ),
            story(1, 2, 'A quiet server for under 100 dollars', 'Small, cool and fast enough.'),
            story(
              0,
              5,
              'Trains run through the night from Friday',
              'Every half hour on two lines.',
            ),
          ],
          hidden: 0,
        } satisfies NewsData as unknown as Json;
      },
    },
  },
});
