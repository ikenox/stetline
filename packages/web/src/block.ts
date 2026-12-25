import type { Hunk, Row } from '@stetline/api';

/** Rows `first ..= last` of a file. */
export type RowRange = { readonly first: number; readonly last: number };

/** Whether a row is a blank line; a row past the rows counts as one. */
const isBlank = (row: Row | undefined): boolean => row === undefined || row.text.trim() === '';

/**
 * The rows a click on `row` toggles (REQ-WEB-CLICK): its block. A block is made of change lines
 * only: a run of change lines between unchanged ones, cut further at blank lines, which go with
 * the block before them. So a hunk that git joined from changes a few lines apart, or one as long
 * as a new file, is taken a change, a function or a paragraph at a time. An unchanged line is in
 * no block.
 */
export const blockAt = (rows: readonly Row[], hunk: Hunk, row: number): RowRange | undefined => {
  const end = hunk.firstRow + hunk.rowCount - 1;
  const isChange = (index: number): boolean =>
    index >= hunk.firstRow && index <= end && rows[index]?.kind !== 'context';
  if (!isChange(row)) {
    return undefined;
  }
  let runFirst = row;
  while (isChange(runFirst - 1)) {
    runFirst--;
  }
  let runLast = row;
  while (isChange(runLast + 1)) {
    runLast++;
  }
  // In the run, a block starts at a line that is not blank right after a blank one, unless only
  // blank lines come before it: those open the first block.
  let first = runFirst;
  let last = runLast;
  let seenText = false;
  for (let index = runFirst; index <= runLast; index++) {
    const starts = seenText && !isBlank(rows[index]) && isBlank(rows[index - 1]);
    seenText ||= !isBlank(rows[index]);
    if (!starts) {
      continue;
    }
    if (index <= row) {
      first = index;
    } else {
      last = index - 1;
      break;
    }
  }
  return { first, last };
};
