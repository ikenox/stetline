import type { DisplayedFile, Row } from '@stetline/lineage';
import { describe, expect, test } from 'vitest';

import {
  createGroup,
  deleteGroup,
  filesOfGroup,
  formatRun,
  groupOfKeys,
  GroupingError,
  groupProgress,
  listGroups,
  listRuns,
  movedLines,
  placeRows,
  resolveGrouping,
  ungroupedRuns,
  updateGroup,
} from './grouping';
import type { Group, GroupCreation, GroupInput, Grouping, GroupPatch } from './grouping';

const row = (
  kind: Row['kind'],
  key: string | null,
  oldLine: number | null,
  newLine: number | null,
): Row => ({
  kind,
  text: `${kind}:${key}`,
  oldLine,
  newLine,
  key: kind === 'context' ? null : key,
  anchor: key,
  trackable: key !== null,
});

const makeFile = (path: string, rows: Row[], status: DisplayedFile['status'] = 'modified') => ({
  oldPath: status === 'added' ? null : path,
  newPath: status === 'deleted' ? null : path,
  path,
  status,
  binary: false,
  modeChange: null,
  oldBlob: null,
  newBlob: null,
  hunks: [{ oldStart: 1, newStart: 1, section: '', firstRow: 0, rowCount: rows.length }],
  rows,
});

// a.ts: 1 unchanged, 2 replaced, 3 unchanged, 4-5 added, 6 unchanged
const a = makeFile('src/a.ts', [
  row('context', 'c1', 1, 1),
  row('del', 'd2', 2, null),
  row('add', 'a2', null, 2),
  row('context', 'c3', 3, 3),
  row('add', 'a4', null, 4),
  row('add', 'a5', null, 5),
  row('context', 'c6', 4, 6),
]);
const b = makeFile('src/b.ts', [row('add', 'b1', null, 1), row('add', null, null, 2)], 'added');
const gone = makeFile('src/gone.ts', [row('del', 'g1', 1, null)], 'deleted');
const files = [a, b, gone];

/** Posts a grouping whose groups get the IDs g1, g2 and so on. */
const post = (groups: readonly GroupInput[], shown: readonly DisplayedFile[]): Grouping => {
  let count = 0;
  return resolveGrouping(groups, shown, () => `g${++count}`).grouping;
};

const must = <T>(value: T | undefined): T => {
  if (value === undefined) {
    throw new Error('missing');
  }
  return value;
};

const leaf = (title: string, items: string[]): GroupInput => ({ title, summary: '', items });

