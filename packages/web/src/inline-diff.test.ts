import type { Hunk, Row } from '@stetline/api';
import { describe, expect, test } from 'vitest';

import { inlineChanges, lineChanges, piecesToShow } from './inline-diff';
import type { CharRange } from './inline-diff';

/** Rows from lines: `+` adds, `-` deletes, and anything else is unchanged. */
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
      anchor: null,
    };
  });

const hunkOf = (rows: readonly Row[]): Hunk => ({
  header: '@@',
  firstRow: 0,
  rowCount: rows.length,
});

/** The text of each range. */
const textsOf = (text: string, ranges: readonly CharRange[] | undefined) =>
  ranges?.map((range) => text.slice(range.start, range.end));

describe('lineChanges', () => {
  test('finds the words that changed on each side', () => {
    const old = 'const value = compute(a, b);';
    const added = 'const total = compute(a, c);';
    const found = lineChanges(old, added);
    expect(textsOf(old, found?.old)).toEqual(['value', 'b']);
    expect(textsOf(added, found?.new)).toEqual(['total', 'c']);
  });

  test('takes the spaces between changed words as changed', () => {
    const old = 'if (one two three) return;';
    const added = 'if (four five three) return;';
    expect(textsOf(added, lineChanges(old, added)?.new)).toEqual(['four five']);
  });

  test('finds an insertion on one side only', () => {
    const found = lineChanges('f(a)', 'f(a, b)');
    expect(found?.old).toEqual([]);
    expect(textsOf('f(a, b)', found?.new)).toEqual([', b']);
  });

  test('compares Japanese text by character', () => {
    const old = '// 行を読み込む';
    const added = '// 行を書き込む';
    const found = lineChanges(old, added);
    expect(textsOf(old, found?.old)).toEqual(['読み']);
    expect(textsOf(added, found?.new)).toEqual(['書き']);
  });

  test('gives nothing for lines rewritten as a whole, or the same', () => {
    expect(lineChanges('a2', 'A2')).toBeUndefined();
    expect(lineChanges('return first;', 'throw new Error();')).toBeUndefined();
    expect(lineChanges('same', 'same')).toBeUndefined();
  });

  test('gives nothing for lines too long to compare', () => {
    const long = Array.from({ length: 300 }, (_, index) => `w${index}`).join(' ');
    expect(lineChanges(long, `${long} x`)).toBeUndefined();
  });
});

describe('inlineChanges', () => {
  test('pairs the n-th deleted line of a run with the n-th added one', () => {
    const rows = rowsOf(
      'a',
      '-let x = 1;',
      '-let y = 2;',
      '+let x = 3;',
      '+let y = 4;',
      '+let z = 5;',
      'b',
    );
    const changes = inlineChanges(rows, [hunkOf(rows)]);
    expect([...changes.keys()].toSorted((a, b) => a - b)).toEqual([1, 2, 3, 4]);
    expect(textsOf('let x = 3;', changes.get(3))).toEqual(['3']);
    expect(textsOf('let y = 2;', changes.get(2))).toEqual(['2']);
  });

  test('pairs nothing in a run of deletions or additions alone', () => {
    const rows = rowsOf('-let x = 1;', 'a', '+let x = 2;');
    expect(inlineChanges(rows, [hunkOf(rows)]).size).toBe(0);
  });
});

describe('piecesToShow', () => {
  const token = (content: string, color: string) => ({ content, color, dark: undefined });

  test('splits the highlighted tokens where the changed ranges start and end', () => {
    const pieces = piecesToShow([token('const ', 'k'), token('value', 'v')], 'const value', [
      { start: 4, end: 8 },
    ]);
    expect(pieces.map(({ content, color, changed }) => [content, color, changed])).toEqual([
      ['cons', 'k', false],
      ['t ', 'k', true],
      ['va', 'v', true],
      ['lue', 'v', false],
    ]);
  });

  test('takes the text as one piece without tokens', () => {
    expect(piecesToShow(undefined, 'abc', []).map((piece) => piece.content)).toEqual(['abc']);
  });
});
