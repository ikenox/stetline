import { observeWorkingTree, snapshotId } from '@stetline/lineage';
import type { Ancestry, Commit, EdgeDiff, FileDiff, SnapshotRecord } from '@stetline/lineage';
import { describe, expect, test } from 'vitest';

import { DiffCache } from './diff-cache';
import type { LocalRepository, RefLookup } from './ports';
import { loadTarget, TargetUnavailableError, workspaceOf } from './target';
import type { TargetSpec } from './target';

const sha = (prefix: string) => prefix.padEnd(40, '0');
const BASE = sha('f0');
const MAINLINE = sha('99');
const TIP = sha('c3');
const C1 = sha('a1');
const C2 = sha('b2');
const TREE = sha('e9');

/** `a.txt` gains one line. */
const addLine: FileDiff = {
  oldPath: 'a.txt',
  newPath: 'a.txt',
  status: 'modified',
  binary: false,
  modeChange: null,
  oldBlob: null,
  newBlob: null,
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
    /** Commits by name, as git resolves names to commits; `ambiguous` for several refs. */
    readonly names?: Readonly<Record<string, string>>;
    /** Refs by name, as git resolves names to refs. */
    readonly refs?: Readonly<Record<string, RefLookup>>;
    /** The merge-base of a base and a head, by `base..head`; BASE when absent. */
    readonly mergeBases?: Readonly<Record<string, string | null>>;
    readonly branch?: string | null;
    /** The commits not pushed, as `ref commit`. */
    readonly unpushed?: readonly string[];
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
  const commitsCalls: string[] = [];
  const local: LocalRepository = {
    root: () => Promise.resolve('/repo'),
    branch: () => Promise.resolve(options.branch === undefined ? 'feature' : options.branch),
    head: () => Promise.resolve(head),
    mainline: () => Promise.resolve({ name: 'origin/main', commit: MAINLINE }),
    commit: (name) => {
      const sha = options.names?.[name];
      return Promise.resolve(
        sha === undefined
          ? { kind: 'missing' }
          : sha === 'ambiguous'
            ? { kind: 'ambiguous' }
            : { kind: 'commit', sha },
      );
    },
    ref: (name) => Promise.resolve(options.refs?.[name] ?? { kind: 'missing' }),
    remoteBranch: () => Promise.resolve(null),
    localBranches: () => Promise.resolve([]),
    trackingBranches: () => Promise.resolve([]),
    unpushed: (ref, commit) =>
      Promise.resolve(options.unpushed?.includes(`${ref} ${commit}`) ?? false),
    mergeBase: (a, b) => {
      const known = options.mergeBases?.[`${a}..${b}`];
      return Promise.resolve(known === undefined ? BASE : known);
    },
    commits: (from, to) => {
      commitsCalls.push(`${from}..${to}`);
      return Promise.resolve(commits);
    },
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
    readBlob: () => Promise.resolve({ kind: 'missing' }),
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
  return { deps: { local, store }, records, diffCalls, generatedCalls, commitsCalls, head };
};

const WORKTREE: TargetSpec = { target: { kind: 'worktree' } };
const branchTarget = (name: string, base?: string): TargetSpec => ({
  ...(base === undefined ? {} : { base }),
  target: { kind: 'branch', name },
});
const FEATURE: RefLookup = { kind: 'ref', ref: 'refs/remotes/origin/feature' };

describe('loadTarget', () => {
  test('REQ-APP-TARGET-WORKTREE: shows the working tree from the merge-base with the mainline to a snapshot recorded for this display', async () => {
    const { deps, records, commitsCalls } = setup({
      diffs: { [`${BASE}..${TREE}`]: { kind: 'known', files: [addLine] } },
      mergeBases: { [`${MAINLINE}..${C2}`]: BASE },
    });
    const loaded = await loadTarget(deps, WORKTREE, 10);
    expect(records).toEqual([{ tree: TREE, head: C2, seq: 0, observedAt: 10 }]);
    expect(commitsCalls).toEqual([`${BASE}..${C2}`]);
    expect(loaded.worktree).toBe('/repo');
    expect(loaded.target).toEqual({
      kind: 'worktree',
      worktree: '/repo',
      branch: 'feature',
      commit: C2,
      uncommitted: false,
      unpushed: false,
    });
    expect(loaded.workspace).toBe('refs/heads/feature');
    expect(loaded.base).toEqual({ name: 'origin/main', commit: MAINLINE });
    expect(loaded.label).toBe(
      'the changes of the working tree against origin/main, including uncommitted changes',
    );
    expect(loaded.ends).toEqual({ old: BASE, new: snapshotId({ tree: TREE, head: C2 }) });
    expect(loaded.revisions).toEqual({ old: BASE, new: TREE });
    expect(loaded.files.map((file) => file.path)).toEqual(['a.txt']);
    expect(loaded.files[0]?.rows[0]?.key).not.toBeNull();
    expect(loaded.untrackableReason).toBeUndefined();
    expect(loaded.violations).toEqual([]);
  });

  test('REQ-APP-TARGET-WORKTREE: tells whether the snapshot differs from HEAD, whatever the base', async () => {
    const { deps } = setup({ diffs: { [`${C2}..${TREE}`]: { kind: 'known', files: [addLine] } } });
    const loaded = await loadTarget(deps, WORKTREE, 10);
    expect(loaded.files).toEqual([]);
    expect(loaded.target).toMatchObject({ kind: 'worktree', uncommitted: true });
  });

  test('REQ-APP-UNPUSHED: tells whether the tip of the branch checked out, or of a branch target, is pushed', async () => {
    const unpushed = [`refs/heads/feature ${C2}`];
    const names = { 'refs/heads/feature': C2 };
    const refs: Record<string, RefLookup> = { feature: { kind: 'ref', ref: 'refs/heads/feature' } };
    const load = async (
      spec: TargetSpec,
      options: { readonly branch?: null; readonly unpushed?: readonly string[] },
    ) => (await loadTarget(setup({ names, refs, ...options }).deps, spec, 10)).target.unpushed;
    expect(await load(WORKTREE, { unpushed })).toBe(true);
    expect(await load(WORKTREE, {})).toBe(false);
    expect(await load(WORKTREE, { unpushed, branch: null })).toBe(false);
    expect(await load(branchTarget('feature'), { unpushed })).toBe(true);
    expect(await load(branchTarget('feature'), {})).toBe(false);
  });

  test('REQ-APP-TARGET-WORKTREE: rejects a working tree that cannot be compared with HEAD', async () => {
    const { deps } = setup({
      diffs: { [`${C2}..${TREE}`]: { kind: 'unknown', reason: 'too large' } },
    });
    await expect(loadTarget(deps, WORKTREE, 10)).rejects.toThrow(TargetUnavailableError);
  });

  test('REQ-APP-BASE: diffs from the merge-base with the given base, by its name', async () => {
    const { deps } = setup({ names: { HEAD: C2 }, mergeBases: { [`${C2}..${C2}`]: C2 } });
    const loaded = await loadTarget(deps, { base: 'HEAD', target: { kind: 'worktree' } }, 10);
    expect(loaded.base).toEqual({ name: 'HEAD', commit: C2 });
    expect(loaded.revisions).toEqual({ old: C2, new: TREE });
  });

  test('REQ-APP-BASE-UNKNOWN: rejects a base that is not a commit or has no common ancestor', async () => {
    const { deps } = setup({
      names: { other: sha('77') },
      mergeBases: { [`${sha('77')}..${C2}`]: null },
    });
    await expect(
      loadTarget(deps, { base: 'nothing', target: { kind: 'worktree' } }, 10),
    ).rejects.toThrow(new TargetUnavailableError('the base nothing is not a commit'));
    await expect(
      loadTarget(deps, { base: 'other', target: { kind: 'worktree' } }, 10),
    ).rejects.toThrow(
      new TargetUnavailableError('the base other has no common ancestor with the target'),
    );
  });
  test('REQ-APP-BASE-UNKNOWN: rejects a base that matches several refs, naming how to write it in full', async () => {
    const { deps } = setup({ names: { main: 'ambiguous' } });
    await expect(
      loadTarget(deps, { base: 'main', target: { kind: 'worktree' } }, 10),
    ).rejects.toThrow(
      new TargetUnavailableError(
        'the base main matches several refs; name it in full, e.g. heads/main, tags/main or remotes/main',
      ),
    );
  });

  test('REQ-APP-GENERATED: asks the new side which displayed files are generated', async () => {
    const deleted: FileDiff = { ...addLine, oldPath: 'gone.txt', newPath: null, status: 'deleted' };
    const { deps, generatedCalls } = setup({
      diffs: { [`${BASE}..${TREE}`]: { kind: 'known', files: [addLine, deleted] } },
      generated: ['gone.txt'],
    });
    const loaded = await loadTarget(deps, WORKTREE, 10);
    expect(generatedCalls).toEqual([[TREE, ['a.txt', 'gone.txt']]]);
    expect(loaded.generated).toEqual(new Set(['gone.txt']));
  });

  test('REQ-APP-TARGET-BRANCH: shows a branch from the merge-base with the base to its tip, without recording a snapshot', async () => {
    const { deps, records, commitsCalls } = setup({
      refs: { 'origin/feature': FEATURE },
      names: { 'refs/remotes/origin/feature': TIP },
      mergeBases: { [`${MAINLINE}..${TIP}`]: BASE },
    });
    const loaded = await loadTarget(deps, branchTarget('origin/feature'), 10);
    expect(records).toEqual([]);
    expect(commitsCalls).toEqual([`${BASE}..${TIP}`]);
    expect(loaded.target).toEqual({
      kind: 'branch',
      repository: '/repo',
      branch: 'origin/feature',
      ref: 'refs/remotes/origin/feature',
      commit: TIP,
      unpushed: false,
    });
    expect(loaded.workspace).toBe('refs/remotes/origin/feature');
    expect(loaded.label).toBe('the changes of branch origin/feature against origin/main');
    expect(loaded.ends).toEqual({ old: BASE, new: TIP });
    expect(loaded.revisions).toEqual({ old: BASE, new: TIP });
  });

  test('REQ-APP-TARGET-UNKNOWN: rejects a branch name that is missing, ambiguous or not a branch', async () => {
    const { deps } = setup({
      refs: {
        both: { kind: 'ambiguous' },
        [C1]: { kind: 'not-a-ref' },
        v1: { kind: 'ref', ref: 'refs/tags/v1' },
      },
      names: { 'refs/tags/v1': C1 },
    });
    await expect(loadTarget(deps, branchTarget('nothing'), 10)).rejects.toThrow(
      new TargetUnavailableError('nothing is not a branch'),
    );
    await expect(loadTarget(deps, branchTarget('both'), 10)).rejects.toThrow(
      new TargetUnavailableError(
        'the branch name both is ambiguous; name the ref in full, e.g. heads/both or remotes/both',
      ),
    );
    await expect(loadTarget(deps, branchTarget(C1), 10)).rejects.toThrow(
      new TargetUnavailableError(`${C1} is not a branch`),
    );
    await expect(loadTarget(deps, branchTarget('v1'), 10)).rejects.toThrow(
      new TargetUnavailableError('v1 is not a branch, but refs/tags/v1'),
    );
  });

  test('REQ-APP-WORKSPACE: a target belongs to its branch, or to its working tree on a detached HEAD', async () => {
    const detached = await loadTarget(setup({ branch: null }).deps, WORKTREE, 10);
    expect(detached.workspace).toBe('worktree:/repo');
    expect(
      workspaceOf({
        kind: 'worktree',
        worktree: '/repo',
        branch: 'feature',
        commit: C2,
        uncommitted: false,
        unpushed: false,
      }),
    ).toBe(
      workspaceOf({
        kind: 'branch',
        repository: '/other',
        branch: 'feature',
        ref: 'refs/heads/feature',
        commit: TIP,
        unpushed: false,
      }),
    );
  });

  test('rejects a target whose displayed diff is not available', async () => {
    const { deps } = setup({
      diffs: { [`${BASE}..${TREE}`]: { kind: 'unknown', reason: 'too large' } },
    });
    await expect(loadTarget(deps, WORKTREE, 10)).rejects.toThrow(
      new TargetUnavailableError(`the diff of ${BASE}..${TREE} is not available: too large`),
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
      diffs: { [`${BASE}..${TREE}`]: { kind: 'known', files: [addLine] } },
    });
    const loaded = await loadTarget(deps, WORKTREE, 10);
    expect(loaded.untrackableReason).toContain('are not on one line of history');
    expect(loaded.files[0]?.rows[0]).toMatchObject({ key: null, trackable: false });
  });

  test('computes the diff of each edge once across loads that share a cache', async () => {
    const { deps, diffCalls } = setup({
      refs: { 'origin/feature': FEATURE },
      names: { 'refs/remotes/origin/feature': C2 },
    });
    const withCache = { ...deps, diffCache: new DiffCache() };
    await loadTarget(withCache, branchTarget('origin/feature'), 10);
    const first = diffCalls.length;
    await loadTarget(withCache, branchTarget('origin/feature'), 20);
    // Only the displayed diff is computed again.
    expect(diffCalls.length - first).toBe(1);
  });
});
