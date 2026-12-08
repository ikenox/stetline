import { describe, expect, test } from 'vitest';

import type { SnapshotRecord } from './graph';
import { snapshotId } from './graph';
import { displayedDiff, observeWorkingTree } from './target';

const branch = { head: 'H', base: 'B' };
const snapshot = { tree: 'W', head: 'H' };

const record = (tree: string, head: string, seq: number): SnapshotRecord => ({
  tree,
  head,
  seq,
  observedAt: 0,
});

describe('displayedDiff', () => {
  test('shows the working tree against HEAD from HEAD to the snapshot', () => {
    expect(displayedDiff({ kind: 'working-tree', against: 'head', snapshot }, branch)).toEqual({
      kind: 'ok',
      diff: { old: 'H', newTree: 'W', newState: snapshotId(snapshot) },
    });
  });

  test('shows the working tree against the mainline from the merge-base to the snapshot', () => {
    expect(displayedDiff({ kind: 'working-tree', against: 'mainline', snapshot }, branch)).toEqual({
      kind: 'ok',
      diff: { old: 'B', newTree: 'W', newState: snapshotId(snapshot) },
    });
  });

  test('shows commits from the first parent of the first commit to the last commit', () => {
    expect(
      displayedDiff(
        {
          kind: 'commits',
          from: { sha: 'C1', parents: ['P1', 'P2'] },
          to: { sha: 'C3', parents: ['C2'] },
        },
        branch,
      ),
    ).toEqual({ kind: 'ok', diff: { old: 'P1', newTree: 'C3', newState: 'C3' } });
  });

  test('cannot show commits from a root commit', () => {
    expect(
      displayedDiff(
        { kind: 'commits', from: { sha: 'R', parents: [] }, to: { sha: 'R', parents: [] } },
        branch,
      ),
    ).toEqual({ kind: 'unavailable', reason: 'commit R has no parent' });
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
