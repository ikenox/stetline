import type { Hunk, Row } from '@kaiko/api';

/** Rows `first ..= last` of a file. */
export type RowRange = { readonly first: number; readonly last: number };

/** Whether a row is a blank line; a row past the rows counts as one. */
const isBlank = (row: Row | undefined): boolean => row === undefined || row.text.trim() === '';

/**
 * The rows a click on `row` toggles (REQ-WEB-CLICK): its block, the run of rows of its hunk
 * between blank lines, with the blank lines after it. Code and prose put blank lines between
 * functions and paragraphs, so a block is a piece read at once even in a hunk as long as a new
 * file. A block without a change line to check stands for its whole hunk.
 */
export const blockAt = (rows: readonly Row[], hunk: Hunk, row: number): RowRange => {
  const end = hunk.firstRow + hunk.rowCount - 1;
  // A block starts at a row that is not blank right after a blank one, unless only blank lines
  // come before it in the hunk: those open the first block.
  let first = hunk.firstRow;
  let last = end;
  let seenText = false;
  for (let index = hunk.firstRow; index <= end; index++) {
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
  for (let index = first; index <= last; index++) {
    if (rows[index]?.checkable === true) {
      return { first, last };
    }
  }
  return { first: hunk.firstRow, last: end };
};
