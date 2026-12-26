import { buildDisplay } from '@stetline/lineage';
import { buildGraph } from '@stetline/lineage';
import { displayedDiff } from '@stetline/lineage';
import { BirthResolver } from '@stetline/lineage';
import type { FileDiff, Graph } from '@stetline/lineage';
import type { DisplayedFile, InvariantViolation } from '@stetline/lineage';
import type { Commit } from '@stetline/lineage';
import type { Target } from '@stetline/lineage';
import type { EdgeDiff } from '@stetline/lineage';

import { DiffCache } from './diff-cache';
import type { LocalRepository } from './ports';
import { recordSnapshot } from './snapshot';
import type { SnapshotDependencies } from './snapshot';

/**
 * What to review: a target against a base (REQ-APP-TARGET-WORKTREE, REQ-APP-TARGET-BRANCH,
 * REQ-APP-BASE). Names are kept as given and resolved again at each load (REQ-APP-REF-RELOAD).
 */
export type TargetSpec = {
  /** A name git resolves to a commit; the mainline when absent. */
  readonly base?: string;
  readonly target: TargetChoice;
  /**
   * The root of the working tree the agent session works in, when known. A comment's message names
   * where the target is only when it is not this working tree (REQ-APP-COMMENT-FORMAT).
   */
  readonly home?: string;
};

export type TargetChoice =
  /** The working tree of the repository, with its uncommitted changes. */
  | { readonly kind: 'worktree' }
  /** A branch, local or remote-tracking, up to its tip; named as git names refs. */
  | { readonly kind: 'branch'; readonly name: string };

/** The target as loaded: where it is, for showing it and for the comment messages. */
export type TargetPlace =
  | {
      readonly kind: 'worktree';
      /** The root of the working tree. */
      readonly worktree: string;
      /** The branch checked out in the working tree, or null when HEAD is detached. */
      readonly branch: string | null;
      /** The commit of HEAD. */
      readonly commit: string;
      /**
       * Whether the snapshot displayed differs from HEAD: there are uncommitted changes, untracked
       * files included.
       */
      readonly uncommitted: boolean;
      /** Whether HEAD has commits not pushed to its branch on the remote. */
      readonly unpushed: boolean;
    }
  | {
      readonly kind: 'branch';
      /** The root of the working tree the repository was opened from. */
      readonly repository: string;
      /** The branch's name without the prefix of its kind, e.g. `origin/feature`. */
      readonly branch: string;
      /** The full name of the ref, e.g. `refs/remotes/origin/feature`. */
      readonly ref: string;
      /** The tip of the branch. */
      readonly commit: string;
      /** Whether a local branch has commits not pushed to it on the remote. */
      readonly unpushed: boolean;
    };

export class TargetUnavailableError extends Error {
  override readonly name = 'TargetUnavailableError';
}

export type TargetDependencies = {
  readonly store: SnapshotDependencies['store'];
  readonly local: LocalRepository;
  /** Caches edge diffs between sessions. */
  readonly diffCache?: DiffCache;
};

/** A target as displayed: its diff with the review key of every change line. */
export type LoadedTarget = {
  /** The root of the working tree the repository was opened from, which owns snapshots. */
  readonly worktree: string;
  /** The workspace the target belongs to, which owns comments (REQ-APP-WORKSPACE). */
  readonly workspace: string;
  readonly target: TargetPlace;
  /** The base: its name as given (or the mainline's), and the commit it stands for. */
  readonly base: { readonly name: string; readonly commit: string };
  readonly label: string;
  /** The state ids of the old (O) and new (T) sides of the displayed diff. */
  readonly ends: { readonly old: string; readonly new: string };
  /** The objects (commits or trees) the displayed diff is between, by full name. */
  readonly revisions: { readonly old: string; readonly new: string };
  readonly files: readonly DisplayedFile[];
  /** The paths of the files the new side's attributes mark as generated (REQ-APP-GENERATED). */
  readonly generated: ReadonlySet<string>;
  readonly violations: readonly InvariantViolation[];
  readonly untrackableReason: string | undefined;
  /** What the target was loaded from, to tell whether it moved since (`targetMoved`). */
  readonly loadedFrom: LoadedFrom;
};

/**
 * What a target was loaded from: while it stays the same, loading the target again shows the
 * same. The review state and the comments are Stetline's own data, and are not in it.
 */
