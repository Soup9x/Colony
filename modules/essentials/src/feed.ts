/**
 * RSS 2.0, RSS 1.0 (RDF) and Atom, read with forward scans: the worker has no DOM, and feeds
 * only need titles, links, dates and a short summary. Never throws on odd input; returns
 * what it could read, in time linear in the input.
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

const MAX_LINKS = 50;
const MAX_ATTRS = 4000;

function atomLink(block: string): string | null {
  // The attributes of each <link …>.
  const links: string[] = [];
  const open = /<link\b/gi;
  for (let m = open.exec(block); m && links.length < MAX_LINKS; m = open.exec(block)) {
    const gt = block.indexOf('>', open.lastIndex);
    if (gt < 0) break;
    links.push(block.slice(open.lastIndex, Math.min(gt, open.lastIndex + MAX_ATTRS)));
    open.lastIndex = gt + 1;
  }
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
  const blocks = elements(xml, isAtom ? 'entry' : 'item', max);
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
