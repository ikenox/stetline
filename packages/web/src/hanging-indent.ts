/** The columns a tab takes, as on GitHub, which `tab-size` in style.css repeats. */
const TAB_SIZE = 4;

/** The columns of the sign and the space after it, which `.sign` in style.css repeats. */
export const SIGN_COLUMNS = 2;

/**
 * The columns before a line's code starts: the sign and the line's leading whitespace. A wrapped
 * line continues at this column, so that its rest reads as part of the same line.
 */
export const hangingIndent = (text: string): number => {
  let column = 0;
  for (const char of text) {
    if (char === ' ') {
      column += 1;
    } else if (char === '\t') {
      column += TAB_SIZE - (column % TAB_SIZE);
    } else {
      break;
    }
  }
  return SIGN_COLUMNS + column;
};
