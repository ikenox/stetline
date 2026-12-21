import type { Group, Grouping } from '@kaiko/api';

/**
 * What the grouped view shows down the page (REQ-WEB-GROUP), one after another, each by a key that
 * names the same thing in every load, so that a file kept from one load to the next stays the same
 * element of the page (REQ-WEB-FOLLOW):
 *
 * - `g:<path>`: the header of a group, by its place in the tree (`0`, `0.1`, ...);
 * - `f:<file>`: a file's diff, under the first group that has lines in it;
 * - `e:<leaf>:<file>`: a note under a later group that the file, shown above, has lines in it too;
 * - `u`: the header of the changed lines in no group;
 * - `r`: the header of the files without changed lines.
 */
export type GroupedEntry =
  | {
      readonly kind: 'group';
      readonly group: Group;
      /** The titles of the groups it is in, outermost first. */
      readonly parents: readonly string[];
    }
  | { readonly kind: 'file'; readonly file: number; readonly leaf: number | null }
  | {
      readonly kind: 'elsewhere';
      readonly file: number;
      /** The leaf group whose section the file is shown in. */
      readonly shownIn: number;
    }
  | { readonly kind: 'ungrouped' }
  | { readonly kind: 'rest' };

/**
 * The entries of the grouped view, by key, in the order they are shown: the groups depth first,
 * each leaf followed by the files it has lines in; then the files with lines in no group; then the
 * files without changed lines. A file is shown once, where it first comes.
 */
export const groupedEntries = (
  grouping: Grouping,
  fileCount: number,
): ReadonlyMap<string, GroupedEntry> => {
  const entries = new Map<string, GroupedEntry>();
  const shownIn = new Map<number, number | null>();
  const visit = (group: Group, place: string, parents: readonly string[]) => {
    entries.set(`g:${place}`, { kind: 'group', group, parents });
    group.groups.forEach((child, index) =>
      visit(child, `${place}.${index}`, [...parents, group.title]),
    );
    const { leaf } = group;
    if (leaf === null) {
      return;
    }
    for (const { file } of group.files) {
      const shown = shownIn.get(file);
      if (shown === undefined) {
        shownIn.set(file, leaf);
        entries.set(`f:${file}`, { kind: 'file', file, leaf });
      } else if (shown !== null) {
        entries.set(`e:${leaf}:${file}`, { kind: 'elsewhere', file, shownIn: shown });
      }
    }
  };
  grouping.groups.forEach((group, index) => visit(group, `${index}`, []));
  const left = grouping.ungrouped.filter(({ file }) => !shownIn.has(file));
  if (grouping.ungrouped.length > 0) {
    entries.set('u', { kind: 'ungrouped' });
  }
  for (const { file } of left) {
    shownIn.set(file, null);
    entries.set(`f:${file}`, { kind: 'file', file, leaf: null });
  }
  const rest = Array.from({ length: fileCount }, (_, file) => file).filter(
    (file) => !shownIn.has(file),
  );
  if (rest.length > 0) {
    entries.set('r', { kind: 'rest' });
  }
  for (const file of rest) {
    entries.set(`f:${file}`, { kind: 'file', file, leaf: null });
  }
  return entries;
};

/** The titles of the leaf groups, by their number. */
export const leafTitles = (grouping: Grouping): readonly string[] => {
  const titles: string[] = [];
  const visit = (group: Group) => {
    if (group.leaf !== null) {
      titles[group.leaf] = group.title;
    }
    group.groups.forEach(visit);
  };
  grouping.groups.forEach(visit);
  return titles;
};

/**
 * The group of each changed row of a file: the leaf group's number, or null for a row in no group;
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
