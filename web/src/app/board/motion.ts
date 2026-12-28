/**
 * Motion on boards (ARCHITECTURE §7): when new data reaches a widget, its numbers count to
 * their new value, its bars slide, and its card glows once if something worth a look changed.
 *
 * It works on what the widget drew, before and after, so every module gets it without doing
 * anything. Boards stay open all day, so it holds back: nothing runs between updates, in a
 * hidden tab or with reduced motion; full tables don't count; a card that changes all the time
 * doesn't glow.
 */
import { prefersReducedMotion } from '../../design-system/components/base.js';

export const COUNT_MS = 600;
export const GLOW_MS = 1800;
/** More changing numbers or bars than this in one card (a long table) just change. */
export const MAX_MOVING = 16;
/** A widget that drew more than this is left alone. */
const MAX_NODES = 5000;
/** What has to have been quiet for how long before a change of it glows. */
export const QUIET_MS = { status: 30_000, words: 60_000, numbers: 300_000 } as const;

const NUMBER = /\d(?:[\d.,\u00a0\u202f]*\d)?/g;
const shapeOf = (text: string) => text.replace(NUMBER, '#');

/** Clock times, dates, "3 min ago", "2d 4h": they move on by themselves, that is no news. */
const TIME =
  /\d:\d\d|\d\s?[ap]m\b|\d{4}-\d\d|\d[/.]\d+[/.]\d|\bago\b|\bin \d|\b(just now|today|yesterday|tomorrow)\b|(^|\s)now$|\d\s?(s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|wks?|weeks?)\b/i;

