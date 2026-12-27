import type { Group, Grouping } from '@stetline/api';

/**
 * Where a part of a file is shown in the grouped view (REQ-WEB-GROUP): under a group, by its
 * number; under the lines in no group (`null`); or whole, among the other files (`rest`): those
 * without changed lines to group, such as a binary change, a change of mode only or a move.
 */
export type Place = number | null | 'rest';

/** The key of a place, as section keys and element IDs spell it. */
export const placeKey = (place: Place): string =>
  place === null ? 'u' : place === 'rest' ? 'r' : `g${place}`;

/**
 * What the grouped view shows down the page (REQ-WEB-GROUP), one after another, each by a key that
 * names the same thing in every load, so that a section kept from one load to the next stays the
 * same element of the page (REQ-WEB-FOLLOW):
 *
 * - `g:<group>`: the header of a group, by its number;
 * - `f:<file>:<place>`: the part of a file shown under a group (its lines of that group), under
 *   the lines in no group, or whole among the other files;
 * - `u`: the header of the changed lines in no group;
 * - `r`: the header of the other files.
 */
export type GroupedEntry =
  | { readonly kind: 'group'; readonly group: Group; readonly index: number }
  | { readonly kind: 'file'; readonly file: number; readonly place: Place }
  | { readonly kind: 'ungrouped' }
  | { readonly kind: 'rest' };

/**
 * The entries of the grouped view, by key, in the order they are shown: each group followed by
 * the files it has lines in, in the agent's order; then the files with lines in no group; then
 * the other files. A file with lines in several places is shown in each. A group without lines in
 * the diff is left out, and the others keep their numbers.
 */
export const groupedEntries = (
  grouping: Grouping,
  fileCount: number,
): ReadonlyMap<string, GroupedEntry> => {
  const entries = new Map<string, GroupedEntry>();
  const placed = new Set<number>();
  const add = (file: number, place: Place) => {
    placed.add(file);
    entries.set(`f:${file}:${placeKey(place)}`, { kind: 'file', file, place });
  };
  grouping.groups.forEach((group, index) => {
    if (group.files.length === 0) {
      return;
    }
    entries.set(`g:${index}`, { kind: 'group', group, index });
    for (const { file } of group.files) {
      add(file, index);
    }
  });
  if (grouping.ungrouped.length > 0) {
    entries.set('u', { kind: 'ungrouped' });
  }
  for (const { file } of grouping.ungrouped) {
    add(file, null);
  }
  const rest = Array.from({ length: fileCount }, (_, file) => file).filter(
    (file) => !placed.has(file),
  );
  if (rest.length > 0) {
    entries.set('r', { kind: 'rest' });
  }
  for (const file of rest) {
    add(file, 'rest');
  }
  return entries;
};

/**
 * The group of each changed row of a file: the group's number, or null for a row in no group;
 * undefined for an unchanged row.
 */
export const rowGroups = (grouping: Grouping, file: number): ReadonlyMap<number, number | null> => {
  const groups = new Map<number, number | null>();
  for (const run of grouping.runs[file] ?? []) {
    for (let row = run.first; row <= run.last; row++) {
      groups.set(row, run.group);
    }
  }
  return groups;
};

/**
 * Rows `first ..= last` of a file split into the runs of rows `owns` keeps, so that a mark covers
 * only those: a click under a group toggles none of another group's lines (REQ-WEB-GROUP).
 */
export const ownRuns = (
  first: number,
  last: number,
  owns: (row: number) => boolean,
): readonly { readonly first: number; readonly last: number }[] => {
  const runs: { first: number; last: number }[] = [];
  for (let row = first; row <= last; row++) {
    if (!owns(row)) {
      continue;
    }
    const before = runs.at(-1);
    if (before !== undefined && before.last === row - 1) {
      before.last = row;
    } else {
      runs.push({ first: row, last: row });
    }
  }
  return runs;
};
