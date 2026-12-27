import type { DisplayedFile, ReviewKey, Row } from '@stetline/lineage';

import { fileAt, resolveItem } from './items';
import type { GroupItem } from './items';
import { quotePath } from './quote';
import { checkableKeys, isCheckable } from './review-state';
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
   * the removed lines shown before and between them (`resolveItem`).
   */
  readonly items: readonly string[];
};

export type Group = {
  /**
   * Given when the group is posted or created, and kept through changes of it. Posting the whole grouping again
   * gives new ones, so an ID never names a group of another grouping than the one it was read from.
   */
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  /** In order. */
  readonly items: readonly GroupItem[];
};

/** The groups of a workspace's changes, as the agent last posted or changed them. */
export type Grouping = { readonly groups: readonly Group[] };

/** A group to add to a grouping (REQ-APP-GROUP-EDIT). */
export type GroupCreation = GroupInput & {
  /** The ID of the group to put it before; last without one. */
  readonly before?: string | undefined;
};

/** What to change in a group (REQ-APP-GROUP-EDIT); what is left out stays as it is. */
export type GroupPatch = {
  readonly title?: string | undefined;
  readonly summary?: string | undefined;
  /** Lines to put in the group, named as the items of a `GroupInput`. */
  readonly addItems?: readonly string[] | undefined;
  /** Files of the group to put before another of its files, or last; one after the other. */
  readonly fileOrder?:
    | readonly { readonly file: string; readonly before?: string | undefined }[]
    | undefined;
};

/** A grouping the agent posted names something the displayed diff does not have, or breaks a rule. */
export class GroupingError extends Error {
  override readonly name = 'GroupingError';
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(problems.join('\n'));
    this.problems = problems;
  }
}

/** Throws a `GroupingError` when there are problems, each named once. */
const refuseIfAny = (problems: readonly string[]): void => {
  if (problems.length > 0) {
    throw new GroupingError([...new Set(problems)]);
  }
};

const isChange = (row: Row): boolean => row.kind !== 'context';

const resolveGroup = (
  input: GroupInput,
  files: readonly DisplayedFile[],
  problems: string[],
  newId: () => string,
): Group => {
  if (input.items.length === 0) {
    problems.push(`${input.title}: the group is empty.`);
  }
  return {
    id: newId(),
    title: input.title,
    summary: input.summary,
    items: input.items.flatMap((item) => resolveItem(item, files, problems) ?? []),
  };
};

/**
 * Resolves a grouping the agent posted against the displayed diff (REQ-APP-GROUP-RESOLVE): each item
 * becomes the review keys of the changed lines it names, and from then on it is those keys alone.
 * `newId` gives each group its ID. A line named for several groups is in the last of them; `moved`
 * tells those lines. Naming one twice is no mistake to refuse: a merge that keeps the changes of both
 * sides can leave two copies of a line with one birth, so one key, and a range may hold both.
 * Throws a `GroupingError` naming every problem, so that a grouping is taken whole or not at all.
 */
export const resolveGrouping = (
  inputs: readonly GroupInput[],
  files: readonly DisplayedFile[],
  newId: () => string,
): { readonly grouping: Grouping; readonly moved: readonly MovedLines[] } => {
  const problems: string[] = [];
  if (inputs.length === 0) {
    problems.push('The grouping has no groups.');
  }
  const named = { groups: inputs.map((group) => resolveGroup(group, files, problems, newId)) };
  refuseIfAny(problems);
  const holder = groupOfKeys(named);
  const groups = named.groups.map((group, index) => {
    const held = new Set<ReviewKey>();
    const items = group.items.map((item) => ({
      ...item,
      keys: item.keys.filter((key) => {
        const isNew = holder.get(key) === index && !held.has(key);
        held.add(key);
        return isNew;
      }),
    }));
    return { ...group, items: items.filter((item) => item.keys.length > 0) };
  });
  const moved = named.groups.flatMap(({ title, items }, index) => {
    const keys = new Set(items.flatMap((item) => item.keys));
    return linesFrom(title, files, (key) => keys.has(key) && holder.get(key) !== index);
  });
  return { grouping: { groups }, moved };
};