/** Numbers that aren't amounts: times and dates, "v1.2", "node3", "#120", "12/27", "2h 5m". */
const NOT_AMOUNTS =
  /\d:\d|\d\s?[ap]m\b|\d{4}-\d\d|\d\/\d|\d\.\d+\.\d|\bago\b|\bin \d|[\p{L}_#]\d|\d\s?[dhms]\b.*\d/iu;

/** A text that is mainly a number ("42%", "$1,204.50", "3.4 GB"), not words with one in it. */
const isNumeric = (text: string) =>
  /^[^\p{L}\d]*\d/u.test(text) && (text.match(/\p{L}/gu)?.length ?? 0) <= 8;

interface Token {
  value: number;
  decimals: number;
  grouped: boolean;
}

const write = (n: number, t: Pick<Token, 'decimals' | 'grouped'>, locale: string) =>
  new Intl.NumberFormat(locale, {
    minimumFractionDigits: t.decimals,
    maximumFractionDigits: t.decimals,
    useGrouping: t.grouped,
  }).format(n);

/** Read a number as it is written in this locale; null when writing it back gives another text. */
function readNumber(text: string, locale: string): Token | null {
  const point =
    new Intl.NumberFormat(locale).formatToParts(1.5).find((p) => p.type === 'decimal')?.value ??
    '.';
  const [whole = '', fraction = '', ...rest] = text.split(point);
  if (rest.length) return null;
  const digits = whole.replace(/\D/g, '');
  const token = {
    value: Number(`${digits}.${fraction || 0}`),
    decimals: fraction.length,
    grouped: digits.length !== whole.length,
  };
  return write(token.value, token, locale) === text ? token : null;
}

/**
 * The text on the way from one to the other (`at` 0..1), or null when it shouldn't count: other
 * words around the number, not an amount, or a change of a single step.
 */
export function counter(from: string, to: string, locale = 'en'): ((at: number) => string) | null {
  if (from === to || shapeOf(from) !== shapeOf(to)) return null;
  if (NOT_AMOUNTS.test(from) || NOT_AMOUNTS.test(to)) return null;
  const olds = (from.match(NUMBER) ?? []).map((n) => readNumber(n, locale));
  const news = (to.match(NUMBER) ?? []).map((n) => readNumber(n, locale));
  const pairs: { a: number; b: number; decimals: number; grouped: boolean }[] = [];
  let far = false;
  for (const [i, b] of news.entries()) {
    const a = olds[i];
    if (!a || !b) return null;
    const decimals = Math.max(a.decimals, b.decimals);
    pairs.push({ a: a.value, b: b.value, decimals, grouped: a.grouped || b.grouped });
    if (Math.abs(b.value - a.value) * 10 ** decimals > 1.5) far = true;
  }
  if (!far) return null;
  return (at) => {
    if (at >= 1) return to;
    let i = 0;
    return to.replace(NUMBER, (same) => {
      const p = pairs[i++]!;
      return p.a === p.b ? same : write(p.a + (p.b - p.a) * at, p, locale);
    });
  };
}

interface Count {
  at: (at: number) => string;
  to: string;
  shown: string;
  start: number;
}

/** The numbers counting right now, on the whole page: one frame loop, only while there are any. */
const counting = new Map<Text, Count>();
let frame = 0;

function step(now: number) {
  for (const [node, c] of counting) {
    // The widget drew something else in the meantime: that is newer.
    if (!node.isConnected || node.data !== c.shown) {
      counting.delete(node);
      continue;
    }
    const t = Math.min(1, Math.max(0, (now - c.start) / COUNT_MS));
    const text = c.at(t === 1 ? 1 : 1 - (1 - t) ** 3);
    if (text !== c.shown) node.data = c.shown = text;
    if (t === 1) counting.delete(node);
  }
  frame = counting.size ? requestAnimationFrame(step) : 0;
}

/** What a text says, or will say once it has finished counting. */
const textOf = (node: Text) => {
  const c = counting.get(node);
  return c && c.shown === node.data ? c.to : node.data;
};

export interface Drawn {
  texts: { node: Text; text: string }[];
  bars: { el: HTMLElement; width: string }[];
  states: string[];
}

/** Never touched: code, what someone is typing, and what a screen reader would read out again. */
const SKIP =
  'style, script, textarea, select, iframe, [contenteditable], [aria-live], [role="status"], [role="alert"]';

/** The texts, bars and status dots a widget shows, through its (and its components') shadow DOM. */
export function readDrawn(widget: HTMLElement): Drawn | null {
  const out: Drawn = { texts: [], bars: [], states: [] };
  let left = MAX_NODES;
  const walk = (parent: ParentNode) => {
    for (let n = parent.firstChild; n && left > 0; n = n.nextSibling) {
      left--;
      if (n instanceof Text) {
        if (n.data.trim()) out.texts.push({ node: n, text: textOf(n) });
      } else if (n instanceof Element && !n.matches(SKIP)) {
        if (n.localName === 'colony-status') out.states.push(n.getAttribute('state') ?? 'unknown');
        if (n instanceof HTMLElement && n.style.width.endsWith('%')) {
          out.bars.push({ el: n, width: n.style.width });
        }
        if (n.shadowRoot) walk(n.shadowRoot);
        walk(n);
      }
    }
  };
  if (widget.shadowRoot) walk(widget.shadowRoot);
  walk(widget);
  return left > 0 ? out : null;
}

export type Tone = 'down' | 'degraded' | 'up' | 'accent';

export interface Changes {
  /** The status there is more of now, the worst one first. */
  status: Tone | null;
  words: boolean;
  numbers: boolean;
}

const sorted = (list: string[]) => list.sort().join('\n');

/** What is different, whatever the order: a list that is sorted again is no news. */
export function changesOf(before: Drawn, after: Drawn): Changes {
  const count = (d: Drawn, s: string) => d.states.filter((x) => x === s).length;
  const news = (d: Drawn) => d.texts.map((t) => t.text.trim()).filter((t) => !TIME.test(t));
  const words = (d: Drawn) =>
    sorted(
      news(d)
        .filter((t) => !isNumeric(t))
        .map(shapeOf),
    );
  const numbers = (d: Drawn) => sorted(news(d).filter((t) => /\d/.test(t)));
  return {
    status:
      (['down', 'degraded', 'up'] as const).find((s) => count(after, s) > count(before, s)) ?? null,
    words: words(before) !== words(after),
    numbers: numbers(before) !== numbers(after),
  };
}

/** Count and slide from what was drawn to what is drawn now. */
function move(before: Drawn, after: Drawn, locale: string) {
  // Only when every number is still next to the same words: otherwise rows were added, removed
  // or sorted, and a number would count from another row's value.
  const words = (d: Drawn) =>
    d.texts.map((t) => (isNumeric(t.text.trim()) ? '#' : shapeOf(t.text))).join('\n');
  if (words(before) !== words(after)) return;

  const counts = after.texts.flatMap(({ node, text }, i) => {
    const at = counter(before.texts[i]!.text, text, locale);
    return at ? [{ node, at, to: text }] : [];
  });
  if (counts.length <= MAX_MOVING) {
    const start = performance.now();
    for (const { node, at, to } of counts) {
      node.data = at(0);
      counting.set(node, { at, to, shown: node.data, start });
    }
    if (counting.size && !frame) frame = requestAnimationFrame(step);
  }

  if (before.bars.length !== after.bars.length) return;
  const bars = after.bars.flatMap(({ el, width }, i) => {
    const from = before.bars[i]!.width;
    return Math.abs(parseFloat(from) - parseFloat(width)) >= 1 ? [{ el, from, width }] : [];
  });
  if (bars.length > MAX_MOVING) return;
  for (const { el, from, width } of bars) {
    el.animate?.([{ width: from }, { width }], {
      duration: COUNT_MS,
      easing: 'cubic-bezier(0.2, 0, 0, 1)',
    });
  }
}

/** One widget's motion: `before()` right before it gets new data, `after()` once it has drawn it. */
export class WidgetMotion {
  private drawn: Drawn | null = null;
  private readonly last: Record<keyof typeof QUIET_MS, number>;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly widget: HTMLElement) {
    const now = Date.now();
    // Busy numbers show themselves within the first minute; calm ones needn't wait longer.
    const numbers = now - QUIET_MS.numbers + 60_000;
    this.last = { status: now - QUIET_MS.status, words: now, numbers };
  }

  before() {
    const still = document.hidden || prefersReducedMotion();
    this.drawn = still ? null : readDrawn(this.widget);
  }

  after(locale = 'en') {
    const before = this.drawn;
    this.drawn = null;
    const after = before && readDrawn(this.widget);
    if (!before || !after) return;
    const changes = changesOf(before, after);
    move(before, after, locale);
    const tone = this.toneOf(changes);
    if (tone) this.glow(tone);
  }

  /** Whether to glow, and in which color. Something that keeps changing never gets quiet. */
  private toneOf(changes: Changes): Tone | null {
    const now = Date.now();
    const isNews = (kind: keyof typeof QUIET_MS) => {
      if (!changes[kind]) return false;
      const quiet = now - this.last[kind] >= QUIET_MS[kind];
      this.last[kind] = now;
      return quiet;
    };
    const [status, words, numbers] = [isNews('status'), isNews('words'), isNews('numbers')];
    return status ? changes.status : words || numbers ? 'accent' : null;
  }

  private glow(tone: Tone) {
    const card = this.widget.closest<HTMLElement>('.board-item');
    if (!card) return;
    clearTimeout(this.timer);
    card.dataset.glow = tone;
    this.timer = setTimeout(() => delete card.dataset.glow, GLOW_MS);
  }
}
