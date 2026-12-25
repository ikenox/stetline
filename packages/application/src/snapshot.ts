import { observeWorkingTree } from '@stetline/lineage';
import type { SnapshotRecord, SnapshotRef } from '@stetline/lineage';

import type { LocalRepository, ReviewStore } from './ports';

export type SnapshotDependencies = {
  readonly store: Pick<ReviewStore, 'snapshots' | 'observeSnapshot'>;
  readonly local: Pick<LocalRepository, 'retain'>;
};

/**
 * Records the observed working tree as a snapshot unless it is the same as the last one, and
 * keeps it reachable (REQ-APP-OBSERVE).
 */
export const recordSnapshot = async (
  deps: SnapshotDependencies,
  worktree: string,
  ref: SnapshotRef,
  now: number,
): Promise<SnapshotRecord> => {
  // The snapshot is made reachable before it is recorded. Whether it is new is decided again
  // atomically by the store, since another observation may record a snapshot in between.
  const observation = observeWorkingTree(await deps.store.snapshots(worktree), ref);
  if (observation.kind === 'new') {
    await deps.local.retain(ref);
  }
  const recorded = await deps.store.observeSnapshot(worktree, ref, now);
  if (recorded.added && observation.kind === 'same') {
    await deps.local.retain(ref);
  }
  return recorded.snapshot;
};