/**
 * The files of the displayed diff an item has lines in, the one it was posted for first. There can be
 * several, as copies of a line with one birth may be in two files.
 */
const filesOfItems = (
  files: readonly DisplayedFile[],
): ((item: GroupItem) => readonly DisplayedFile[]) => {
  const filesOf = new Map<ReviewKey, DisplayedFile[]>();
  for (const file of files) {
    for (const key of new Set(checkableKeys(file.rows))) {
      filesOf.set(key, [...(filesOf.get(key) ?? []), file]);
    }
  }
  return (item) => {
    const shown = new Set(item.keys.flatMap((key) => filesOf.get(key) ?? []));
    const posted = fileAt(files, item.path);
    return posted !== undefined && shown.has(posted)
      ? [...new Set([posted, ...shown])]
      : [...shown];
  };
};

/** The files of the displayed diff a group has lines in, in the agent's order. */
export const filesOfGroup = (
  group: Group,
  files: readonly DisplayedFile[],
): readonly DisplayedFile[] => [...new Set(group.items.flatMap(filesOfItems(files)))];

/**
 * Puts the lines of an item in the group `id`, out of the group each was in. Those of a file the
 * group has go with it, so that the file keeps its place; another file goes last.
 */
const assign = (
  groups: readonly Group[],
  id: string,
  added: GroupItem,
  files: readonly DisplayedFile[],
): readonly Group[] => {
  const filesOf = filesOfItems(files);
  const named = new Set(added.keys);
  return groups.map((group) => {
    if (group.id !== id) {
      const items = group.items.map((item) => ({
        ...item,
        keys: item.keys.filter((key) => !named.has(key)),
      }));
      return { ...group, items: items.filter((item) => item.keys.length > 0) };
    }
    const held = new Set(group.items.flatMap((item) => item.keys));
    const keys = added.keys.filter((key) => !held.has(key));
    if (keys.length === 0) {
      return group;
    }
    const [file] = filesOf(added);
    const last = group.items.findLastIndex((item) => filesOf(item)[0] === file);
    const items = [...group.items];
    items.splice(last === -1 ? items.length : last + 1, 0, { ...added, keys });
    return { ...group, items };
  });
};

/** Puts a file of a group before another of its files, or last. */
const moveFile = (
  group: Group,
  { file: path, before }: { readonly file: string; readonly before?: string | undefined },
  files: readonly DisplayedFile[],
  problems: string[],
): Group => {
  const filesOf = filesOfItems(files);
  const isIn = (item: GroupItem, file: DisplayedFile) => filesOf(item).includes(file);
  const inGroup = (name: string): DisplayedFile | undefined => {
    const file = fileAt(files, name);
    if (file !== undefined && group.items.some((item) => isIn(item, file))) {
      return file;
    }
    const [, withoutLines] = /^(.+):\d+(?:-\d+)?$/.exec(name) ?? [];
    const held = filesOfGroup(group, files).map((shown) => quotePath(shown.path));
    problems.push(
      file === undefined && withoutLines !== undefined && fileAt(files, withoutLines) !== undefined
        ? `${name}: name the file by its path alone, as a file is moved with all its lines.`
        : `${name}: "${group.title}" has no changed line of this file. Its files: ${held.join(', ') || 'none'}.`,
    );
    return undefined;
  };
  const moved = inGroup(path);
  const next = before === undefined ? undefined : inGroup(before);
  if (moved === undefined || (before !== undefined && next === undefined)) {
    return group;
  }
  if (moved === next) {
    problems.push(`${path}: a file cannot be put before itself.`);
    return group;
  }
  const others = group.items.filter((item) => !isIn(item, moved));
  const at = next === undefined ? others.length : others.findIndex((item) => isIn(item, next));
  if (at === -1) {
    problems.push(`${path}: it has the same lines as ${before}, so they cannot be put apart.`);
    return group;
  }
  others.splice(at, 0, ...group.items.filter((item) => isIn(item, moved)));
  return { ...group, items: others };
};

