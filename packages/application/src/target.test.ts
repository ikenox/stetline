import type { Ancestry, Commit, EdgeDiff, FileDiff, SnapshotRecord } from '@kaiko/lineage';
import { observeWorkingTree, snapshotId } from '@kaiko/lineage';
import { describe, expect, test } from 'vitest';

import { DiffCache } from './diff-cache';
import type { LocalRepository } from './ports';
import { loadTarget, TargetUnavailableError } from './target';

const sha = (prefix: string) => prefix.padEnd(40, '0');
const BASE = sha('f0');
const C1 = sha('a1');
const C2 = sha('b2');
const TREE = sha('e9');

/** `a.txt` gains one line. */
const addLine: FileDiff = {
  oldPath: 'a.txt',
  newPath: 'a.txt',
  status: 'modified',
  binary: false,
  hunks: [
    {
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: 1,
      section: '',
      lines: [{ kind: 'add', text: 'new', newLine: 1 }],
    },
  ],
};

/**
 * A repository whose branch is `commits` on top of `BASE`, with a working tree written as `TREE`.
 * Every diff is empty unless `diffs` gives it by `from..to`.
 */
const setup = (
  options: {
    readonly commits?: readonly Commit[];
    readonly diffs?: Readonly<Record<string, EdgeDiff>>;
    readonly history?: readonly string[];
    /** The paths the new side's attributes mark as generated. */
    readonly generated?: readonly string[];
  } = {},
) => {
  const commits = options.commits ?? [
    { sha: C1, parents: [BASE] },
    { sha: C2, parents: [C1] },
  ];
  const head = commits.at(-1)?.sha ?? BASE;
  const history = options.history ?? [BASE, ...commits.map((commit) => commit.sha)];
  const diffCalls: string[] = [];
  const generatedCalls: (readonly [string, readonly string[]])[] = [];
  const records: SnapshotRecord[] = [];
  const local: LocalRepository = {
    root: () => Promise.resolve('/repo'),
    branch: () => Promise.resolve('feature'),
    head: () => Promise.resolve(head),
    mainline: () => Promise.resolve(sha('99')),
    mergeBase: () => Promise.resolve(BASE),
    commits: () => Promise.resolve(commits),
    snapshot: () => Promise.resolve(TREE),
    snapshotDiffers: (tree) => Promise.resolve(tree !== TREE),
    retain: () => Promise.resolve(),
    release: () => Promise.resolve(),
    diff: (from, to) => {
      diffCalls.push(`${from}..${to}`);
      return Promise.resolve(options.diffs?.[`${from}..${to}`] ?? { kind: 'known', files: [] });
    },
    ancestry: (a, b): Promise<Ancestry> => {
      const left = history.indexOf(a);
      const right = history.indexOf(b);
      if (left === -1 || right === -1) {
        return Promise.resolve('diverged');
      }
      return Promise.resolve(
        left === right ? 'identical' : left < right ? 'ancestor' : 'descendant',
      );
    },
    hasCommit: () => Promise.resolve(true),
    readFile: () => Promise.resolve({ kind: 'missing' }),
    generated: (revision, paths) => {
      generatedCalls.push([revision, paths]);
      return Promise.resolve(new Set(paths.filter((path) => options.generated?.includes(path))));
    },
  };
  const store = {
    snapshots: () => Promise.resolve([...records]),
    observeSnapshot: (_worktree: string, ref: { tree: string; head: string }, now: number) => {
      const observation = observeWorkingTree(records, ref);
      if (observation.kind === 'same') {
        return Promise.resolve({ snapshot: observation.snapshot, added: false });
      }
      const record = { ...ref, seq: records.length, observedAt: now };
      records.push(record);
      return Promise.resolve({ snapshot: record, added: true });
    },
  };
  return { deps: { local, store }, records, diffCalls, generatedCalls, head };
};

