/**
 * Just enough XML for SOAP answers: elements, attributes and text. Namespace prefixes of
 * elements are dropped. No DTDs or entities beyond the standard five and character codes.
 */
export interface Node {
  name: string;
  attrs: Record<string, string>;
  kids: Node[];
  /** Its own text; that of elements in it isn't included. */
  text: string;
}

const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

const decode = (s: string) =>
  s.replace(/&(#x?[0-9a-f]{1,6}|[a-z]{2,4});/gi, (whole, e: string) => {
    if (!e.startsWith('#')) return NAMED[e] ?? whole;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });

export const escape = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The document, as a node with the root element in `kids`; what isn't XML gives an empty one. */
export function parse(xml: string): Node {
  const doc: Node = { name: '', attrs: {}, kids: [], text: '' };
  const open = [doc];
  const pieces = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<([^>]*)>|([^<]+)/g;
  for (const [, raw, tag, text] of xml.matchAll(pieces)) {
    const top = open.at(-1)!;
    if (raw !== undefined) {
      top.text += raw;
    } else if (text !== undefined) {
      top.text += decode(text);
    } else if (tag === undefined) {
      continue; // A comment.
    } else if (tag.startsWith('/')) {
      if (open.length > 1) open.pop();
    } else if (!/^[?!]/.test(tag)) {
      const name = /^[^\s/]+/.exec(tag)?.[0] ?? '';
      const node: Node = { name: name.replace(/^.*:/, ''), attrs: {}, kids: [], text: '' };
      for (const m of tag
        .slice(name.length)
        .matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        node.attrs[m[1]!] = decode(m[2] ?? m[3] ?? '');
      }
      top.kids.push(node);
      if (!tag.endsWith('/')) open.push(node);
    }
  }
  return doc;
}

/** The first element on a path of names. */
export function at(n: Node | undefined | null, ...path: string[]): Node | null {
  let here = n ?? null;
  for (const name of path) here = here?.kids.find((k) => k.name === name) ?? null;
  return here;
}
export const all = (n: Node | undefined | null, name: string) =>
  n?.kids.filter((k) => k.name === name) ?? [];
export const textAt = (n: Node | undefined | null, ...path: string[]) =>
  at(n, ...path)?.text.trim() || null;
