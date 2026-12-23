/**
 * The Markdown models write, as DOM nodes (never HTML strings, so an answer can't inject
 * markup): paragraphs, headings, lists, tables, quotes, code, bold, italic and links. Links go
 * to http(s) only, and images become links: showing one would send whatever the model put in
 * its address to that site.
 */

const el = (tag: string, cls = '') => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
};

export function renderInline(text: string, into: Node): void {
  const re =
    /(`+)(.+?)\1(?!`)|!?\[([^\]]*)\]\((https?:\/\/[^)\s]+)[^)]*\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"*])|\*\*(.+?)\*\*|\*([^*\s](?:[^*]*[^*\s])?)\*/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    into.appendChild(document.createTextNode(text.slice(last, m.index)));
    last = m.index + m[0].length;
    if (m[2] !== undefined) {
      const code = el('code');
      code.textContent = m[2].length > 2 ? m[2].replace(/^ (.*) $/, '$1') : m[2];
      into.appendChild(code);
    } else if (m[4] !== undefined || m[5] !== undefined) {
      const a = el('a') as HTMLAnchorElement;
      a.href = m[4] ?? m[5]!;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = m[3] || a.href;
      // Where it goes, whatever the text says.
      a.title = a.href;
      into.appendChild(a);
    } else {
      const e = el(m[6] !== undefined ? 'strong' : 'em');
      renderInline(m[6] ?? m[7]!, e);
      into.appendChild(e);
    }
  }
  into.appendChild(document.createTextNode(text.slice(last)));
}

const FENCE = /^\s*(```+|~~~+)/;
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((c) => c.trim());

function table(rows: string[]): HTMLElement {
  const box = el('div', 'table');
  const t = el('table');
  const width = cells(rows[0]!).length;
  rows.forEach((row, i) => {
    const tr = el('tr');
    const cols = cells(row);
    for (let c = 0; c < width; c++) {
      const cell = el(i ? 'td' : 'th');
      renderInline(cols[c] ?? '', cell);
      tr.appendChild(cell);
    }
    t.appendChild(tr);
  });
  box.appendChild(t);
  return box;
}

export function renderMarkdown(src: string): DocumentFragment {
  const out = document.createDocumentFragment();
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  let para: HTMLElement | null = null;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    const item = RULE.test(line) ? null : ITEM.exec(line);
    const heading = /^\s*(#{1,6})\s+(.*?)\s*#*$/.exec(line);
    const next = lines[i + 1];
    let block: HTMLElement | null = null;
    if (fence) {
      // An open fence is code to the end: the answer is still being written.
      const body: string[] = [];
      for (i++; i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!); i++)
        body.push(lines[i]!);
      i++;
      block = el('pre');
      const code = el('code');
      code.textContent = body.join('\n');
      block.appendChild(code);
    } else if (!line.trim()) {
      para = null;
      i++;
      continue;
    } else if (heading) {
      block = el('h4');
      renderInline(heading[2]!, block);
      i++;
    } else if (RULE.test(line)) {
      block = el('hr');
      i++;
    } else if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!))
        quote.push(lines[i++]!.replace(/^\s*>\s?/, ''));
      block = el('blockquote');
      block.appendChild(renderMarkdown(quote.join('\n')));
    } else if (line.includes('|') && next?.includes('-') && DIVIDER.test(next)) {
      const rows = [line];
      for (i += 2; i < lines.length && lines[i]!.includes('|'); i++) rows.push(lines[i]!);
      block = table(rows);
    } else if (item) {
      // Each item is a row with its own marker, so numbers stay what the model wrote even
      // when code or a paragraph stands between two items.
      block = el('div', 'item');
      block.style.paddingInlineStart = `${Math.min(6, Math.floor(item[1]!.length / 2)) * 0.6}em`;
      const mark = el('span', 'mark');
      mark.textContent = /\d/.test(item[2]!) ? item[2]! : '•';
      const body = el('span');
      renderInline(item[3]!, body);
      block.append(mark, body);
      i++;
    }
    if (block) {
      out.appendChild(block);
      para = null;
      continue;
    }
    if (para) para.appendChild(el('br'));
    else out.appendChild((para = el('p')));
    renderInline(line.trim(), para);
    i++;
  }
  return out;
}
