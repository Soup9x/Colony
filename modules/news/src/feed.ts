/**
 * News feeds as one shape: RSS 2.0, RSS 1.0 (RDF), Atom and JSON Feed, and finding the feed a web
 * page names. The XML part follows modules/essentials/src/feed.ts (modules don't share code) and
 * adds pictures. The worker has no DOM: everything is read with forward scans, never throws on odd
 * XML, and takes time linear in the input.
 */

export interface FeedItem {
  title: string;
  link: string | null;
  /** ISO date, when the feed gives one we can read. */
  date: string | null;
  summary: string | null;
  image: string | null;
}

export interface Feed {
  title: string | null;
  link: string | null;
  items: FeedItem[];
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/*
 * Everything below scans forward only. Lazy patterns like `<item[\s\S]*?</item>` rescan to
 * the end of the input from every opening tag that has no closing one, so a feed of a few
 * hundred thousand unclosed tags would keep the worker busy for minutes.
 */

/** `<![CDATA[x]]>` → `x`. An unclosed section is left as it is. */
function unwrapCdata(s: string): string {
  const OPEN = '<![CDATA[';
  let at = s.indexOf(OPEN);
  if (at < 0) return s;
  let out = '';
  let pos = 0;
  while (at >= 0) {
    const end = s.indexOf(']]>', at + OPEN.length);
    if (end < 0) break;
    out += s.slice(pos, at) + s.slice(at + OPEN.length, end);
    pos = end + 3;
    at = s.indexOf(OPEN, pos);
  }
  return out + s.slice(pos);
}

/** Removes `<script>…</script>` and `<style>…</style>`; an unclosed one takes the rest. */
function dropScripts(s: string): string {
  const open = /<(script|style)\b/gi;
  let out = '';
  let pos = 0;
  for (let m = open.exec(s); m; m = open.exec(s)) {
    out += s.slice(pos, m.index);
    const close = new RegExp(`</${m[1]!}>`, 'gi');
    close.lastIndex = open.lastIndex;
    if (!close.exec(s)) return out;
    pos = open.lastIndex = close.lastIndex;
  }
  return out + s.slice(pos);
}

/** Removes `<…>` tags. A `<` with no `>` after it is text. */
function dropTags(s: string): string {
  let out = '';
  let pos = 0;
  for (let at = s.indexOf('<'); at >= 0; at = s.indexOf('<', pos)) {
    const end = s.indexOf('>', at + 1);
    if (end < 0) break;
    out += s.slice(pos, at);
    pos = end + 1;
  }
  return out + s.slice(pos);
}

/** Element text: CDATA unwrapped, tags removed (for HTML summaries), entities decoded. */
function text(raw: string | undefined): string {
  if (!raw) return '';
  let s = unwrapCdata(raw);
  // Escaped HTML inside the element (common in RSS descriptions): decode, then strip.
  if (/&lt;\/?[a-z]/i.test(s)) s = decodeEntities(s);
  s = dropTags(dropScripts(s).replace(/<br\s*\/?>|<\/p>/gi, ' '));
  return decodeEntities(s).replace(/\s+/g, ' ').trim();
}

/** The content of the first `<name …>…</name>` in `block`, for the first name that has one. */
function child(block: string, ...names: string[]): string | undefined {
  for (const n of names) {
    const open = new RegExp(`<${n}(?=[\\s>])`, 'gi');
    const close = new RegExp(`</${n}>`, 'gi');
    for (let m = open.exec(block); m; m = open.exec(block)) {
      const gt = block.indexOf('>', open.lastIndex);
      if (gt < 0) break;
      close.lastIndex = gt + 1;
      const end = close.exec(block);
      if (!end) break; // no closing tag from here on: none for a later opening tag either
      return block.slice(gt + 1, end.index);
    }
  }
  return undefined;
}

/** Up to `max` whole `<name …>…</name>` elements. */
function elements(xml: string, name: string, max: number): string[] {
  const open = new RegExp(`<${name}\\b`, 'gi');
  const close = new RegExp(`</${name}>`, 'gi');
  const out: string[] = [];
  while (out.length < max) {
    const m = open.exec(xml);
    if (!m) break;
    close.lastIndex = open.lastIndex;
    if (!close.exec(xml)) break;
    out.push(xml.slice(m.index, close.lastIndex));
    open.lastIndex = close.lastIndex;
  }
  return out;
}

const MAX_TAGS = 50;
const MAX_ATTRS = 4000;

/** The attributes of each `<name …>`, as text, up to `max` of them. */
function tags(block: string, name: string, max = MAX_TAGS): string[] {
  const out: string[] = [];
  const open = new RegExp(`<${name}(?=[\\s/>])`, 'gi');
  for (let m = open.exec(block); m && out.length < max; m = open.exec(block)) {
    const gt = block.indexOf('>', open.lastIndex);
    if (gt < 0) break;
    out.push(block.slice(open.lastIndex, Math.min(gt, open.lastIndex + MAX_ATTRS)));
    open.lastIndex = gt + 1;
  }
  return out;
}

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(
    attrs,
  );
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '').trim() : null;
}