/** The place of the group `id` in the grouping, or -1, which is a problem. */
const placeOf = (groups: readonly Group[], id: string, problems: string[]): number => {
  const index = groups.findIndex((group) => group.id === id);
  if (index === -1) {
    problems.push(
      `${id}: there is no group with this ID. stetline_get_groups returns those there are.`,
    );
  }
  return index;
};

/**
 * Adds a group to the grouping, or starts one with it (REQ-APP-GROUP-EDIT). Lines another group
 * holds move to it. Throws a `GroupingError` naming every problem.
 */
export const createGroup = (
  grouping: Grouping | null,
  input: GroupCreation,
  files: readonly DisplayedFile[],
  newId: () => string,
): Grouping => {
  const problems: string[] = [];
  const created = resolveGroup(input, files, problems, newId);
  const groups = [...(grouping?.groups ?? [])];
  const at = input.before === undefined ? groups.length : placeOf(groups, input.before, problems);
  refuseIfAny(problems);
  groups.splice(at, 0, { ...created, items: [] });
  return {
    groups: created.items.reduce<readonly Group[]>(
      (before, item) => assign(before, created.id, item, files),
      groups,
    ),
  };
};

/**
 * Changes a group of the grouping by what the patch names (REQ-APP-GROUP-EDIT): lines first, so
 * that a file just added can be put in its place. Lines another group holds move to it. Throws a
 * `GroupingError` naming every problem, so that a patch is taken whole or not at all.
 */
export const updateGroup = (
  grouping: Grouping | null,
  id: string,
  patch: GroupPatch,
  files: readonly DisplayedFile[],
): Grouping => {
  const problems: string[] = [];
  const { title, summary, addItems = [], fileOrder = [] } = patch;
  if (
    title === undefined &&
    summary === undefined &&
    addItems.length === 0 &&
    fileOrder.length === 0
  ) {
    problems.push('There is nothing to change: give a title, a summary, add_items or file_order.');
  }
  const index = placeOf(grouping?.groups ?? [], id, problems);
  const added = addItems.flatMap((item) => resolveItem(item, files, problems) ?? []);
  const groups = added.reduce<readonly Group[]>(
    (before, item) => assign(before, id, item, files),
    grouping?.groups ?? [],
  );
  const updated = groups.map((group, at) =>
    at !== index
      ? group
      : fileOrder.reduce((before, move) => moveFile(before, move, files, problems), {
          ...group,
          title: title ?? group.title,
          summary: summary ?? group.summary,
        }),
  );
  refuseIfAny(problems);
  return { groups: updated };
};

/**
 * Removes a group (REQ-APP-GROUP-EDIT): its lines are then in no group. Null when it was the last,
 * as there is then no grouping. Throws a `GroupingError` when there is no such group.
 */
