/** Side by side when things overlap: which column, out of how many. */
export function columns(list: { start: number; end: number }[]): { col: number; of: number }[] {
  const out = list.map(() => ({ col: 0, of: 1 }));
  let group: number[] = [];
  let ends: number[] = [];
  const close = () => {
    for (const i of group) out[i]!.of = ends.length;
    group = [];
    ends = [];
  };
  for (const i of list
    .map((_, n) => n)
    .sort((a, b) => list[a]!.start - list[b]!.start || list[b]!.end - list[a]!.end)) {
    const { start, end } = list[i]!;
    if (group.length && ends.every((e) => e <= start)) close();
    let col = ends.findIndex((e) => e <= start);
    if (col < 0) col = ends.length;
    ends[col] = end;
    out[i]!.col = col;
    group.push(i);
  }
  close();
  return out;
}
