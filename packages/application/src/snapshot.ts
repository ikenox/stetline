import type { SnapshotRecord, SnapshotRef } from '@kaiko/lineage';
import { observeWorkingTree } from '@kaiko/lineage';

import type { LocalRepository, ReviewStore } from './ports';

export type SnapshotDependencies = {
  readonly store: Pick<ReviewStore, 'snapshots' | 'touchSnapshot' | 'addSnapshot'>;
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
  const observation = observeWorkingTree(await deps.store.snapshots(worktree), ref);
  if (observation.kind === 'same') {
    await deps.store.touchSnapshot(worktree, observation.snapshot.seq, now);
    return { ...observation.snapshot, observedAt: now };
  }
  await deps.local.retain(ref);
  return deps.store.addSnapshot(worktree, ref, now);
};
