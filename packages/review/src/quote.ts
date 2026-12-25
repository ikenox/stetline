// How the messages to the agent quote what comes from the code under review, which may be someone
// else's: so that it always reads as a quote, never as words of the reviewer or of Stetline.

/** `\u{202e}` for each character. */
const writeOut = (text: string): string => `\\u{${(text.codePointAt(0) ?? 0).toString(16)}}`;

/**
 * Characters a page shows nothing for, though the agent reads them: the controls of the text's
 * direction, which also show other characters in another order, and the tag characters, which can
 * spell out a text.
 */
const UNSEEN = /\p{Bidi_Control}|[\u{e0000}-\u{e007f}]/gu;

/** What would end a path's quote or line, or is not seen in it. */
const UNSAFE_IN_PATH = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}`]/u;

/**
 * A path as a message names it: as it is, or, when it holds a line break, a backtick or a character
 * that is not seen, as a string literal with those escaped.
 */
export const quotePath = (path: string): string =>
  UNSAFE_IN_PATH.test(path)
    ? `"${path.replace(/["\\]/g, '\\$&').replace(new RegExp(UNSAFE_IN_PATH, 'gu'), writeOut)}"`
    : path;

/**
 * Lines of a diff as a fenced code block. The fence is longer than any run of backticks in the
 * lines, so that no line closes it, and characters that are not seen are written out.
 */
export const quoteDiff = (lines: readonly string[]): string => {
  const text = lines.join('\n').replace(UNSEEN, writeOut);
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}diff\n${text}\n${fence}`;
};
