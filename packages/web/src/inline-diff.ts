import type { Hunk, Row } from '@stetline/api';

import type { Token } from './highlight';

/** Characters `start ..< end` of a line. */
export type CharRange = { readonly start: number; readonly end: number };

/** A piece of a line to show, with whether it is a part of the line that changed. */
export type Piece = Token & { readonly changed: boolean };

/** Kana and ideographs, which are compared one character at a time, having no spaces between words. */
const CJK = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}`;
/** A word, a run of spaces, or any other single character. */
const PIECE = new RegExp(
  String.raw`[${CJK}]|(?:(?![${CJK}])[\p{L}\p{N}_])+|\s+|[^\p{L}\p{N}_\s]`,
  'gu',
);

const piecesOf = (text: string): readonly string[] => text.match(PIECE) ?? [];

/** Above this many pairs of pieces, two lines are not compared. */
const MAX_COMPARED = 40_000;
/** Above this share of the lines' characters changed, the lines are taken as rewritten. */
const MAX_CHANGED_SHARE = 0.6;

/** For each piece of `a` and of `b`, whether it is in their longest common subsequence. */
const commonPieces = (
  a: readonly string[],
  b: readonly string[],
): { readonly a: boolean[]; readonly b: boolean[] } => {
  const inA = a.map(() => false);
  const inB = b.map(() => false);
  // The common start and end take no table.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    inA[start] = inB[start] = true;
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    inA[--endA] = inB[--endB] = true;
  }
  const rows = endA - start;
  const columns = endB - start;
  // lengths[i * (columns + 1) + j]: the longest common subsequence of a[start + i ..] and b[start + j ..].
  const lengths = new Uint16Array((rows + 1) * (columns + 1));
  const at = (i: number, j: number) => lengths[i * (columns + 1) + j] ?? 0;
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      lengths[i * (columns + 1) + j] =
        a[start + i] === b[start + j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  for (let i = 0, j = 0; i < rows && j < columns;) {
    if (a[start + i] === b[start + j]) {
      inA[start + i] = inB[start + j] = true;
      i++;
      j++;
    } else if (at(i + 1, j) >= at(i, j + 1)) {
      i++;
    } else {
      j++;
    }
  }
  return { a: inA, b: inB };
};

/**
 * The ranges of the changed pieces. Spaces between two changed pieces are changed too, so that
 * `a b` changed to `c d` is one range rather than two around an unchanged space.
 */
const changedRanges = (pieces: readonly string[], common: readonly boolean[]): CharRange[] => {
  const changed = common.map((isCommon) => !isCommon);
  for (let index = 1; index < pieces.length - 1; index++) {
    if (
      changed[index - 1] === true &&
      changed[index + 1] === true &&
      /^\s+$/u.test(pieces[index] ?? '')
    ) {
      changed[index] = true;
    }
  }
  const ranges: CharRange[] = [];
  let offset = 0;
  pieces.forEach((piece, index) => {
    const end = offset + piece.length;
    if (changed[index] === true) {
      const last = ranges.at(-1);
      if (last !== undefined && last.end === offset) {
        ranges[ranges.length - 1] = { start: last.start, end };
      } else {
        ranges.push({ start: offset, end });
      }
    }
    offset = end;
  });
  return ranges;
};

const lengthOf = (ranges: readonly CharRange[]): number =>
  ranges.reduce((sum, range) => sum + range.end - range.start, 0);

/**
 * The parts of a deleted line and of the added line in its place that changed, by word (by
 * character in Japanese and Chinese text). `undefined` when the lines share too little for the
 * parts to help, or are too long to compare.
 */
export const lineChanges = (
  oldText: string,
  newText: string,
): { readonly old: readonly CharRange[]; readonly new: readonly CharRange[] } | undefined => {
  const oldPieces = piecesOf(oldText);
  const newPieces = piecesOf(newText);
  if (oldPieces.length * newPieces.length > MAX_COMPARED) {
    return undefined;
  }
  const common = commonPieces(oldPieces, newPieces);
  const old = changedRanges(oldPieces, common.a);
  const added = changedRanges(newPieces, common.b);
  const changed = lengthOf(old) + lengthOf(added);
  const total = oldText.length + newText.length;
  if (changed === 0 || changed > total * MAX_CHANGED_SHARE) {
    return undefined;
  }
  return { old, new: added };
};

/**
 * The changed parts of each row that replaced or was replaced by another, by row. In each run of
 * deleted lines followed by added lines, the n-th deleted line is taken as replaced by the n-th
 * added line.
 */
export const inlineChanges = (
  rows: readonly Row[],
  hunks: readonly Hunk[],
): ReadonlyMap<number, readonly CharRange[]> => {
  const changes = new Map<number, readonly CharRange[]>();
  for (const hunk of hunks) {
    const end = hunk.firstRow + hunk.rowCount;
    let row = hunk.firstRow;
    while (row < end) {
      const deleted = row;
      while (row < end && rows[row]?.kind === 'del') {
        row++;
      }
      const added = row;
      while (row < end && rows[row]?.kind === 'add') {
        row++;
      }
      const pairs = Math.min(added - deleted, row - added);
      for (let pair = 0; pair < pairs; pair++) {
        const oldRow = deleted + pair;
        const newRow = added + pair;
        const found = lineChanges(rows[oldRow]?.text ?? '', rows[newRow]?.text ?? '');
        if (found !== undefined) {
          changes.set(oldRow, found.old);
          changes.set(newRow, found.new);
        }
      }
      if (row === deleted) {
        row++;
      }
    }
  }
  return changes;
};

/**
 * A line's pieces to show: its highlighted tokens (or its text as one piece), split where the
 * changed ranges start and end.
 */
export const piecesToShow = (
  tokens: readonly Token[] | undefined,
  text: string,
  ranges: readonly CharRange[],
): readonly Piece[] => {
  const pieces: Piece[] = [];
  let offset = 0;
  for (const token of tokens ?? [{ content: text, color: undefined, dark: undefined }]) {
    const tokenEnd = offset + token.content.length;
    let at = offset;
    while (at < tokenEnd) {
      const inside = ranges.find((range) => range.start <= at && at < range.end);
      const next = ranges.find((range) => range.start > at)?.start ?? tokenEnd;
      const end = Math.min(tokenEnd, inside === undefined ? next : inside.end);
      pieces.push({
        ...token,
        content: token.content.slice(at - offset, end - offset),
        changed: inside !== undefined,
      });
      at = end;
    }
    offset = tokenEnd;
  }
  return pieces;
};
