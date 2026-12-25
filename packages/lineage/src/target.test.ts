import { describe, expect, test } from 'vitest';

import { snapshotId } from './graph';
import type { SnapshotRecord } from './graph';
import { displayedDiff, observeWorkingTree } from './target';

const snapshot = { tree: 'W', head: 'H' };

const record = (tree: string, head: string, seq: number): SnapshotRecord => ({
  tree,
  head,
  seq,
  observedAt: 0,
});

describe('displayedDiff', () => {
  test('shows the working tree from the base to the snapshot', () => {
    expect(displayedDiff({ kind: 'working-tree', snapshot }, 'B')).toEqual({
      old: 'B',
      newTree: 'W',
      newState: snapshotId(snapshot),
    });
  });

  test('shows a commit from the base to the commit', () => {
    expect(displayedDiff({ kind: 'commit', sha: 'C3' }, 'B')).toEqual({
      old: 'B',
      newTree: 'C3',
      newState: 'C3',
    });
  });
});

describe('observeWorkingTree', () => {
  test('records the first observation', () => {
    expect(observeWorkingTree([], { tree: 'W', head: 'H' })).toEqual({ kind: 'new' });
  });

  test('keeps the last snapshot on the same HEAD when the contents are the same', () => {
    const last = record('W', 'H', 2);
    expect(
      observeWorkingTree([record('W', 'H', 0), record('X', 'H', 1), last], {
        tree: 'W',
        head: 'H',
      }),
    ).toEqual({ kind: 'same', snapshot: last });
  });

  test('records contents that differ from the last snapshot on the same HEAD', () => {
    expect(
      observeWorkingTree([record('W', 'H', 0), record('X', 'H', 1)], { tree: 'W', head: 'H' }),
    ).toEqual({ kind: 'new' });
  });

  test('records the same contents on another HEAD', () => {
    expect(observeWorkingTree([record('W', 'G', 0)], { tree: 'W', head: 'H' })).toEqual({
      kind: 'new',
    });
  });

  test('compares only with snapshots on the same HEAD', () => {
    const last = record('W', 'H', 0);
    expect(observeWorkingTree([last, record('X', 'G', 1)], { tree: 'W', head: 'H' })).toEqual({
      kind: 'same',
      snapshot: last,
    });
  });
});
