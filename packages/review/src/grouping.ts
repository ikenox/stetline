import type { DisplayedFile, ReviewKey, Row } from '@stetline/lineage';

import { quotePath } from './quote';
import { isCheckable } from './review-state';
import type { Reviewed } from './review-state';

// Groups of changes the agent posts (REQ-APP-GROUP): groups in order, each with a title and a
// summary, holding changed lines by their review keys. Which group a line is in is decided by its
// key alone: a line no group holds is ungrouped, wherever it is (REQ-APP-GROUP-TRACK).

/** A group as the agent posts it. */
export type GroupInput = {
  readonly title: string;
  readonly summary: string;
  /**
   * `path` for every changed line of a file, or `path:first-last` for those of new-side lines with
   * the removed lines shown before and between them.
   */
  readonly items: readonly string[];
};

/** What an item named when the grouping was posted: the changed lines it held. */
export type GroupItem = {
  /** The path of the file when posted. */
  readonly path: string;
  readonly keys: readonly ReviewKey[];
};

export type Group = {
  readonly title: string;
  readonly summary: string;
  /** In order. */
  readonly items: readonly GroupItem[];
};

/** The groups of a workspace's changes, as the agent last posted them. */
export type Grouping = { readonly groups: readonly Group[] };

/** A grouping the agent posted names something the displayed diff does not have, or breaks a rule. */
export class GroupingError extends Error {
  override readonly name = 'GroupingError';
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(problems.join('\n'));
    this.problems = problems;
  }
}

const isChange = (row: Row): boolean => row.kind !== 'context';

/**
 * The file of the displayed diff at `path`: the file that has it as its path now, or else the one
 * that had it before a move. A path can be both, when one file moved away and another moved in.
 */
const fileAt = (files: readonly DisplayedFile[], path: string): DisplayedFile | undefined =>
  files.find((file) => file.path === path || file.newPath === path) ??
  files.find((file) => file.oldPath === path);

/** `path`, or `path:first-last` / `path:line` read from its end, as paths may hold colons. */
const parseItem = (
  item: string,
  files: readonly DisplayedFile[],
): { readonly path: string; readonly lines: readonly [number, number] | null } => {
  const range = /^(.+):(\d+)(?:-(\d+))?$/.exec(item);
  if (range === null || fileAt(files, item) !== undefined) {
    return { path: item, lines: null };
  }
  const [, path = '', first = '', last] = range;
  return { path, lines: [Number(first), Number(last ?? first)] };
};

/**
 * The review keys of the changed lines an item names in a file: every changed line of the file,
 * or those from the row of new-side line `first` to that of `last`, with the removed lines shown
 * before and between them, and after them when they end the file.
 * Untrackable lines have no key and are left out.
 */
const resolveItem = (
  item: string,
  files: readonly DisplayedFile[],
  problems: string[],
): GroupItem | undefined => {
  const { path, lines } = parseItem(item, files);
  const file = fileAt(files, path);
  if (file === undefined) {
    problems.push(`${item}: ${path} is not a changed file of the diff.`);
    return undefined;
  }
  let rows: readonly Row[] = file.rows;
  if (lines !== null) {
    const [first, last] = lines;
    if (first < 1 || first > last) {
      problems.push(`${item}: lines ${first}-${last} are not a range.`);
      return undefined;
    }
    const inRange = (row: Row) =>
      row.kind !== 'del' && row.newLine !== null && row.newLine >= first && row.newLine <= last;
    // A removed line is shown before the line that follows it, so it goes with that line.
    let start = file.rows.findIndex(inRange);
    while (start > 0 && file.rows[start - 1]?.kind === 'del') {
      start--;
    }
    let end = file.rows.findLastIndex(inRange);
    // Removed lines that end the file have no line after them: they go with the last line.
    let after = end + 1;
    while (file.rows[after]?.kind === 'del') {
      after++;
    }
    if (after === file.rows.length) {
      end = after - 1;
    }
    rows = start === -1 ? [] : file.rows.slice(start, end + 1);
  }
  if (!rows.some(isChange)) {
    problems.push(
      lines === null
        ? `${item}: the file has no changed lines.`
        : `${item}: the lines hold no changed line of the diff (name a removed file by its path alone).`,
    );
    return undefined;
  }
  const keys = rows.filter(isCheckable).map((row) => row.key);
  if (keys.length === 0) {
    problems.push(`${item}: its changed lines cannot be tracked, so they cannot be grouped.`);
    return undefined;
  }
  return { path: file.path, keys };
};

