/**
 * Parsing what people type or paste into number fields. Browsers' <input type="number">
 * silently drops characters it doesn't accept, so a pasted "−86.25" (typographic minus) or
 * "86.25° W" became 86.25: a place on the other side of the world, with no error. These
 * fields are text inputs parsed here instead, and anything unreadable is an error.
 */

export type Coordinate = 'latitude' | 'longitude';

const MINUS = /[\u2212\u2012\u2013\u2014\uFE63\uFF0D]/g; // −, figure/en/em dash, small/full-width minus
const SPACES = /[\s\u00A0\u2009\u202F]/g;
const PLAIN = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

/**
 * The number in `text`; NaN if it isn't one; undefined when empty. Coordinates may also be
 * written with a degree sign and a hemisphere: "86.25° W", "W 86.25", "43.2N".
 */
export function parseNumberInput(text: string, coordinate?: Coordinate): number | undefined {
  let s = text.replace(SPACES, '').replace(MINUS, '-');
  if (s === '') return undefined;
  let sign = 1;
  if (coordinate) {
    s = s.replace(/°/g, '');
    const hemi = /^([NSEW])(.*)$|^(.*?)([NSEW])$/i.exec(s);
    if (hemi) {
      const letter = (hemi[1] ?? hemi[4]!).toUpperCase();
      s = hemi[2] ?? hemi[3]!;
      const allowed = coordinate === 'latitude' ? 'NS' : 'EW';
      if (!allowed.includes(letter) || s.startsWith('-') || s.startsWith('+')) return NaN;
      if (letter === 'S' || letter === 'W') sign = -1;
    }
  }
  // A decimal comma ("86,25") when there's no point.
  if (!s.includes('.') && (s.match(/,/g) ?? []).length === 1) s = s.replace(',', '.');
  if (!PLAIN.test(s)) return NaN;
  return sign * Number(s);
}

export const coordinateOf = (format: string | undefined): Coordinate | undefined =>
  format === 'colony-latitude'
    ? 'latitude'
    : format === 'colony-longitude'
      ? 'longitude'
      : undefined;
