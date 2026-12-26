/**
 * How many of `widths` fit side by side in `available`, with `gap` between them. When not all of
 * them do, room is kept for the "More" button (`more` wide) that holds the rest.
 */
export function fitCount(widths: number[], gap: number, available: number, more: number): number {
  const total = widths.reduce((sum, w) => sum + w + gap, -gap);
  // Half a pixel of slack: zoomed browsers report fractions that don't quite add up.
  if (total <= available + 0.5) return widths.length;
  let used = more;
  let count = 0;
  for (const w of widths) {
    used += w + gap;
    if (used > available + 0.5) break;
    count++;
  }
  return count;
}
