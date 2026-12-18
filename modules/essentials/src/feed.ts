/**
 * RSS 2.0, RSS 1.0 (RDF) and Atom, read with a few regular expressions: the worker has no DOM,
 * and feeds only need titles, links, dates and a short summary. Never throws on odd input;
 * returns what it could read.
 */

export interface FeedItem {
  title: string;
  link: string | null;
  /** ISO date, when the feed gives one we can read. */
  date: string | null;
  summary: string | null;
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

/** Element text: CDATA unwrapped, tags removed (for HTML summaries), entities decoded. */
function text(raw: string | undefined): string {
  if (!raw) return '';
  let s = raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  // Escaped HTML inside the element (common in RSS descriptions): decode, then strip.
  if (/&lt;\/?[a-z]/i.test(s)) s = decodeEntities(s);
  s = s
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/p>/gi, ' ')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(s).replace(/\s+/g, ' ').trim();
}

function child(block: string, ...names: string[]): string | undefined {
  for (const n of names) {
    const m = new RegExp(`<${n}(?:\\s[^>]*)?>([\\s\\S]*?)</${n}>`, 'i').exec(block);
    if (m) return m[1];
  }
  return undefined;
}

function atomLink(block: string): string | null {
  const links = [...block.matchAll(/<link\b([^>]*?)\/?>/gi)].map((m) => m[1] ?? '');
  const attr = (a: string, name: string) =>
    new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(a);
  const pick =
    links.find((a) => {
      const rel = attr(a, 'rel');
      return !rel || (rel[2] ?? rel[3]) === 'alternate';
    }) ?? links[0];
  if (pick === undefined) return null;
  const href = attr(pick, 'href');
  return href ? decodeEntities(href[2] ?? href[3] ?? '') : null;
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

export function parseFeed(xml: string, baseUrl?: string, max = 50): Feed {
  const isAtom = /<feed[\s>]/i.test(xml) && !/<rss[\s>]/i.test(xml);
  const blocks = [
    ...xml.matchAll(isAtom ? /<entry\b[\s\S]*?<\/entry>/gi : /<item\b[\s\S]*?<\/item>/gi),
  ]
    .map((m) => m[0])
    .slice(0, max);
  // The channel's own title and link come before the first item.
  const first = xml.search(isAtom ? /<entry\b/i : /<item\b/i);
  const head = first > 0 ? xml.slice(0, first) : xml;
  const feedLink = isAtom ? atomLink(head) : text(child(head, 'link'));

  const items = blocks.map((b): FeedItem => {
    const link = isAtom ? atomLink(b) : text(child(b, 'link')) || text(child(b, 'guid'));
    const summary = text(child(b, 'summary', 'description', 'content', 'content:encoded'));
    return {
      title: text(child(b, 'title')).slice(0, 300) || '(untitled)',
      link: safeUrl(link, baseUrl),
      date: isoDate(child(b, 'pubDate', 'published', 'updated', 'dc:date')),
      summary: summary ? summary.slice(0, 400) : null,
    };
  });
  return {
    title: text(child(head, 'title')).slice(0, 200) || null,
    link: safeUrl(feedLink, baseUrl),
    items,
  };
}
