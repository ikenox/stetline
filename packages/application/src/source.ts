import type { LocalRepository } from './ports';

/** Files longer than this are not read for syntax highlighting (REQ-WEB-HIGHLIGHT). */
export const SOURCE_MAX_BYTES = 1024 * 1024;

/** The first lines of a file, as `readSource` returns them. */
export type Source =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'too-large' }
  | { readonly kind: 'missing' };

/** The full object name of a commit or a tree, whose content never changes. */
export const OBJECT_NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * Lines `1 ..= lines` of the file at `path` of `revision`, joined by `\n`: a file is read from its
 * start, since what a line means can depend on every line before it, and no further than the last
 * line shown. `revision` must be a full object name, so that the same request always reads the
 * same content.
 */
export const readSource = async (
  local: LocalRepository,
  revision: string,
  path: string,
  lines: number,
): Promise<Source> => {
  if (!OBJECT_NAME.test(revision)) {
    throw new RangeError(`${revision} is not a full object name`);
  }
  if (!Number.isInteger(lines) || lines < 1) {
    throw new RangeError(`${lines} is not a positive number of lines`);
  }
  const content = await local.readFile(revision, path, SOURCE_MAX_BYTES);
  if (content.kind !== 'text') {
    return content;
  }
  return { kind: 'text', text: firstLines(content.text, lines) };
};

/** Lines `1 ..= count` of `text`, where lines are separated by `\n` as git separates them. */
const firstLines = (text: string, count: number): string => {
  let end = -1;
  for (let line = 0; line < count; line++) {
    end = text.indexOf('\n', end + 1);
    if (end === -1) {
      return text;
    }
  }
  return text.slice(0, end);
};