function atomLink(block: string): string | null {
  const links = tags(block, 'link');
  const pick = links.find((a) => (attr(a, 'rel') ?? 'alternate') === 'alternate') ?? links[0];
  return pick === undefined ? null : attr(pick, 'href');
}

function safeUrl(s: string | null | undefined, base?: string): string | null {
  if (!s) return null;
  try {
    const u = new URL(s.trim(), base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function isoDate(s: string | undefined): string | null {
  const t = text(s);
  if (!t) return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const MIN_WIDTH = 400;
const IMAGE_FILE = /\.(?:jpe?g|png|webp|gif|avif)(?:$|\?)/i;
/** Longest piece of an item's HTML to look through for a picture. */
const MAX_HTML = 100_000;

/** The item's picture: the one the feed names, else the first in its text. */
function picture(block: string): string | null {
  const media = [...tags(block, 'media:content'), ...tags(block, 'media:thumbnail')]
    .map((a) => ({
      url: attr(a, 'url'),
      kind: attr(a, 'medium') ?? attr(a, 'type'),
      width: Number(attr(a, 'width')) || 0,
    }))
    .filter(
      (m) => m.url && (m.kind ? m.kind.startsWith('image') : !/\.(mp4|mp3|m3u8)/i.test(m.url)),
    );
  if (media.length) {
    // Feeds often list several sizes: the smallest that is still sharp, else the largest.
    const enough = media.filter((m) => m.width >= MIN_WIDTH).sort((a, b) => a.width - b.width);
    return (enough[0] ?? media.sort((a, b) => b.width - a.width)[0])!.url;
  }
  const file = tags(block, 'enclosure').find(
    (a) => attr(a, 'type')?.startsWith('image') || IMAGE_FILE.test(attr(a, 'url') ?? ''),
  );
  if (file) return attr(file, 'url');
  const named = tags(block, 'itunes:image', 1)[0];
  if (named) return attr(named, 'href');
  const html = child(block, 'content:encoded', 'content', 'description', 'summary');
  return html ? firstImage(html) : null;
}

function firstImage(raw: string): string | null {
  let html = unwrapCdata(raw.slice(0, MAX_HTML));
  if (/&lt;img/i.test(html)) html = decodeEntities(html);
  const img = tags(html, 'img', 5).find(
    // Not the invisible ones that count readers.
    (a) => attr(a, 'src') && !['0', '1'].includes(attr(a, 'width') ?? attr(a, 'height') ?? ''),
  );
  return img ? attr(img, 'src') : null;
}

const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** Tidy one item: posts without a title (microblogs) go by their text. */
function item(
  title: string,
  summary: string,
  rest: { link: string | null; date: string | null; image: string | null },
): FeedItem {
  // Hacker News feeds give only addresses and points there.
  const same =
    !title || summary === title || summary.length < 20 || summary.startsWith('Article URL: ');
  return {
    title: cut(title || summary || '(untitled)', 300),
    summary: same ? null : cut(summary, 300),
    ...rest,
  };
}

export const looksLikeFeed = (body: string) =>
  /<(?:rss|feed|rdf:RDF)[\s>]/i.test(body.slice(0, 5000)) ||
  (/^\s*\{/.test(body) && body.slice(0, 5000).includes('jsonfeed.org/version'));

export function parseFeed(body: string, baseUrl: string, max = 50): Feed {
  return /^\s*\{/.test(body) ? parseJson(body, baseUrl, max) : parseXml(body, baseUrl, max);
}

function parseXml(xml: string, baseUrl: string, max: number): Feed {
  const isAtom = /<feed[\s>]/i.test(xml.slice(0, 5000)) && !/<rss[\s>]/i.test(xml.slice(0, 5000));
  const blocks = elements(xml, isAtom ? 'entry' : 'item', max);
  // The channel's own title and link come before the first item.
  const first = xml.search(isAtom ? /<entry\b/i : /<item\b/i);
  const head = first > 0 ? xml.slice(0, first) : xml;
  const home = safeUrl(isAtom ? atomLink(head) : text(child(head, 'link')), baseUrl);
  return {
    title: text(child(head, 'title')).slice(0, 200) || null,
    link: home,
    items: blocks.map((b) => {
      const link = isAtom ? atomLink(b) : text(child(b, 'link')) || text(child(b, 'guid'));
      return item(
        text(child(b, 'title')),
        text(child(b, 'summary', 'description', 'content', 'content:encoded', 'media:description')),
        {
          link: safeUrl(link, home ?? baseUrl),
          date: isoDate(child(b, 'pubDate', 'published', 'updated', 'dc:date')),
          image: safeUrl(picture(b), home ?? baseUrl),
        },
      );
    }),
  };
}

function parseJson(body: string, baseUrl: string, max: number): Feed {
  const d = JSON.parse(body) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
  const items = Array.isArray(d.items) ? (d.items as unknown[]) : [];
  return {
    title: text(str(d.title)).slice(0, 200) || null,
    link: safeUrl(str(d.home_page_url), baseUrl),
    items: items
      .filter((i): i is Record<string, unknown> => typeof i === 'object' && i !== null)
      .slice(0, max)
      .map((i) =>
        item(
          text(str(i.title)),
          text(str(i.summary) ?? str(i.content_text) ?? str(i.content_html)),
          {
            link: safeUrl(str(i.url) ?? str(i.external_url), baseUrl),
            date: isoDate(str(i.date_published) ?? str(i.date_modified)),
            image: safeUrl(
              str(i.image) ?? str(i.banner_image) ?? firstImage(str(i.content_html) ?? ''),
              baseUrl,
            ),
          },
        ),
      ),
  };
}

/** The feed a web page names in its `<link rel="alternate">` tags, not the one of its comments. */
export function findFeed(html: string, pageUrl: string): string | null {
  const feeds = tags(html, 'link', 500).filter(
    (a) =>
      /\balternate\b/i.test(attr(a, 'rel') ?? '') &&
      /^application\/(?:rss\+xml|atom\+xml|feed\+json)/i.test(attr(a, 'type') ?? ''),
  );
  const pick = feeds.find((a) => !/comment/i.test(attr(a, 'title') ?? '')) ?? feeds[0];
  return pick === undefined ? null : safeUrl(attr(pick, 'href'), pageUrl);
}

/** Bytes to text in the encoding the answer or the document itself names; UTF-8 otherwise. */
export function decodeBody(bytes: Uint8Array, contentType = ''): string {
  const start = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  const named =
    /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ??
    /<\?xml[^>]*\bencoding\s*=\s*["']([\w-]+)/i.exec(start)?.[1] ??
    /<meta[^>]*\bcharset\s*=\s*["']?([\w-]+)/i.exec(start)?.[1];
  try {
    return new TextDecoder(named ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes); // an encoding nobody knows
  }
}
