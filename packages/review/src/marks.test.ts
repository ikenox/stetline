import type { DisplayedFile, Row } from '@stetline/lineage';
import { describe, expect, test } from 'vitest';

import { MarkError, resolveMarked } from './marks';

/** A row named by its key; `null` for an untrackable line. */
const row = (kind: Row['kind'], key: string | null, newLine: number | null): Row => ({
  kind,
  text: String(key),
  oldLine: null,
  newLine,
  key: kind === 'context' ? null : key,
  anchor: key,
  trackable: key !== null,
});

const makeFile = (path: string, rows: Row[]): DisplayedFile => ({
  oldPath: path,
  newPath: path,
  path,
  status: 'modified',
  binary: false,
  modeChange: null,
  oldBlob: null,
  newBlob: null,
  hunks: [{ oldStart: 1, newStart: 1, section: '', firstRow: 0, rowCount: rows.length }],
  rows,
});

const a = makeFile('a.ts', [
  row('context', 'c1', 1),
  row('del', 'd2', null),
  row('context', 'c2', 2),
  row('add', 'a3', 3),
  row('add', null, 4),
]);
const b = makeFile('b.ts', [row('add', 'b1', 1)]);

describe('REQ-APP-MARK-AGENT: resolveMarked', () => {
  test('gives the changed lines the items name, each once, without untrackable ones', () => {
    expect(resolveMarked(['a.ts:3-4', 'a.ts', 'b.ts'], [a, b])).toEqual(
      new Set(['a3', 'd2', 'b1']),
    );
  });

  test('names lines only removed by the line they are shown before', () => {
    expect(resolveMarked(['a.ts:2'], [a])).toEqual(new Set(['d2']));
  });

  test('gives nothing for no items', () => {
    expect(resolveMarked([], [a])).toEqual(new Set());
  });

  test('names every problem once', () => {
    let thrown: unknown;
    try {
      resolveMarked(['a.ts:3', 'x.ts', 'x.ts', 'a.ts:1', 'a.ts:4'], [a]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MarkError);
    expect(thrown).toMatchObject({
      problems: [
        expect.stringContaining('x.ts is not a changed file'),
        expect.stringContaining('a.ts:1: the lines hold no changed line'),
        expect.stringContaining('a.ts:4: its changed lines cannot be tracked'),
      ],
    });
  });
});
