import type { DisplayedFile, Row } from '@kaiko/lineage';

import type { Reviewed } from './review-state';
import { isCheckable } from './review-state';

// Groups of changes the agent posts (REQ-APP-GROUP): a tree of groups, each with a title and a
// summary, whose leaves hold changed lines by their review keys. Which group a line is in is
// decided by its key alone: a line no group holds is ungrouped, wherever it is (REQ-APP-GROUP-TRACK).

/** A group as the agent posts it: child groups or items, never both. */
export type GroupInput = {
  readonly title: string;
  readonly summary: string;
  readonly groups?: readonly GroupInput[] | undefined;
  /**
   * `path` for every changed line of a file, or `path:first-last` for those of new-side lines with
   * the removed lines shown before and between them.
   */
  readonly items?: readonly string[] | undefined;
};

/** What an item named when the grouping was posted: the changed lines it held. */
export type GroupItem = {
  /** The path of the file when posted. */
  readonly path: string;
  readonly keys: readonly string[];
};

export type Group = {
  readonly title: string;
  readonly summary: string;
  /** Child groups, in order; empty for a group that holds items. */
  readonly groups: readonly Group[];
  /** Items, in order; empty for a group that holds child groups. */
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

/** The file of the displayed diff at `path`, on either side. */
const fileAt = (files: readonly DisplayedFile[], path: string): DisplayedFile | undefined =>
  files.find((file) => file.path === path || file.newPath === path || file.oldPath === path);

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
 * before and between them.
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
    const end = file.rows.findLastIndex(inRange);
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
  return { path: file.path, keys: rows.filter(isCheckable).map((row) => row.key) };
};

const resolveGroup = (
  input: GroupInput,
  files: readonly DisplayedFile[],
  problems: string[],
): Group => {
  const groups = input.groups ?? [];
  const items = input.items ?? [];
  if (groups.length > 0 && items.length > 0) {
    problems.push(`${input.title}: a group holds child groups or items, not both.`);
  } else if (groups.length === 0 && items.length === 0) {
    problems.push(`${input.title}: the group is empty.`);
  }
  return {
    title: input.title,
    summary: input.summary,
    groups: groups.map((group) => resolveGroup(group, files, problems)),
    items: items.flatMap((item) => resolveItem(item, files, problems) ?? []),
  };
};

/** The groups that hold items, depth first: those a line can be in. */
export const leafGroups = (grouping: Grouping): readonly Group[] => {
  const leaves: Group[] = [];
  const visit = (group: Group) => {
    if (group.groups.length === 0) {
      leaves.push(group);
    }
    group.groups.forEach(visit);
  };
  grouping.groups.forEach(visit);
  return leaves;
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
  const leaves = leafGroups(grouping);
  const holder = new Map<string, number>();
  leaves.forEach((leaf, index) => {
    for (const item of leaf.items) {
      for (const key of item.keys) {
        const other = holder.get(key);
        if (other === index) {
          problems.push(`${item.path}: a changed line is named twice in "${leaf.title}".`);
        } else if (other !== undefined) {
          const title = leaves[other]?.title ?? '';
          problems.push(`${item.path}: a changed line is in both "${title}" and "${leaf.title}".`);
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

/** The leaf group of each review key, by its index in `leafGroups`. */
export const groupOfKeys = (grouping: Grouping): ReadonlyMap<string, number> => {
  const groupOf = new Map<string, number>();
  leafGroups(grouping).forEach((leaf, index) => {
    for (const item of leaf.items) {
      for (const key of item.keys) {
        groupOf.set(key, index);
      }
    }
  });
  return groupOf;
};

/**
 * The leaf group of each row of a file, by its index in `leafGroups` (REQ-APP-GROUP-TRACK): for a
 * changed line held by a group, that group; for any other changed line, null (ungrouped); for an
 * unchanged line, undefined.
 */
export const placeRows = (
  groupOf: ReadonlyMap<string, number>,
  file: DisplayedFile,
): readonly (number | null | undefined)[] =>
  file.rows.map((row) =>
    !isChange(row) ? undefined : row.key === null ? null : (groupOf.get(row.key) ?? null),
  );

/** Reviewed and total trackable changed lines of a file in one group. */
export type GroupProgress = { readonly reviewed: number; readonly total: number };

/** The progress of each group a file has lines in, by its index in `leafGroups`. */
export const groupProgress = (
  groupOf: ReadonlyMap<string, number>,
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
  /** How many of its lines cannot be tracked (REQ-APP-UNTRACKABLE). */
  readonly untrackable: number;
};

/**
 * The runs of changed lines no group holds, file by file: consecutive changed rows, split by
 * unchanged rows, that are ungrouped (REQ-APP-GROUP-TRACK).
 */
export const ungroupedRuns = (
  grouping: Grouping | null,
  files: readonly DisplayedFile[],
): readonly UngroupedRun[] => {
  const groupOf = grouping === null ? new Map<string, number>() : groupOfKeys(grouping);
  const runs: UngroupedRun[] = [];
  for (const file of files) {
    const places = placeRows(groupOf, file);
    let run: Row[] = [];
    const flush = () => {
      if (run.length === 0) {
        return;
      }
      const span = (lines: readonly (number | null)[]): readonly [number, number] | null => {
        const present = lines.filter((line): line is number => line !== null);
        const first = present[0];
        const last = present.at(-1);
        return first === undefined || last === undefined ? null : [first, last];
      };
      runs.push({
        path: file.path,
        newLines: span(run.filter((row) => row.kind === 'add').map((row) => row.newLine)),
        oldLines: span(run.filter((row) => row.kind === 'del').map((row) => row.oldLine)),
        untrackable: run.filter((row) => row.key === null).length,
      });
      run = [];
    };
    file.rows.forEach((row, index) => {
      if (places[index] === null) {
        run.push(row);
      } else {
        flush();
      }
    });
    flush();
  }
  return runs;
};

/** `path:3-5`, `path:3`, or `path (removed old lines 3-5)` for a run that only removes lines. */
export const formatRun = (run: UngroupedRun): string => {
  const span = ([first, last]: readonly [number, number]) =>
    first === last ? `${first}` : `${first}-${last}`;
  const where =
    run.newLines !== null
      ? `${run.path}:${span(run.newLines)}`
      : run.oldLines !== null
        ? `${run.path} (removed old lines ${span(run.oldLines)})`
        : run.path;
  return run.untrackable > 0 ? `${where} (${run.untrackable} untrackable)` : where;
};