describe('loadTarget', () => {
  test('shows the uncommitted changes from HEAD to a snapshot recorded for this display', async () => {
    const { deps, records } = setup({
      diffs: { [`${C2}..${TREE}`]: { kind: 'known', files: [addLine] } },
    });
    const loaded = await loadTarget(deps, { kind: 'local', mode: 'head' }, 10);
    expect(records).toEqual([{ tree: TREE, head: C2, seq: 0, observedAt: 10 }]);
    expect(loaded.worktree).toBe('/repo');
    expect(loaded.label).toBe('the uncommitted changes of the working tree');
    expect(loaded.ends).toEqual({ old: C2, new: snapshotId({ tree: TREE, head: C2 }) });
    expect(loaded.revisions).toEqual({ old: C2, new: TREE });
    expect(loaded.files.map((file) => file.path)).toEqual(['a.txt']);
    expect(loaded.files[0]?.rows[0]?.key).not.toBeNull();
    expect(loaded.untrackableReason).toBeUndefined();
    expect(loaded.violations).toEqual([]);
  });

  test('REQ-APP-GENERATED: asks the new side which displayed files are generated', async () => {
    const deleted: FileDiff = { ...addLine, oldPath: 'gone.txt', newPath: null, status: 'deleted' };
    const { deps, generatedCalls } = setup({
      diffs: { [`${C2}..${TREE}`]: { kind: 'known', files: [addLine, deleted] } },
      generated: ['gone.txt'],
    });
    const loaded = await loadTarget(deps, { kind: 'local', mode: 'head' }, 10);
    expect(generatedCalls).toEqual([[TREE, ['a.txt', 'gone.txt']]]);
    expect(loaded.generated).toEqual(new Set(['gone.txt']));
  });

  test('shows the changes of the branch from the merge-base with the mainline', async () => {
    const { deps } = setup();
    const loaded = await loadTarget(deps, { kind: 'local', mode: 'mainline' }, 10);
    expect(loaded.label).toBe('the changes of the current branch, including uncommitted changes');
    expect(loaded.ends).toEqual({ old: BASE, new: snapshotId({ tree: TREE, head: C2 }) });
    expect(loaded.revisions).toEqual({ old: BASE, new: TREE });
  });

  test('shows one commit, given by a SHA prefix in any case, without recording a snapshot', async () => {
    const { deps, records } = setup();
    const loaded = await loadTarget(deps, { kind: 'commits', from: 'B2', to: 'b2' }, 10);
    expect(loaded.label).toBe('commit b200000');
    expect(loaded.ends).toEqual({ old: C1, new: C2 });
    expect(loaded.revisions).toEqual({ old: C1, new: C2 });
    expect(records).toEqual([]);
  });

  test('shows a range of commits', async () => {
    const { deps } = setup();
    const loaded = await loadTarget(deps, { kind: 'commits', from: 'a1', to: 'b2' }, 10);
    expect(loaded.label).toBe('commits a100000..b200000');
    expect(loaded.ends).toEqual({ old: BASE, new: C2 });
  });

  test('rejects a prefix that matches several commits of the branch', async () => {
    const { deps } = setup({
      commits: [
        { sha: sha('ab1'), parents: [BASE] },
        { sha: sha('ab2'), parents: [sha('ab1')] },
      ],
    });
    await expect(loadTarget(deps, { kind: 'commits', from: 'ab', to: 'ab2' }, 10)).rejects.toThrow(
      new TargetUnavailableError('ab matches several commits of the current branch'),
    );
  });

  test('rejects a commit that is not on the branch', async () => {
    const { deps } = setup();
    await expect(loadTarget(deps, { kind: 'commits', from: 'f0', to: 'b2' }, 10)).rejects.toThrow(
      new TargetUnavailableError('f0 is not a commit of the current branch since the mainline'),
    );
  });

  test('rejects a range that starts at a root commit', async () => {
    const root = sha('c3');
    const { deps } = setup({ commits: [{ sha: root, parents: [] }] });
    await expect(loadTarget(deps, { kind: 'commits', from: 'c3', to: 'c3' }, 10)).rejects.toThrow(
      new TargetUnavailableError(`commit ${root} has no parent`),
    );
  });

  test('rejects a target whose displayed diff is not available', async () => {
    const { deps } = setup({
      diffs: { [`${C1}..${C2}`]: { kind: 'unknown', reason: 'too large' } },
    });
    await expect(loadTarget(deps, { kind: 'commits', from: 'b2', to: 'b2' }, 10)).rejects.toThrow(
      new TargetUnavailableError(`the diff of ${C1}..${C2} is not available: too large`),
    );
  });

  test('makes every line untrackable when the base commits are not on one line of history', async () => {
    const outside = sha('d4');
    const { deps } = setup({
      commits: [
        { sha: C1, parents: [BASE] },
        { sha: C2, parents: [C1, outside] },
      ],
      history: [BASE, C1, C2],
      diffs: { [`${BASE}..${C2}`]: { kind: 'known', files: [addLine] } },
    });
    const loaded = await loadTarget(deps, { kind: 'commits', from: 'a1', to: 'b2' }, 10);
    expect(loaded.untrackableReason).toContain('are not on one line of history');
    expect(loaded.files[0]?.rows[0]).toMatchObject({ key: null, trackable: false });
  });

  test('computes the diff of each edge once across loads that share a cache', async () => {
    const { deps, diffCalls } = setup();
    const withCache = { ...deps, diffCache: new DiffCache() };
    await loadTarget(withCache, { kind: 'commits', from: 'a1', to: 'b2' }, 10);
    const first = diffCalls.length;
    await loadTarget(withCache, { kind: 'commits', from: 'a1', to: 'b2' }, 20);
    // Only the displayed diff is computed again.
    expect(diffCalls.length - first).toBe(1);
  });
});
