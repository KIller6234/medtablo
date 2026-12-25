/**
 * Pages of a university board never mix two corpuses: the title of the corpus is in the head of the table and
 * names every row under it. `counts` are the fitted pages, `corpOf[i]` the corpus of row i (rows come corpus by
 * corpus); a page that crosses a border is cut there, so pages only get shorter and still fit.
 */
export function splitByCorp(counts: readonly number[], corpOf: readonly number[]): number[] {
  const out: number[] = [];
  let row = 0;
  for (const count of counts) {
    let run = 0;
    for (let i = 0; i < count; i++, row++) {
      if (run > 0 && (corpOf[row] ?? corpOf.at(-1) ?? 0) !== (corpOf[row - 1] ?? 0)) {
        out.push(run);
        run = 0;
      }
      run++;
    }
    if (run > 0) out.push(run);
  }
  return out;
}
