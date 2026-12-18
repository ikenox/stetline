import type { SnapshotRecord, SnapshotRef } from './graph';
import { snapshotId } from './graph';

/**
 * What a displayed diff shows, against `merge-base(B, H)` where B is the base and H the target's
 * head (REQ-APP-TARGET-WORKTREE, REQ-APP-TARGET-BRANCH). Displaying the working tree observes it,
 * so its target carries the snapshot recorded for that observation.
 */
export type Target =
  /** The working tree, with its uncommitted changes. */
  | { readonly kind: 'working-tree'; readonly snapshot: SnapshotRef }
  /** A commit: a branch's tip. */
  | { readonly kind: 'commit'; readonly sha: string };

/** The two ends of a displayed diff. */
export type DisplayedDiff = {
  /** O, a commit. */
  readonly old: string;
  /** T as a tree-ish to compute the diff to. */
  readonly newTree: string;
  /** The state id of T, to look up births on. */
  readonly newState: string;
};

/**
 * The old (O) and new (T) sides of the displayed diff of a target, whose O is `base`
 * (`merge-base(B, H)`): T is the snapshot of the working tree, or the commit.
 */
export const displayedDiff = (target: Target, base: string): DisplayedDiff =>
  target.kind === 'working-tree'
    ? { old: base, newTree: target.snapshot.tree, newState: snapshotId(target.snapshot) }
    : { old: base, newTree: target.sha, newState: target.sha };

/**
 * What to do with the working tree observed for display. A snapshot whose contents are the same
 * as the last one observed on the same HEAD is that snapshot, so no new one is recorded. Otherwise
 * the observation is recorded as a new snapshot, whose parents are HEAD and that last one.
 */
export const observeWorkingTree = (
  recorded: readonly SnapshotRecord[],
  observed: SnapshotRef,
): { readonly kind: 'same'; readonly snapshot: SnapshotRecord } | { readonly kind: 'new' } => {
  const last = recorded.filter((snapshot) => snapshot.head === observed.head).at(-1);
  return last !== undefined && last.tree === observed.tree
    ? { kind: 'same', snapshot: last }
    : { kind: 'new' };
};
