import type { LocalRepository, ReviewStore } from './ports';

/** Data are kept for 90 days after they were last used (REQ-APP-RETENTION). */
export const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export type RetentionDependencies = {
  readonly store: Pick<ReviewStore, 'prune'>;
  readonly local: Pick<LocalRepository, 'release'>;
};

/** Deletes reviewed lines, comments and snapshots unused for 90 days (REQ-APP-RETENTION). */
export const prune = async (deps: RetentionDependencies, now: number): Promise<void> => {
  for (const snapshot of await deps.store.prune(now - RETENTION_MS)) {
    await deps.local.release(snapshot);
  }
};