describe('resolveGrouping', () => {
  test('REQ-APP-GROUP-RESOLVE: a file names its changed lines, a range those of its new-side lines and the removed lines between', () => {
    const grouping = post(
      [
        { title: 'Core', summary: 'why', items: ['src/a.ts:2-3'] },
        leaf('Rest', ['src/a.ts:4', 'src/gone.ts']),
        leaf('New', ['src/b.ts']),
      ],
      files,
    );
    expect(grouping.groups.map((group) => group.items)).toEqual([
      // The line removed in its place is shown before it, and goes with it.
      [{ path: 'src/a.ts', keys: ['d2', 'a2'] }],
      [
        { path: 'src/a.ts', keys: ['a4'] },
        { path: 'src/gone.ts', keys: ['g1'] },
      ],
      // An untrackable line has no key: it joins no group.
      [{ path: 'src/b.ts', keys: ['b1'] }],
    ]);
    expect(grouping.groups[0]?.summary).toBe('why');
  });

  test('REQ-APP-GROUP-RESOLVE: a range takes the removed lines inside it and right before it', () => {
    const grouping = post([leaf('All', ['src/a.ts:2'])], files);
    expect(grouping.groups[0]?.items).toEqual([{ path: 'src/a.ts', keys: ['d2', 'a2'] }]);
  });

  test('REQ-APP-GROUP-RESOLVE: a range that ends the file takes the removed lines after it', () => {
    const tail = makeFile('t.ts', [
      row('context', 'c1', 1, 1),
      row('add', 'a2', null, 2),
      row('context', 'c3', 2, 3),
      row('del', 'd3', 3, null),
      row('del', 'd4', 4, null),
    ]);
    const grouping = post([leaf('Tail', ['t.ts:1-3'])], [tail]);
    expect(grouping.groups[0]?.items).toEqual([{ path: 't.ts', keys: ['a2', 'd3', 'd4'] }]);
  });

  test('REQ-APP-GROUP-RESOLVE: a path is the file that has it now before the one that had it', () => {
    const movedAway = { ...makeFile('a.ts', [row('add', 'x', null, 1)]), oldPath: 'b.ts' };
    const movedIn = { ...makeFile('b.ts', [row('add', 'y', null, 1)]), oldPath: 'c.ts' };
    const grouping = post([leaf('B', ['b.ts:1'])], [movedAway, movedIn]);
    expect(grouping.groups[0]?.items).toEqual([{ path: 'b.ts', keys: ['y'] }]);
  });

  test('REQ-APP-GROUP-RESOLVE: an item whose changed lines are all untrackable is refused', () => {
    expect(() => post([leaf('B', ['src/b.ts:2'])], files)).toThrow('cannot be tracked');
  });

  test('REQ-APP-GROUP-RESOLVE: a path with a colon is a path when the diff has it', () => {
    const odd = makeFile('a:1', [row('add', 'x', null, 1)], 'added');
    const grouping = post([leaf('Odd', ['a:1'])], [odd]);
    expect(grouping.groups[0]?.items).toEqual([{ path: 'a:1', keys: ['x'] }]);
  });

  test('REQ-APP-GROUP-RESOLVE: names every problem and takes nothing', () => {
    const problems = (() => {
      try {
        post(
          [
            leaf('One', ['src/a.ts', 'missing.ts', 'src/a.ts:1', 'src/a.ts:5-4']),
            leaf('Two', ['src/a.ts:4-5', 'src/gone.ts:1']),
            leaf('Empty', []),
          ],
          files,
        );
      } catch (error) {
        return error instanceof GroupingError ? error.problems : [];
      }
      return [];
    })();
    expect(problems).toEqual([
      'missing.ts: missing.ts is not a changed file of the diff.',
      'src/a.ts:1: the lines hold no changed line of the diff (name a removed file by its path alone).',
      'src/a.ts:5-4: lines 5-4 are not a range.',
      'src/gone.ts:1: the lines hold no changed line of the diff (name a removed file by its path alone).',
      'Empty: the group is empty.',
    ]);
  });

  test('REQ-APP-GROUP-RESOLVE: a grouping without groups is refused', () => {
    expect(() => post([], files)).toThrow(GroupingError);
  });

  test('REQ-APP-GROUP-RESOLVE: a line named twice in one group is in it once', () => {
    const { groups } = post([leaf('One', ['src/a.ts:2', 'src/a.ts'])], files);
    expect(groups[0]?.items.map((item) => item.keys)).toEqual([
      ['d2', 'a2'],
      ['a4', 'a5'],
    ]);
  });

  test('REQ-APP-GROUP-RESOLVE: a line named for several groups is in the last, and is told', () => {
    const { grouping, moved } = resolveGrouping(
      [leaf('One', ['src/a.ts']), leaf('Two', ['src/a.ts:4']), leaf('Three', ['src/a.ts:4-5'])],
      files,
      () => 'id',
    );
    expect(grouping.groups.map((group) => group.items.flatMap((item) => item.keys))).toEqual([
      ['d2', 'a2'],
      [],
      ['a4', 'a5'],
    ]);
    expect(moved.map(({ from, runs }) => [from, ...runs.map(formatRun)])).toEqual([
      ['One', 'src/a.ts:4-5'],
      ['Two', 'src/a.ts:4'],
    ]);
  });

  test('REQ-APP-GROUP-RESOLVE: copies of a line with one key are one line, also in two files', () => {
    const copies = makeFile('x.ts', [
      row('add', 'same', null, 1),
      row('add', 'x', null, 2),
      row('add', 'same', null, 3),
    ]);
    const other = makeFile('y.ts', [row('add', 'same', null, 1)]);
    const shown = [copies, other];
    const one = post([leaf('One', ['x.ts'])], shown);
    expect(one.groups[0]?.items).toEqual([{ path: 'x.ts', keys: ['same', 'x'] }]);
    expect(ungroupedRuns(one, shown)).toEqual([]);
    expect(filesOfGroup(must(one.groups[0]), shown).map((file) => file.path)).toEqual([
      'x.ts',
      'y.ts',
    ]);
    // Posted for y.ts, that file comes first.
    const split = post([leaf('X', ['x.ts']), leaf('Y', ['y.ts'])], shown);
    expect(filesOfGroup(must(split.groups[1]), shown).map((file) => file.path)).toEqual([
      'y.ts',
      'x.ts',
    ]);
    expect(
      problemsOf(() =>
        updateGroup(split, 'g2', { fileOrder: [{ file: 'x.ts', before: 'y.ts' }] }, shown),
      ),
    ).toEqual(['x.ts: it has the same lines as y.ts, so they cannot be put apart.']);
  });
});