const resolveGroup = (
  input: GroupInput,
  files: readonly DisplayedFile[],
  problems: string[],
): Group => {
  if (input.items.length === 0) {
    problems.push(`${input.title}: the group is empty.`);
  }
  return {
    title: input.title,
    summary: input.summary,
    items: input.items.flatMap((item) => resolveItem(item, files, problems) ?? []),
  };
};

/**
 * Resolves a grouping the agent posted against the displayed diff (REQ-APP-GROUP-RESOLVE): each item
 * becomes the review keys of the changed lines it names, and from then on it is those keys alone.
 * Throws a `GroupingError` naming every problem, so that a grouping is taken whole or not at all.
 */
export const resolveGrouping = (
  groups: readonly GroupInput[],
  files: readonly DisplayedFile[],
): Grouping => {
  const problems: string[] = [];
  if (groups.length === 0) {
    problems.push('The grouping has no groups.');
  }
  const grouping = { groups: groups.map((group) => resolveGroup(group, files, problems)) };
  const holder = new Map<ReviewKey, number>();
  grouping.groups.forEach((group, index) => {
    for (const item of group.items) {
      for (const key of item.keys) {
        const other = holder.get(key);
        if (other === index) {
          problems.push(`${item.path}: a changed line is named twice in "${group.title}".`);
        } else if (other !== undefined) {
          const title = grouping.groups[other]?.title ?? '';
          problems.push(`${item.path}: a changed line is in both "${title}" and "${group.title}".`);
        }
        holder.set(key, index);
      }
    }
  });
  if (problems.length > 0) {
    throw new GroupingError([...new Set(problems)]);
  }
  return grouping;
};

/** The group of each review key, by its index in the grouping. */
export const groupOfKeys = (grouping: Grouping): ReadonlyMap<ReviewKey, number> => {
  const groupOf = new Map<ReviewKey, number>();
  grouping.groups.forEach((group, index) => {
    for (const item of group.items) {
      for (const key of item.keys) {
        groupOf.set(key, index);
      }
    }
  });
  return groupOf;
};

/**
 * The group of each row of a file, by its index in the grouping (REQ-APP-GROUP-TRACK): for a
 * changed line held by a group, that group; for any other changed line, null (ungrouped); for an
 * unchanged line, undefined.
 */
export const placeRows = (
  groupOf: ReadonlyMap<ReviewKey, number>,
  file: DisplayedFile,
): readonly (number | null | undefined)[] =>
  file.rows.map((row) =>
    !isChange(row) ? undefined : row.key === null ? null : (groupOf.get(row.key) ?? null),
  );

/** Reviewed and total trackable changed lines of a file in one group. */
export type GroupProgress = { readonly reviewed: number; readonly total: number };

/** The progress of each group a file has lines in, by its index in the grouping. */
export const groupProgress = (
  groupOf: ReadonlyMap<ReviewKey, number>,
  reviewed: Reviewed,
  file: DisplayedFile,
): ReadonlyMap<number, GroupProgress> => {
  const progress = new Map<number, GroupProgress>();
  for (const row of file.rows) {
    if (!isCheckable(row)) {
      continue;
    }
    const group = groupOf.get(row.key);
    if (group === undefined) {
      continue;
    }
    const before = progress.get(group) ?? { reviewed: 0, total: 0 };
    progress.set(group, {
      reviewed: before.reviewed + (reviewed.has(row.key) ? 1 : 0),
      total: before.total + 1,
    });
  }
  return progress;
};

