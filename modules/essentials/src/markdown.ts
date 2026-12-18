/**
 * A small, safe Markdown renderer for notes: builds DOM nodes (never HTML strings), so note
 * text can't inject markup. Covers what notes use: headings, paragraphs, line breaks, lists
 * (with [ ] / [x] tasks), quotes, code (inline and fenced), rules, **bold**, *italic*,
 * ~~strike~~, links ([text](url) and bare http(s) addresses).
 */

const SAFE_URL = /^(https?:\/\/|mailto:|\/(?!\/)|#)/i;

export function renderInline(text: string, into: Node): void {
  // Order matters: code first (its content is literal), then links, then emphasis.
  const re =
    /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\[([^\]\n]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|\*\*([^*\n]+)\*\*|__([^_\n]+)__|\*([^*\n]+)\*|_([^_\n]+)_|~~([^~\n]+)~~/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    if (at > last) into.appendChild(document.createTextNode(text.slice(last, at)));
    last = at + m[0].length;
    if (m[2] !== undefined) {
      const code = document.createElement('code');
      code.textContent = m[2];
      into.appendChild(code);
    } else if (m[3] !== undefined || m[5] !== undefined) {
      const href = m[4] ?? m[5]!;
      if (!SAFE_URL.test(href)) {
        into.appendChild(document.createTextNode(m[0]));
        continue;
      }
      const a = document.createElement('a');
      a.href = href;
      if (/^https?:/i.test(href)) {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
      if (m[3] !== undefined) renderInline(m[3], a);
      else a.textContent = href;
      into.appendChild(a);
    } else {
      const [tag, inner] =
        m[6] !== undefined || m[7] !== undefined
          ? ['strong', m[6] ?? m[7]!]
          : m[8] !== undefined || m[9] !== undefined
            ? ['em', m[8] ?? m[9]!]
            : ['s', m[10]!];
      const e = document.createElement(tag);
      renderInline(inner, e);
      into.appendChild(e);
    }
  }
  if (last < text.length) into.appendChild(document.createTextNode(text.slice(last)));
}

function paragraph(lines: string[]): HTMLElement {
  const p = document.createElement('p');
  lines.forEach((l, i) => {
    if (i) p.appendChild(document.createElement('br'));
    renderInline(l, p);
  });
  return p;
}

export function renderMarkdown(src: string): DocumentFragment {
  const out = document.createDocumentFragment();
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  let i = 0;
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.appendChild(paragraph(para));
    para = [];
  };
  while (i < lines.length) {
    const line = lines[i]!;
    // Fenced code
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trimStart().startsWith(fence[1]!))
        body.push(lines[i++]!);
      i++;
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = body.join('\n');
      pre.appendChild(code);
      out.appendChild(pre);
      continue;
    }
    if (!line.trim()) {
      flush();
      i++;
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      const e = document.createElement(`h${Math.min(6, h[1]!.length + 2)}`);
      renderInline(h[2]!, e);
      out.appendChild(e);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      out.appendChild(document.createElement('hr'));
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const q: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!))
        q.push(lines[i++]!.replace(/^\s*>\s?/, ''));
      const bq = document.createElement('blockquote');
      bq.appendChild(renderMarkdown(q.join('\n')));
      out.appendChild(bq);
      continue;
    }
    const li = /^\s*([-*+]|\d+[.)])\s+/;
    if (li.test(line)) {
      flush();
      const ordered = /^\s*\d/.test(line);
      const list = document.createElement(ordered ? 'ol' : 'ul');
      while (i < lines.length && li.test(lines[i]!) && /^\s*\d/.test(lines[i]!) === ordered) {
        let body = lines[i++]!.replace(li, '');
        const item = document.createElement('li');
        const task = /^\[([ xX])\]\s+/.exec(body);
        if (task) {
          const box = document.createElement('input');
          box.type = 'checkbox';
          box.disabled = true;
          box.checked = task[1] !== ' ';
          item.className = 'task';
          item.appendChild(box);
          body = body.slice(task[0].length);
        }
        renderInline(body, item);
        list.appendChild(item);
      }
      out.appendChild(list);
      continue;
    }
    para.push(line.trim());
    i++;
  }
  flush();
  return out;
}