export type LoadedFrom = {
  /** The commit the base stood for. */
  readonly base: string;
  /** The tip of the target: HEAD of the working tree, or the branch's commit. */
  readonly head: string;
  /** The branch checked out in the working tree (null when detached), for a working tree. */
  readonly branch: string | null;
  /** Whether the target had commits not pushed. */
  readonly unpushed: boolean;
  /** The tree of the snapshot of the working tree, for a working tree. */
  readonly tree: string | null;
};

/**
 * Whether what `spec` was loaded from (`from`) moved, so that loading it again would show
 * something else (REQ-SERVER-WATCH): the base or the branch now stands for another commit, or the
 * working tree's branch, HEAD or contents changed, or its commits were pushed. A target that cannot be loaded now has moved.
 * Nothing is written or recorded (REQ-APP-OBSERVE records only what is displayed): the contents
 * are compared with the snapshot without writing another.
 */
export const targetMoved = async (
  local: LocalRepository,
  spec: TargetSpec,
  from: LoadedFrom,
): Promise<boolean> => {
  // Asked all at once: each is a run of git, which mostly takes its start.
  const { target } = spec;
  try {
    const [base, moved] = await Promise.all([
      resolveBase(local, spec.base),
      target.kind === 'branch'
        ? local
            .root()
            .then((root) => resolveBranch(local, root, target.name))
            .then((branch) => branch.commit !== from.head || branch.unpushed !== from.unpushed)
        : workingTreeMoved(local, from),
    ]);
    return base.commit !== from.base || moved;
  } catch (error) {
    if (error instanceof TargetUnavailableError) {
      return true;
    }
    throw error;
  }
};

/** Whether the working tree's branch, HEAD, contents or unpushed commits are not as in `from`. */
const workingTreeMoved = async (local: LocalRepository, from: LoadedFrom): Promise<boolean> => {
  const [branch, head, unpushed, differs] = await Promise.all([
    local.branch(),
    local.head(),
    unpushedOf(local, from.branch, from.head),
    from.tree !== null && local.snapshotDiffers(from.tree),
  ]);
  return branch !== from.branch || head !== from.head || unpushed !== from.unpushed || differs;
};

const LOCAL_BRANCH = 'refs/heads/';
const REMOTE_BRANCH = 'refs/remotes/';

/**
 * The workspace of a target (REQ-APP-WORKSPACE): the full name of its branch, or the working tree
 * when HEAD is detached there.
 */
export const workspaceOf = (place: TargetPlace): string => {
  if (place.kind === 'branch') {
    return place.ref;
  }
  return place.branch === null ? `worktree:${place.worktree}` : `${LOCAL_BRANCH}${place.branch}`;
};

/** Whether a working tree's HEAD has commits not pushed; false when it is detached. */
const unpushedOf = async (
  local: LocalRepository,
  branch: string | null,
  head: string,
): Promise<boolean> => branch !== null && local.unpushed(`${LOCAL_BRANCH}${branch}`, head);

/** The base given by name, or the mainline (REQ-APP-BASE, REQ-APP-BASE-UNKNOWN). */
const resolveBase = async (
  local: LocalRepository,
  name: string | undefined,
): Promise<{ readonly name: string; readonly commit: string }> => {
  if (name === undefined) {
    return local.mainline();
  }
  const commit = await local.commit(name);
  if (commit.kind === 'ambiguous') {
    throw new TargetUnavailableError(
      `the base ${name} matches several refs; name it in full, e.g. heads/${name}, tags/${name} or remotes/${name}`,
    );
  }
  if (commit.kind === 'missing') {
    throw new TargetUnavailableError(`the base ${name} is not a commit`);
  }
  return { name, commit: commit.sha };
};

/** The branch named by `name`, as git names refs (REQ-APP-TARGET-UNKNOWN). */
const resolveBranch = async (
  local: LocalRepository,
  repository: string,
  name: string,
): Promise<TargetPlace & { readonly kind: 'branch' }> => {
  const lookup = await local.ref(name);
  if (lookup.kind === 'ambiguous') {
    throw new TargetUnavailableError(
      `the branch name ${name} is ambiguous; name the ref in full, e.g. heads/${name} or remotes/${name}`,
    );
  }
  if (lookup.kind !== 'ref') {
    throw new TargetUnavailableError(`${name} is not a branch`);
  }
  const { ref } = lookup;
  const prefix = [LOCAL_BRANCH, REMOTE_BRANCH].find((kind) => ref.startsWith(kind));
  const commit = await local.commit(ref);
  if (prefix === undefined || commit.kind !== 'commit') {
    throw new TargetUnavailableError(`${name} is not a branch, but ${ref}`);
  }
  return {
    kind: 'branch',
    repository,
    branch: ref.slice(prefix.length),
    ref,
    commit: commit.sha,
    unpushed: await local.unpushed(ref, commit.sha),
  };
};