const posted = post([leaf('Core', ['src/a.ts:2']), leaf('Gone', ['src/gone.ts'])], files);

const problemsOf = (change: () => unknown): readonly string[] => {
  try {
    change();
  } catch (error) {
    return error instanceof GroupingError ? error.problems : [];
  }
  return [];
};

describe('createGroup', () => {
  const create = (input: GroupCreation, grouping: Grouping | null = posted): Grouping =>
    createGroup(grouping, input, files, () => 'new');

  test('REQ-APP-GROUP-EDIT: adds a group last, or before another', () => {
    const ids = (grouping: Grouping) => grouping.groups.map((group) => group.id);
    expect(ids(create(leaf('B', ['src/b.ts'])))).toEqual(['g1', 'g2', 'new']);
    const before = create({ ...leaf('B', ['src/b.ts']), before: 'g2' });
    expect(ids(before)).toEqual(['g1', 'new', 'g2']);
    expect(before.groups[1]).toEqual({
      id: 'new',
      title: 'B',
      summary: '',
      items: [{ path: 'src/b.ts', keys: ['b1'] }],
    });
  });

  test('REQ-APP-GROUP-EDIT: takes the lines named out of the groups that held them', () => {
    const { groups } = create(leaf('All of a', ['src/a.ts']));
    expect(groups.map((group) => group.items)).toEqual([
      [],
      posted.groups[1]?.items,
      [{ path: 'src/a.ts', keys: ['d2', 'a2', 'a4', 'a5'] }],
    ]);
  });

  test('REQ-APP-GROUP-EDIT: starts a grouping when there is none', () => {
    expect(create(leaf('B', ['src/b.ts']), null).groups.map((group) => group.id)).toEqual(['new']);
  });

  test('REQ-APP-GROUP-EDIT: names every problem', () => {
    expect(problemsOf(() => create({ ...leaf('X', ['missing.ts']), before: 'old' }))).toEqual([
      'missing.ts: missing.ts is not a changed file of the diff.',
      'old: there is no group with this ID. stetline_get_groups returns those there are.',
    ]);
    expect(problemsOf(() => create(leaf('X', [])))).toEqual(['X: the group is empty.']);
  });
});