/** A run of changed lines of a file that no group holds. */
export type UngroupedRun = {
  readonly path: string;
  /** The new-side lines of its added lines, or null when it only removes lines. */
  readonly newLines: readonly [number, number] | null;
  /** The old-side lines of its removed lines, or null when it only adds lines. */
  readonly oldLines: readonly [number, number] | null;
  /**
   * For a run that only removes lines, the new-side line they are shown next to, by which a range
   * names them: shown before that line, or after the file's last line; null in a removed file.
   */
  readonly shown: { readonly before: number } | { readonly after: number } | null;
};

/**
 * The runs of changed lines no group holds, file by file: consecutive changed rows, split by
 * unchanged rows, that are ungrouped (REQ-APP-GROUP-TRACK). Untrackable lines are left out: they
 * cannot be grouped (REQ-APP-UNTRACKABLE).
 */
export const ungroupedRuns = (
  grouping: Grouping | null,
  files: readonly DisplayedFile[],
): readonly UngroupedRun[] => {
  const groupOf = grouping === null ? new Map<ReviewKey, number>() : groupOfKeys(grouping);
  const span = (lines: readonly (number | null)[]): readonly [number, number] | null => {
    const present = lines.filter((line): line is number => line !== null);
    const first = present[0];
    const last = present.at(-1);
    return first === undefined || last === undefined ? null : [first, last];
  };
  const runs: UngroupedRun[] = [];
  for (const file of files) {
    const places = placeRows(groupOf, file);
    const newLineOf = (row: Row | undefined) =>
      row?.kind === 'del' ? null : (row?.newLine ?? null);
    let first = -1;
    const flush = (end: number) => {
      if (first === -1) {
        return;
      }
      const run = file.rows.slice(first, end);
      const newLines = span(run.filter((row) => row.kind === 'add').map((row) => row.newLine));
      let shown: UngroupedRun['shown'] = null;
      if (newLines === null) {
        const next = file.rows.slice(end).find((row) => row.kind !== 'del');
        const before = file.rows.slice(0, first).findLast((row) => row.kind !== 'del');
        const nextLine = newLineOf(next);
        const beforeLine = newLineOf(before);
        shown =
          nextLine !== null
            ? { before: nextLine }
            : beforeLine !== null
              ? { after: beforeLine }
              : null;
      }
      runs.push({
        path: file.path,
        newLines,
        oldLines: span(run.filter((row) => row.kind === 'del').map((row) => row.oldLine)),
        shown,
      });
      first = -1;
    };
    file.rows.forEach((row, index) => {
      if (places[index] === null && row.key !== null) {
        if (first === -1) {
          first = index;
        }
      } else {
        flush(index);
      }
    });
    flush(file.rows.length);
  }
  return runs;
};

/**
 * A run as the agent names lines: `path:3-5`, `path:3`; for a run that only removes lines, the
 * line a range takes it with, e.g. `path:7 (removed old lines 3-5, shown before line 7)`.
 */
export const formatRun = (run: UngroupedRun): string => {
  const path = quotePath(run.path);
  const span = ([first, last]: readonly [number, number]) =>
    first === last ? `${first}` : `${first}-${last}`;
  if (run.newLines !== null) {
    return `${path}:${span(run.newLines)}`;
  }
  const removed =
    run.oldLines === null ? 'removed lines' : `removed old lines ${span(run.oldLines)}`;
  if (run.shown === null) {
    return `${path} (${removed})`;
  }
  return 'before' in run.shown
    ? `${path}:${run.shown.before} (${removed}, shown before line ${run.shown.before})`
    : `${path}:${run.shown.after} (${removed}, shown after line ${run.shown.after}, the last)`;
};

/** The most runs a list names; the rest are counted. */
const MAX_LISTED_RUNS = 50;

/** The runs as list items for a message, at most 50, the rest counted. */
export const listRuns = (runs: readonly UngroupedRun[]): readonly string[] => {
  const shown = runs.slice(0, MAX_LISTED_RUNS).map((run) => `- ${formatRun(run)}`);
  const more = runs.length - shown.length;
  return more > 0 ? [...shown, `- and ${more} more`] : shown;
};
