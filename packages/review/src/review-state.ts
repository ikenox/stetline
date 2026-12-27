import type { DisplayedFile, ReviewKey, Row } from '@stetline/lineage';

/** Who marked a line as reviewed: the reviewer, or the agent for them (REQ-APP-MARK-AGENT). */
export type MarkedBy = 'user' | 'agent';

/** The reviewed review keys, each with who marked it. */
export type Reviewed = ReadonlyMap<ReviewKey, MarkedBy>;

export type Progress = {
  /** Trackable change lines that are reviewed. */
  readonly reviewed: number;
  /** Trackable change lines. */
  readonly total: number;
  /** Change lines that cannot be tracked (REQ-APP-UNTRACKABLE). */
  readonly untrackable: number;
};

export class RowOutOfRangeError extends Error {
  override readonly name = 'RowOutOfRangeError';
}

const isChange = (row: Row): boolean => row.kind !== 'context';

/** Whether a row is a change line that can be checked. */
export const isCheckable = (row: Row): row is Row & { readonly key: ReviewKey } =>
  isChange(row) && row.key !== null;

export const isReviewed = (reviewed: Reviewed, row: Row): boolean =>
  row.key !== null && reviewed.has(row.key);

/**
 * Returns `reviewed` with `keys` marked by `by`, or cleared when it is null. A key already marked
 * stays with who marked it first.
 */
export const setKeys = (
  reviewed: Reviewed,
  keys: Iterable<ReviewKey>,
  by: MarkedBy | null,
): Reviewed => {
  const next = new Map(reviewed);
  for (const key of keys) {
    if (by === null) {
      next.delete(key);
    } else if (!next.has(key)) {
      next.set(key, by);
    }
  }
  return next;
};

const rowAt = (file: DisplayedFile, index: number): Row => {
  const row = file.rows[index];
  if (row === undefined) {
    throw new RowOutOfRangeError(`row ${index} is out of range for ${file.path}`);
  }
  return row;
};

/**
 * Marks the change lines among rows `first ..= last` of a file as reviewed by `by`, or clears them
 * when it is null (REQ-APP-MARK). Context and untrackable lines are left as they are.
 */
export const markRows = (
  reviewed: Reviewed,
  file: DisplayedFile,
  range: { readonly first: number; readonly last: number },
  by: MarkedBy | null,
): Reviewed => {
  if (range.first > range.last) {
    throw new RowOutOfRangeError(`rows ${range.first}..${range.last} are not a range`);
  }
  rowAt(file, range.first);
  rowAt(file, range.last);
  return setKeys(reviewed, checkableKeys(file.rows.slice(range.first, range.last + 1)), by);
};

/** Keys of the checkable change lines among `rows`. */
export const checkableKeys = (rows: readonly Row[]): ReviewKey[] =>
  rows.filter(isCheckable).map((row) => row.key);

/** Progress of a file (REQ-APP-FILE-PROGRESS). */
export const fileProgress = (reviewed: Reviewed, file: DisplayedFile): Progress => {
  let done = 0;
  let total = 0;
  let untrackable = 0;
  for (const row of file.rows) {
    if (!isChange(row)) {
      continue;
    }
    if (row.key === null) {
      untrackable++;
      continue;
    }
    total++;
    if (reviewed.has(row.key)) {
      done++;
    }
  }
  return { reviewed: done, total, untrackable };
};

/** Whether every change line of a file is checkable and reviewed. */
export const isFileComplete = (progress: Progress): boolean =>
  progress.untrackable === 0 && progress.total > 0 && progress.reviewed === progress.total;
