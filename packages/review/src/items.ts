import type { DisplayedFile, ReviewKey, Row } from '@stetline/lineage';

import { isCheckable } from './review-state';

// How the agent names changed lines, in a grouping (REQ-APP-GROUP-RESOLVE) and in its notes
// (REQ-APP-NOTE-RESOLVE): by path and new-side lines as they are when it posts, read once into the
// review keys of the lines, which is all that is kept.

/** What an item named when it was posted: the changed lines it held. */
export type GroupItem = {
  /** The path of the file when posted. */
  readonly path: string;
  readonly keys: readonly ReviewKey[];
};

const isChange = (row: Row): boolean => row.kind !== 'context';

/**
 * The file of the displayed diff at `path`: the file that has it as its path now, or else the one
 * that had it before a move. A path can be both, when one file moved away and another moved in.
 */
export const fileAt = (files: readonly DisplayedFile[], path: string): DisplayedFile | undefined =>
  files.find((file) => file.path === path || file.newPath === path) ??
  files.find((file) => file.oldPath === path);

/** `path`, or `path:first-last` / `path:line` read from its end, as paths may hold colons. */
const parseItem = (
  item: string,
  files: readonly DisplayedFile[],
): { readonly path: string; readonly lines: readonly [number, number] | null } => {
  const range = /^(.+):(\d+)(?:-(\d+))?$/.exec(item);
  if (range === null || fileAt(files, item) !== undefined) {
    return { path: item, lines: null };
  }
  const [, path = '', first = '', last] = range;
  return { path, lines: [Number(first), Number(last ?? first)] };
};

/**
 * The review keys of the changed lines an item names in a file: every changed line of the file,
 * or those from the row of new-side line `first` to that of `last`, with the removed lines shown
 * before and between them, and after them when they end the file.
 * Untrackable lines have no key and are left out.
 */
export const resolveItem = (
  item: string,
  files: readonly DisplayedFile[],
  problems: string[],
): GroupItem | undefined => {
  const { path, lines } = parseItem(item, files);
  const file = fileAt(files, path);
  if (file === undefined) {
    problems.push(`${item}: ${path} is not a changed file of the diff.`);
    return undefined;
  }
  let rows: readonly Row[] = file.rows;
  if (lines !== null) {
    const [first, last] = lines;
    if (first < 1 || first > last) {
      problems.push(`${item}: lines ${first}-${last} are not a range.`);
      return undefined;
    }
    const inRange = (row: Row) =>
      row.kind !== 'del' && row.newLine !== null && row.newLine >= first && row.newLine <= last;
    // A removed line is shown before the line that follows it, so it goes with that line.
    let start = file.rows.findIndex(inRange);
    while (start > 0 && file.rows[start - 1]?.kind === 'del') {
      start--;
    }
    let end = file.rows.findLastIndex(inRange);
    // Removed lines that end the file have no line after them: they go with the last line.
    let after = end + 1;
    while (file.rows[after]?.kind === 'del') {
      after++;
    }
    if (after === file.rows.length) {
      end = after - 1;
    }
    rows = start === -1 ? [] : file.rows.slice(start, end + 1);
  }
  if (!rows.some(isChange)) {
    problems.push(
      lines === null
        ? `${item}: the file has no changed lines.`
        : `${item}: the lines hold no changed line of the diff (name a removed file by its path alone).`,
    );
    return undefined;
  }
  const keys = rows.filter(isCheckable).map((row) => row.key);
  if (keys.length === 0) {
    problems.push(`${item}: its changed lines cannot be tracked, so they cannot be named.`);
    return undefined;
  }
  return { path: file.path, keys };
};