describe('updateGroup', () => {
  const update = (id: string, patch: GroupPatch, shown: readonly DisplayedFile[] = files) =>
    updateGroup(posted, id, patch, shown).groups;
  const paths = (group: Group | undefined) =>
    group === undefined ? [] : filesOfGroup(group, files).map((file) => file.path);

  test('REQ-APP-GROUP-EDIT: changes only what is named', () => {
    expect(update('g1', { title: 'Center' })).toEqual([
      { ...posted.groups[0], title: 'Center' },
      posted.groups[1],
    ]);
    expect(update('g1', { summary: 'why' })[0]).toEqual({ ...posted.groups[0], summary: 'why' });
  });

  test('REQ-APP-GROUP-EDIT: puts lines in a group: ungrouped ones, those of another group, and those it has', () => {
    expect(update('g1', { addItems: ['src/a.ts:4'] })[0]?.items).toEqual([
      { path: 'src/a.ts', keys: ['d2', 'a2'] },
      { path: 'src/a.ts', keys: ['a4'] },
    ]);
    const moved = update('g2', { addItems: ['src/a.ts:2'] });
    expect(moved.map((group) => group.items)).toEqual([
      [],
      [
        { path: 'src/gone.ts', keys: ['g1'] },
        { path: 'src/a.ts', keys: ['d2', 'a2'] },
      ],
    ]);
    expect(update('g1', { addItems: ['src/a.ts:2'] })).toEqual(posted.groups);
  });

  test('REQ-APP-GROUP-EDIT: a file new to the group goes last, one it has keeps its place', () => {
    const [group] = update('g1', { addItems: ['src/b.ts', 'src/a.ts:4'] });
    expect(paths(group)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(group?.items.map((item) => item.path)).toEqual(['src/a.ts', 'src/a.ts', 'src/b.ts']);
  });

  test('REQ-APP-GROUP-EDIT: moves files before another or last, one after the other, those just added too', () => {
    const addItems = ['src/b.ts', 'src/gone.ts'];
    const order = (fileOrder: GroupPatch['fileOrder']) =>
      paths(update('g1', { addItems, fileOrder })[0]);
    expect(order([{ file: 'src/gone.ts', before: 'src/a.ts' }])).toEqual([
      'src/gone.ts',
      'src/a.ts',
      'src/b.ts',
    ]);
    expect(order([{ file: 'src/a.ts' }])).toEqual(['src/b.ts', 'src/gone.ts', 'src/a.ts']);
    expect(
      order([
        { file: 'src/b.ts', before: 'src/a.ts' },
        { file: 'src/gone.ts', before: 'src/b.ts' },
      ]),
    ).toEqual(['src/gone.ts', 'src/b.ts', 'src/a.ts']);
  });

  test('REQ-APP-GROUP-EDIT: keeps a group with no line left in the diff, as it was', () => {
    expect(update('g1', { summary: 's' }, [a, b])[1]).toEqual(posted.groups[1]);
  });

  test('REQ-APP-GROUP-EDIT: names every problem and changes nothing', () => {
    expect(
      problemsOf(() =>
        update('g1', {
          addItems: ['missing.ts', 'src/a.ts:1'],
          fileOrder: [
            { file: 'src/b.ts', before: 'src/a.ts' },
            { file: 'src/a.ts', before: 'nowhere.ts' },
            { file: 'src/a.ts', before: 'src/a.ts' },
          ],
        }),
      ),
    ).toEqual([
      'missing.ts: missing.ts is not a changed file of the diff.',
      'src/a.ts:1: the lines hold no changed line of the diff (name a removed file by its path alone).',
      'src/b.ts: "Core" has no changed line of this file. Its files: src/a.ts.',
      'nowhere.ts: "Core" has no changed line of this file. Its files: src/a.ts.',
      'src/a.ts: a file cannot be put before itself.',
    ]);
    const unknown = [
      'old: there is no group with this ID. stetline_get_groups returns those there are.',
    ];
    expect(problemsOf(() => update('old', { title: 'x' }))).toEqual(unknown);
    expect(problemsOf(() => updateGroup(null, 'old', { title: 'x' }, files))).toEqual(unknown);
    const nothing = [
      'There is nothing to change: give a title, a summary, add_items or file_order.',
    ];
    expect(problemsOf(() => update('g1', {}))).toEqual(nothing);
    expect(problemsOf(() => update('g1', { addItems: [], fileOrder: [] }))).toEqual(nothing);
    expect(problemsOf(() => update('g1', { fileOrder: [{ file: 'src/a.ts:2' }] }))).toEqual([
      'src/a.ts:2: name the file by its path alone, as a file is moved with all its lines.',
    ]);
  });
});

describe('deleteGroup', () => {
  test('REQ-APP-GROUP-EDIT: removes a group, and the grouping with the last', () => {
    const left = deleteGroup(posted, 'g1');
    expect(left?.groups).toEqual([posted.groups[1]]);
    expect(deleteGroup(left, 'g2')).toBeNull();
    expect(problemsOf(() => deleteGroup(posted, 'old'))).toHaveLength(1);
    expect(problemsOf(() => deleteGroup(null, 'g1'))).toHaveLength(1);
  });
});

describe('movedLines', () => {
  test('REQ-APP-GROUP-EDIT: tells the lines that went from one group to another, not those added or left out', () => {
    const { groups } = updateGroup(posted, 'g1', { addItems: ['src/a.ts', 'src/gone.ts'] }, files);
    const moved = movedLines(posted, { groups }, files);
    expect(moved.map(({ from, runs }) => [from, ...runs.map(formatRun)])).toEqual([
      ['Gone', 'src/gone.ts (removed old lines 1)'],
    ]);
    expect(movedLines(posted, deleteGroup(posted, 'g1'), files)).toEqual([]);
    expect(movedLines(null, posted, files)).toEqual([]);
  });
});

describe('listGroups', () => {
  test('REQ-APP-GROUP-READ: names the lines each group holds as they are now, a whole file by its path', () => {
    const grouping = post(
      [
        { title: 'Core', summary: 'why', items: ['src/b.ts', 'src/a.ts:2', 'src/a.ts:4'] },
        leaf('Gone', ['src/gone.ts']),
      ],
      files,
    );
    // A line was written at the top of a.ts since, and gone.ts is not in the diff any more.
    const later = makeFile('src/a.ts', [
      row('add', 'top', null, 1),
      row('context', 'c1', 1, 2),
      row('del', 'd2', 2, null),
      row('add', 'a2', null, 3),
      row('context', 'c3', 3, 4),
      row('add', 'a4', null, 5),
      row('add', 'a5', null, 6),
    ]);
    expect(listGroups(grouping, [later, b])).toEqual([
      { id: 'g1', title: 'Core', summary: 'why', items: ['src/b.ts', 'src/a.ts:3', 'src/a.ts:5'] },
      { id: 'g2', title: 'Gone', summary: '', items: [] },
    ]);
  });
});

describe('placeRows', () => {
  test('REQ-APP-GROUP-TRACK: a changed line is in the group that holds its key, any other is ungrouped', () => {
    const grouping = post([leaf('Core', ['src/a.ts:2']), leaf('B', ['src/b.ts'])], files);
    const groupOf = groupOfKeys(grouping);
    expect(placeRows(groupOf, a)).toEqual([undefined, 0, 0, undefined, null, null, undefined]);
    expect(placeRows(groupOf, b)).toEqual([1, null]);
  });

  test('REQ-APP-GROUP-TRACK: a line written later between lines of a group is ungrouped', () => {
    const grouping = post([leaf('All', ['src/a.ts'])], files);
    const later = makeFile('src/a.ts', [
      row('add', 'a4', null, 4),
      row('add', 'new', null, 5),
      row('add', 'a5', null, 6),
    ]);
    expect(placeRows(groupOfKeys(grouping), later)).toEqual([0, null, 0]);
  });
});

describe('groupProgress', () => {
  test('counts the reviewed and trackable changed lines of each group in a file', () => {
    const grouping = post([leaf('One', ['src/a.ts:1-2']), leaf('Two', ['src/a.ts:4-5'])], files);
    const progress = groupProgress(
      groupOfKeys(grouping),
      new Map([
        ['a2', 'user'],
        ['a4', 'agent'],
      ] as const),
      a,
    );
    expect([...progress]).toEqual([
      [0, { reviewed: 1, total: 2 }],
      [1, { reviewed: 1, total: 2 }],
    ]);
  });
});

describe('ungroupedRuns', () => {
  test('REQ-APP-GROUP-RESOLVE: lists the runs of trackable changed lines no group holds', () => {
    const grouping = post([leaf('Core', ['src/a.ts:2'])], files);
    expect(ungroupedRuns(grouping, files).map(formatRun)).toEqual([
      'src/a.ts:4-5',
      // The untrackable line of b.ts is left out: it cannot be grouped.
      'src/b.ts:1',
      'src/gone.ts (removed old lines 1)',
    ]);
  });

  test('REQ-APP-GROUP-REQUEST: names a run that only removes lines by the line a range takes it with', () => {
    const middle = makeFile('m.ts', [
      row('context', 'c1', 1, 1),
      row('del', 'd2', 2, null),
      row('del', 'd3', 3, null),
      row('context', 'c4', 4, 2),
      row('del', 'd5', 5, null),
    ]);
    expect(ungroupedRuns(null, [middle]).map(formatRun)).toEqual([
      'm.ts:2 (removed old lines 2-3, shown before line 2)',
      'm.ts:2 (removed old lines 5, shown after line 2, the last)',
    ]);
  });

  test('without a grouping, every changed line is ungrouped', () => {
    expect(ungroupedRuns(null, [gone]).map(formatRun)).toEqual([
      'src/gone.ts (removed old lines 1)',
    ]);
  });
});

describe('listRuns', () => {
  test('lists at most 50 runs and counts the rest', () => {
    const runs = Array.from({ length: 52 }, (_, index) => ({
      path: 'a.ts',
      newLines: [index + 1, index + 1] as const,
      oldLines: null,
      shown: null,
    }));
    const listed = listRuns(runs);
    expect(listed).toHaveLength(51);
    expect(listed.at(-2)).toBe('- a.ts:50');
    expect(listed.at(-1)).toBe('- and 2 more');
  });
});
