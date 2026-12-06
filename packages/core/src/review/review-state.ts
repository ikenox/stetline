import type { DisplayedFile, Row } from '../lineage/display';

/** The set of reviewed review keys. */
export type Reviewed = ReadonlySet<string>;

export type Progress = {
  /** Trackable change lines that are reviewed. */
  readonly reviewed: number;
  /** Trackable change lines. */
  readonly total: number;
  /** Change lines that cannot be tracked (REQ-CORE-UNTRACKABLE). */
  readonly untrackable: number;
};

export class RowOutOfRangeError extends Error {
  override readonly name = 'RowOutOfRangeError';
}

const isChange = (row: Row): boolean => row.kind !== 'context';

/** Whether a row is a change line that can be checked. */
export const isCheckable = (row: Row): row is Row & { readonly key: string } =>
  isChange(row) && row.key !== null;

export const isReviewed = (reviewed: Reviewed, row: Row): boolean =>
  row.key !== null && reviewed.has(row.key);

/** Returns `reviewed` with `keys` set to `on`. */
export const setKeys = (reviewed: Reviewed, keys: Iterable<string>, on: boolean): Reviewed => {
  const next = new Set(reviewed);
  for (const key of keys) {
    if (on) {
      next.add(key);
    } else {
      next.delete(key);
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

/** Toggles one change line (REQ-CORE-LINE-TOGGLE). Context and untrackable lines are left as they are. */
export const toggleRow = (reviewed: Reviewed, file: DisplayedFile, index: number): Reviewed => {
  const row = rowAt(file, index);
  if (!isCheckable(row)) {
    return reviewed;
  }
  return setKeys(reviewed, [row.key], !reviewed.has(row.key));
};

/**
 * Sets every change line between `anchor` and `target` (inclusive, in either order, within the
 * file) to the new state of the target line: the opposite of its current state (REQ-CORE-RANGE-SHIFT,
 * REQ-CORE-RANGE-FILE-SCOPE).
 */
export const applyRange = (
  reviewed: Reviewed,
  file: DisplayedFile,
  anchor: number,
  target: number,
): Reviewed => {
  rowAt(file, anchor);
  const targetRow = rowAt(file, target);
  const on = !isReviewed(reviewed, targetRow);
  const from = Math.min(anchor, target);
  const to = Math.max(anchor, target);
  return setKeys(reviewed, checkableKeys(file.rows.slice(from, to + 1)), on);
};

/**
 * Toggles a whole hunk (REQ-CORE-HUNK-TOGGLE): clears it when every change line in it is reviewed,
 * otherwise marks every change line reviewed.
 */
export const toggleHunk = (
  reviewed: Reviewed,
  file: DisplayedFile,
  hunkIndex: number,
): Reviewed => {
  const hunk = file.hunks[hunkIndex];
  if (hunk === undefined) {
    throw new RowOutOfRangeError(`hunk ${hunkIndex} is out of range for ${file.path}`);
  }
  const keys = checkableKeys(file.rows.slice(hunk.firstRow, hunk.firstRow + hunk.rowCount));
  const allReviewed = keys.length > 0 && keys.every((key) => reviewed.has(key));
  return setKeys(reviewed, keys, !allReviewed);
};

/** Keys of the checkable change lines among `rows`. */
export const checkableKeys = (rows: readonly Row[]): string[] =>
  rows.filter(isCheckable).map((row) => row.key);

/** Progress of a file (REQ-CORE-FILE-PROGRESS). */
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