/**
 * Loads a target against its base, recording a snapshot when it displays the working tree. The
 * tracking graph is the target's commits since it diverged from the base.
 */
export const loadTarget = async (
  deps: TargetDependencies,
  spec: TargetSpec,
  now: number,
): Promise<LoadedTarget> => {
  const { local } = deps;
  const cache = deps.diffCache ?? new DiffCache();
  const diff = (from: string, to: string) => cache.get(from, to, () => local.diff(from, to));
  // What does not wait for another is asked at once: each is a run of git, which mostly takes its
  // start.
  const [worktree, base] = await Promise.all([local.root(), resolveBase(local, spec.base)]);

  let place: TargetPlace;
  let head: string;
  let target: Target;
  let label: string;
  let tree: string | null = null;
  if (spec.target.kind === 'worktree') {
    const [at, branch, taken] = await Promise.all([local.head(), local.branch(), local.snapshot()]);
    head = at;
    tree = taken;
    const [changed, unpushed, snapshot] = await Promise.all([
      diff(head, tree),
      unpushedOf(local, branch, head),
      recordSnapshot(deps, worktree, { tree, head }, now),
    ]);
    const uncommitted = knownDiff(changed, `${head}..${tree}`).length > 0;
    place = { kind: 'worktree', worktree, branch, commit: head, uncommitted, unpushed };
    target = { kind: 'working-tree', snapshot };
    label = `the changes of the working tree against ${base.name}, including uncommitted changes`;
  } else {
    const branch = await resolveBranch(local, worktree, spec.target.name);
    place = branch;
    head = branch.commit;
    target = { kind: 'commit', sha: head };
    label = `the changes of branch ${branch.branch} against ${base.name}`;
  }
  const mergeBase = await local.mergeBase(base.commit, head);
  if (mergeBase === null) {
    throw new TargetUnavailableError(
      `the base ${base.name} has no common ancestor with the target`,
    );
  }
  const { old, newTree, newState } = displayedDiff(target, mergeBase);
  const [commits, displayed]: readonly [readonly Commit[], EdgeDiff] = await Promise.all([
    local.commits(mergeBase, head),
    // Not cached: it is large, and another at each edit.
    local.diff(old, newTree),
  ]);

  const graph = await buildGraph({
    commits,
    displayOld: old,
    snapshots: await deps.store.snapshots(worktree),
    ...(target.kind === 'working-tree' ? { displaySnapshot: target.snapshot } : {}),
    ancestry: (a, b) => local.ancestry(a, b),
    commitDiff: diff,
    localDiff: diff,
    hasLocalCommit: () => Promise.resolve(true),
  });
  const display = knownDiff(displayed, `${old}..${newTree}`);
  const loaded = finish({
    worktree,
    workspace: workspaceOf(place),
    target: place,
    base,
    label,
    ends: { old, new: newState },
    revisions: { old, new: newTree },
    display,
    graph,
    loadedFrom: {
      base: base.commit,
      head,
      branch: place.kind === 'worktree' ? place.branch : null,
      unpushed: place.unpushed,
      tree,
    },
  });
  return {
    ...loaded,
    generated: await local.generated(
      newTree,
      loaded.files.map((file) => file.path),
    ),
  };
};

const knownDiff = (diff: EdgeDiff, what: string): readonly FileDiff[] => {
  if (diff.kind === 'unknown') {
    throw new TargetUnavailableError(`the diff of ${what} is not available: ${diff.reason}`);
  }
  return diff.files;
};

const finish = (
  params: Omit<LoadedTarget, 'files' | 'generated' | 'violations' | 'untrackableReason'> & {
    readonly display: readonly FileDiff[];
    readonly graph: Graph;
  },
): Omit<LoadedTarget, 'generated'> => {
  const { display, graph, ...rest } = params;
  const untrackableReason = graph.kind === 'precondition-failed' ? graph.reason : undefined;
  const resolver = new BirthResolver(graph.kind === 'ok' ? graph.nodes : []);
  const { files, violations } = buildDisplay(display, resolver, params.ends, {
    untrackable: untrackableReason !== undefined,
  });
  return { ...rest, files, violations, untrackableReason };
};
