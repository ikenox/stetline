import type { Commit, SnapshotRecord, SnapshotRef } from './graph';
import { snapshotId } from './graph';

/** Where the current branch stands. */
export type Branch = {
  /** The commit of HEAD. */
  readonly head: string;
  /** `merge-base(mainline, HEAD)`. */
  readonly base: string;
};

/**
 * What a displayed diff shows. Displaying the working tree observes it, so its target carries the
 * snapshot recorded for that observation.
 */
export type Target =
  /** The working tree against HEAD, or the branch and the working tree against the mainline. */
  | {
      readonly kind: 'working-tree';
      readonly against: 'head' | 'mainline';
      readonly snapshot: SnapshotRef;
    }
  /** Commits `from ..= to` of the current branch. */
  | { readonly kind: 'commits'; readonly from: Commit; readonly to: Commit };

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
 * The old (O) and new (T) sides of the displayed diff of a target:
 * - the working tree against HEAD: HEAD and the snapshot;
 * - the working tree against the mainline: the merge-base with the mainline and the snapshot;
 * - commits `from ..= to`: the first parent of `from`, and `to`.
 */
export const displayedDiff = (
  target: Target,
  branch: Branch,
):
  | { readonly kind: 'ok'; readonly diff: DisplayedDiff }
  | { readonly kind: 'unavailable'; readonly reason: string } => {
  if (target.kind === 'working-tree') {
    return {
      kind: 'ok',
      diff: {
        old: target.against === 'head' ? branch.head : branch.base,
        newTree: target.snapshot.tree,
        newState: snapshotId(target.snapshot),
      },
    };
  }
  const parent = target.from.parents[0];
  if (parent === undefined) {
    return { kind: 'unavailable', reason: `commit ${target.from.sha} has no parent` };
  }
  return { kind: 'ok', diff: { old: parent, newTree: target.to.sha, newState: target.to.sha } };
};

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