export const deleteGroup = (grouping: Grouping | null, id: string): Grouping | null => {
  const groups = [...(grouping?.groups ?? [])];
  const problems: string[] = [];
  const index = placeOf(groups, id, problems);
  refuseIfAny(problems);
  groups.splice(index, 1);
  return groups.length === 0 ? null : { groups };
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

/** A run of changed lines of a file. */
export type ChangedRun = {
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

/** The runs of consecutive rows of a file that `holds` is true of. */
const runsOf = (file: DisplayedFile, holds: (row: Row) => boolean): readonly ChangedRun[] => {
  const span = (lines: readonly (number | null)[]): readonly [number, number] | null => {
    const present = lines.filter((line): line is number => line !== null);
    const first = present[0];
    const last = present.at(-1);
    return first === undefined || last === undefined ? null : [first, last];
  };
  const newLineOf = (row: Row | undefined) => (row?.kind === 'del' ? null : (row?.newLine ?? null));
  const runs: ChangedRun[] = [];
  let first = -1;
  const flush = (end: number) => {
    if (first === -1) {
      return;
    }
    const run = file.rows.slice(first, end);
    const newLines = span(run.filter((row) => row.kind === 'add').map((row) => row.newLine));
    let shown: ChangedRun['shown'] = null;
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
    if (!holds(row)) {
      flush(index);
    } else if (first === -1) {
      first = index;
    }
  });
  flush(file.rows.length);
  return runs;
};

/**
 * The runs of changed lines no group holds, file by file: consecutive changed rows, split by
 * unchanged rows, that are ungrouped (REQ-APP-GROUP-TRACK). Untrackable lines are left out: they
 * cannot be grouped (REQ-APP-UNTRACKABLE).
 */
export const ungroupedRuns = (
  grouping: Grouping | null,
  files: readonly DisplayedFile[],
): readonly ChangedRun[] => {
  const groupOf = grouping === null ? new Map<ReviewKey, number>() : groupOfKeys(grouping);
  return files.flatMap((file) => runsOf(file, (row) => isCheckable(row) && !groupOf.has(row.key)));
};

/** Changed lines that left a group for another. */
export type MovedLines = {
  /** The title of the group they were in. */
  readonly from: string;
  readonly runs: readonly ChangedRun[];
};

/** The changed lines of the diff that `left` is true of, as those that left a group; none without any. */
const linesFrom = (
  from: string,
  files: readonly DisplayedFile[],
  left: (key: ReviewKey) => boolean,
): readonly MovedLines[] => {
  const runs = files.flatMap((file) => runsOf(file, (row) => isCheckable(row) && left(row.key)));
  return runs.length === 0 ? [] : [{ from, runs }];
};

/** The changed lines of the diff that are in another group after a change of the grouping. */
export const movedLines = (
  before: Grouping | null,
  after: Grouping | null,
  files: readonly DisplayedFile[],
): readonly MovedLines[] => {
  const holders = (grouping: Grouping | null): ReadonlyMap<ReviewKey, string> =>
    new Map(
      (grouping?.groups ?? []).flatMap((group) =>
        group.items.flatMap((item) => item.keys.map((key) => [key, group.id] as const)),
      ),
    );
  const from = holders(before);
  const to = holders(after);
  return (before?.groups ?? []).flatMap(({ id, title }) =>
    linesFrom(title, files, (key) => from.get(key) === id && (to.get(key) ?? id) !== id),
  );
};

/** A group as the agent reads it (REQ-APP-GROUP-READ). */
export type ListedGroup = {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  /**
   * The changed lines of the diff it holds now, by the files' lines as they are now, in the agent's
   * order of the files: a path when it holds every trackable changed line of the file, or else runs
   * (`formatRun`). Empty when none of its lines is in the diff any more.
   */
  readonly items: readonly string[];
};

/** The groups with the lines they hold in the displayed diff (REQ-APP-GROUP-READ). */
export const listGroups = (
  grouping: Grouping,
  files: readonly DisplayedFile[],
): readonly ListedGroup[] => {
  const groupOf = groupOfKeys(grouping);
  return grouping.groups.map((group, index) => {
    const { id, title, summary } = group;
    return {
      id,
      title,
      summary,
      items: filesOfGroup(group, files).flatMap((file) =>
        checkableKeys(file.rows).every((key) => groupOf.get(key) === index)
          ? [quotePath(file.path)]
          : runsOf(file, (row) => isCheckable(row) && groupOf.get(row.key) === index).map(
              formatRun,
            ),
      ),
    };
  });
};

/**
 * A run as the agent names lines: `path:3-5`, `path:3`; for a run that only removes lines, the
 * line a range takes it with, e.g. `path:7 (removed old lines 3-5, shown before line 7)`.
 */
export const formatRun = (run: ChangedRun): string => {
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
export const listRuns = (runs: readonly ChangedRun[]): readonly string[] => {
  const shown = runs.slice(0, MAX_LISTED_RUNS).map((run) => `- ${formatRun(run)}`);
  const more = runs.length - shown.length;
  return more > 0 ? [...shown, `- and ${more} more`] : shown;
};
