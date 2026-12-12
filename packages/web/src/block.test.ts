import type { Hunk, Row } from '@kaiko/api';
import { describe, expect, test } from 'vitest';

import { blockAt } from './block';

/** Rows from lines: `+` adds, `-` deletes, and anything else is context. */
const rowsOf = (...lines: string[]): Row[] =>
  lines.map((line) => {
    const kind = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'context';
    return {
      kind,
      text: kind === 'context' ? line : line.slice(1),
      oldLine: null,
      newLine: null,
      checkable: kind !== 'context',
      reviewed: false,
      trackable: true,
    };
  });

const hunkOf = (rows: readonly Row[], firstRow = 0): Hunk => ({
  header: '@@',
  firstRow,
  rowCount: rows.length - firstRow,
});

describe('blockAt', () => {
  const file = rowsOf('+a1', '+a2', '+', '+b1', '+  ', '+', '+c1', '+c2');
  const hunk = hunkOf(file);

  test('takes the rows between blank lines, with the blank lines after them', () => {
    expect(blockAt(file, hunk, 0)).toEqual({ first: 0, last: 2 });
    expect(blockAt(file, hunk, 1)).toEqual({ first: 0, last: 2 });
    expect(blockAt(file, hunk, 3)).toEqual({ first: 3, last: 5 });
  });

  test('gives a blank line the block before it', () => {
    expect(blockAt(file, hunk, 2)).toEqual({ first: 0, last: 2 });
    expect(blockAt(file, hunk, 5)).toEqual({ first: 3, last: 5 });
  });

  test('ends the last block at the end of the hunk', () => {
    expect(blockAt(file, hunk, 7)).toEqual({ first: 6, last: 7 });
  });

  test('stays inside the hunk', () => {
    const rows = rowsOf('+x', '+y', '+z');
    expect(blockAt(rows, { header: '@@', firstRow: 1, rowCount: 1 }, 1)).toEqual({
      first: 1,
      last: 1,
    });
  });

  test('starts a hunk that opens with blank lines with a block of them', () => {
    const rows = rowsOf('+', '+a', '+', '+b');
    const whole = hunkOf(rows);
    expect(blockAt(rows, whole, 0)).toEqual({ first: 0, last: 2 });
    expect(blockAt(rows, whole, 1)).toEqual({ first: 0, last: 2 });
    expect(blockAt(rows, whole, 3)).toEqual({ first: 3, last: 3 });
  });

  test('splits at blank context and deleted lines too', () => {
    const rows = rowsOf('-a', '', '+b', '-', '+c');
    const whole = hunkOf(rows);
    expect(blockAt(rows, whole, 0)).toEqual({ first: 0, last: 1 });
    expect(blockAt(rows, whole, 2)).toEqual({ first: 2, last: 3 });
    expect(blockAt(rows, whole, 4)).toEqual({ first: 4, last: 4 });
  });

  test('gives a blank line added after unchanged code the change after it', () => {
    const rows = rowsOf('});', '+', '+test(', '+});', '});');
    const whole = hunkOf(rows);
    expect(blockAt(rows, whole, 2)).toEqual({ first: 1, last: 4 });
    expect(blockAt(rows, whole, 1)).toEqual({ first: 1, last: 4 });
  });

  test('gives blank lines after an unchanged blank line the change after them', () => {
    const rows = rowsOf('a', '', '+', '+b');
    expect(blockAt(rows, hunkOf(rows), 3)).toEqual({ first: 2, last: 3 });
  });

  test('takes the whole hunk for a block without a change line', () => {
    const rows = rowsOf('a', 'b', '', '+c', '+d');
    expect(blockAt(rows, hunkOf(rows), 0)).toEqual({ first: 0, last: 4 });
  });
});
