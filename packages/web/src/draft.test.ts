import type { Row } from '@stetline/api';
import { describe, expect, test } from 'vitest';

import { draftOn, fileKey, placeDraft } from './draft';

/** Rows with the given anchors; `null` makes an untrackable row. */
const rowsOf = (...anchors: (string | null)[]): Row[] =>
  anchors.map((anchor) => ({
    kind: 'add',
    text: anchor ?? '',
    oldLine: null,
    newLine: null,
    checkable: true,
    reviewed: false,
    trackable: anchor !== null,
    anchor,
  }));

describe('fileKey', () => {
  test('REQ-WEB-FOLLOW: names a file by its paths before and after', () => {
    expect(fileKey({ oldPath: 'a.ts', newPath: 'a.ts' })).toBe(
      fileKey({ oldPath: 'a.ts', newPath: 'a.ts' }),
    );
    // A file deleted and one added at the same path, as a change of type shows, are two.
    expect(fileKey({ oldPath: 'a', newPath: null })).not.toBe(
      fileKey({ oldPath: null, newPath: 'a' }),
    );
    expect(fileKey({ oldPath: 'a.ts', newPath: 'b.ts' })).not.toBe(
      fileKey({ oldPath: 'a.ts', newPath: 'a.ts' }),
    );
  });
});

describe('draftOn', () => {
  test('holds the anchors of the rows chosen, and the body', () => {
    const draft = draftOn('f', 'v1', rowsOf('a', 'b', 'c', 'd'), { first: 1, last: 2 }, 'Why?');
    expect(draft).toEqual({
      file: 'f',
      version: 'v1',
      first: 1,
      last: 2,
      anchors: ['b', 'c'],
      body: 'Why?',
    });
  });
});

describe('placeDraft', () => {
  const draft = draftOn('f', 'v1', rowsOf('a', 'b', 'c', 'd'), { first: 1, last: 2 }, '');

  test('REQ-WEB-FOLLOW: keeps the positions in the version the rows were chosen in', () => {
    expect(placeDraft(draft, 'v1', rowsOf('a', 'b', 'c', 'd'))).toEqual({ first: 1, last: 2 });
  });

  test('REQ-WEB-FOLLOW: finds the same lines in another version, wherever they moved', () => {
    expect(placeDraft(draft, 'v2', rowsOf('x', 'y', 'a', 'b', 'c', 'd'))).toEqual({
      first: 3,
      last: 4,
    });
    expect(placeDraft(draft, 'v2', rowsOf('b', 'c'))).toEqual({ first: 0, last: 1 });
  });

  test('REQ-WEB-FOLLOW: finds nothing when a line is gone or the lines are no longer together', () => {
    expect(placeDraft(draft, 'v2', rowsOf('a', 'b', 'd'))).toBeUndefined();
    expect(placeDraft(draft, 'v2', rowsOf('a', 'b', 'x', 'c'))).toBeUndefined();
    expect(placeDraft(draft, 'v2', rowsOf('c', 'b'))).toBeUndefined();
    expect(placeDraft(draft, 'v2', [])).toBeUndefined();
  });

  test('REQ-WEB-FOLLOW: finds untrackable rows only in the version they were chosen in', () => {
    const untrackable = draftOn('f', 'v1', rowsOf('a', null, 'c'), { first: 0, last: 1 }, '');
    expect(placeDraft(untrackable, 'v1', rowsOf('a', null, 'c'))).toEqual({ first: 0, last: 1 });
    expect(placeDraft(untrackable, 'v2', rowsOf('a', null, 'c'))).toBeUndefined();
    const empty = { ...draft, anchors: [] };
    expect(placeDraft(empty, 'v2', rowsOf('a'))).toBeUndefined();
  });
});
