import type { Hunk, Row } from '@kaiko/api';

/** Rows `first ..= last` of a file. */
export type RowRange = { readonly first: number; readonly last: number };

/** Whether a row is a blank line; a row past the rows counts as one. */
const isBlank = (row: Row | undefined): boolean => row === undefined || row.text.trim() === '';

/**
 * The rows a click on `row` toggles (REQ-WEB-CLICK): its block, a run of rows of its hunk between
 * blank lines. Code and prose put blank lines between functions and paragraphs, so a block is a
 * piece read at once even in a hunk as long as a new file. A blank line goes with the block before
 * it, unless it is a change line right after an unchanged one: then it opens the change after it,
 * as the blank line before a function added below unchanged code. Blank lines that open a hunk
 * go with its first block. A block without a change line to check stands for its whole hunk.
 */
export const blockAt = (rows: readonly Row[], hunk: Hunk, row: number): RowRange => {
  const end = hunk.firstRow + hunk.rowCount - 1;
  let first = hunk.firstRow;
  let last = end;
  let seenText = false;
  // Whether a block started inside the current run of blank lines.
  let openedInBlanks = false;
  for (let index = hunk.firstRow; index <= end; index++) {
    const current = rows[index];
    const previous = rows[index - 1];
    let starts: boolean;
    if (index === hunk.firstRow) {
      starts = false;
    } else if (isBlank(current)) {
      starts =
        seenText && !openedInBlanks && current?.kind !== 'context' && previous?.kind === 'context';
      openedInBlanks ||= starts;
    } else {
      starts = seenText && isBlank(previous) && !openedInBlanks;
      openedInBlanks = false;
    }
    seenText ||= !isBlank(current);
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
