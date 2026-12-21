import type { Group, Grouping } from '@kaiko/api';

/**
 * What the grouped view shows down the page (REQ-WEB-GROUP), one after another, each by a key that
 * names the same thing in every load, so that a file kept from one load to the next stays the same
 * element of the page (REQ-WEB-FOLLOW):
 *
 * - `g:<group>`: the header of a group, by its number;
 * - `f:<file>`: a file's diff, under the first group that has lines in it;
 * - `e:<group>:<file>`: a note under a later group that the file, shown above, has lines in it too;
 * - `u`: the header of the changed lines in no group;
 * - `r`: the header of the files without changed lines.
 */
export type GroupedEntry =
  | { readonly kind: 'group'; readonly group: Group; readonly index: number }
  | { readonly kind: 'file'; readonly file: number; readonly group: number | null }
  | {
      readonly kind: 'elsewhere';
      readonly file: number;
      /** The group whose section the file is shown in. */
      readonly shownIn: number;
    }
  | { readonly kind: 'ungrouped' }
  | { readonly kind: 'rest' };

/**
 * The entries of the grouped view, by key, in the order they are shown: the groups in order, each
 * followed by the files it has lines in; then the files with lines in no group; then the files
 * without changed lines. A file is shown once, where it first comes.
 */
export const groupedEntries = (
  grouping: Grouping,
  fileCount: number,
): ReadonlyMap<string, GroupedEntry> => {
  const entries = new Map<string, GroupedEntry>();
  const shownIn = new Map<number, number | null>();
  grouping.groups.forEach((group, index) => {
    entries.set(`g:${index}`, { kind: 'group', group, index });
    for (const { file } of group.files) {
      const shown = shownIn.get(file);
      if (shown === undefined) {
        shownIn.set(file, index);
        entries.set(`f:${file}`, { kind: 'file', file, group: index });
      } else if (shown !== null) {
        entries.set(`e:${index}:${file}`, { kind: 'elsewhere', file, shownIn: shown });
      }
    }
  });
  const left = grouping.ungrouped.filter(({ file }) => !shownIn.has(file));
  if (grouping.ungrouped.length > 0) {
    entries.set('u', { kind: 'ungrouped' });
  }
  for (const { file } of left) {
    shownIn.set(file, null);
    entries.set(`f:${file}`, { kind: 'file', file, group: null });
  }
  const rest = Array.from({ length: fileCount }, (_, file) => file).filter(
    (file) => !shownIn.has(file),
  );
  if (rest.length > 0) {
    entries.set('r', { kind: 'rest' });
  }
  for (const file of rest) {
    entries.set(`f:${file}`, { kind: 'file', file, group: null });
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
