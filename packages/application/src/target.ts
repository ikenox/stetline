import type { FileDiff, Graph } from '@kaiko/lineage';
import type { DisplayedFile, InvariantViolation } from '@kaiko/lineage';
import { buildDisplay } from '@kaiko/lineage';
import type { Commit } from '@kaiko/lineage';
import { buildGraph } from '@kaiko/lineage';
import type { Target } from '@kaiko/lineage';
import { displayedDiff } from '@kaiko/lineage';
import type { EdgeDiff } from '@kaiko/lineage';
import { BirthResolver } from '@kaiko/lineage';

import { DiffCache } from './diff-cache';
import type { LocalRepository } from './ports';
import type { SnapshotDependencies } from './snapshot';
import { recordSnapshot } from './snapshot';

/** What to review (REQ-APP-TARGET-LOCAL-HEAD, REQ-APP-TARGET-LOCAL-MAINLINE, REQ-APP-TARGET-COMMITS). */
export type TargetSpec =
  /** The working tree against HEAD, or the branch and the working tree against the mainline. */
  | { readonly kind: 'local'; readonly mode: 'head' | 'mainline' }
  /** Commits `from ..= to` of the current branch, given by their SHAs or SHA prefixes. */
  | { readonly kind: 'commits'; readonly from: string; readonly to: string };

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
  /** The working tree's root, which owns comments and snapshots. */
  readonly worktree: string;
  /** The branch checked out in the working tree, or null when HEAD is detached. */
  readonly branch: string | null;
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
  /**
   * The fingerprint of the working tree's state the target was loaded from, for local changes
   * (`workspaceFingerprint`). Null for commits, which do not change.
   */
  readonly fingerprint: string | null;
};

/**
 * The fingerprint of a working tree's state: everything a target of local changes is loaded from
 * (the branch checked out, HEAD, the base of the branch on the mainline, and the contents of the
 * working tree), as one string. Two states with the same fingerprint show the same target, so
 * comparing fingerprints tells whether the target is to be loaded again. The review state and
 * the comments are Kaiko's own data, not the working tree's, and are not in it.
 */
const fingerprintOf = (state: {
  readonly branch: string | null;
  readonly head: string;
  readonly base: string;
  readonly tree: string;
}): string => JSON.stringify([state.branch, state.head, state.base, state.tree]);

/**
 * The fingerprint of the working tree's state now. Its contents are written as a tree but not
 * recorded as a snapshot (REQ-APP-OBSERVE records only what is displayed).
 */
export const workspaceFingerprint = async (local: LocalRepository): Promise<string> => {
  const branch = await local.branch();
  const head = await local.head();
  const base = await local.mergeBase(await local.mainline(), head);
  return fingerprintOf({ branch, head, base, tree: await local.snapshot() });
};

/**
 * Loads a target, recording a snapshot when it displays the working tree. Every target of a
 * repository shares one tracking graph: the commits of the current branch since the mainline, so
 * that the review state is shared between the views (REQ-APP-SHARE-RANGE).
 */
export const loadTarget = async (
  deps: TargetDependencies,
  spec: TargetSpec,
  now: number,
): Promise<LoadedTarget> => {
  const { local } = deps;
  const worktree = await local.root();
  const branch = await local.branch();
  const head = await local.head();
  const base = await local.mergeBase(await local.mainline(), head);
  const commits: readonly Commit[] = await local.commits(base, head);

  let target: Target;
  let label: string;
  let fingerprint: string | null = null;
  if (spec.kind === 'local') {
    const tree = await local.snapshot();
    fingerprint = fingerprintOf({ branch, head, base, tree });
    const snapshot = await recordSnapshot(deps, worktree, { tree, head }, now);
    target = { kind: 'working-tree', against: spec.mode, snapshot };
    label =
      spec.mode === 'head'
        ? 'the uncommitted changes of the working tree'
        : 'the changes of the current branch, including uncommitted changes';
  } else {
    const from = commitByPrefix(commits, spec.from);
    const to = commitByPrefix(commits, spec.to);
    target = { kind: 'commits', from, to };
    label =
      from.sha === to.sha
        ? `commit ${short(from.sha)}`
        : `commits ${short(from.sha)}..${short(to.sha)}`;
  }
  const ends = displayedDiff(target, { head, base });
  if (ends.kind === 'unavailable') {
    throw new TargetUnavailableError(ends.reason);
  }
  const { old, newTree, newState } = ends.diff;

  const cache = deps.diffCache ?? new DiffCache();
  const diff = (from: string, to: string) => cache.get(from, to, () => local.diff(from, to));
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
  const display = knownDiff(await local.diff(old, newTree), `${old}..${newTree}`);
  const loaded = finish({
    worktree,
    branch,
    label,
    ends: { old, new: newState },
    revisions: { old, new: newTree },
    display,
    graph,
  });
  return {
    ...loaded,
    fingerprint,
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

const short = (sha: string) => sha.slice(0, 7);

/** The one commit of the current branch whose SHA starts with `prefix`. */
const commitByPrefix = (commits: readonly Commit[], prefix: string): Commit => {
  const matches = commits.filter((commit) => commit.sha.startsWith(prefix.toLowerCase()));
  const [match] = matches;
  if (match === undefined || matches.length > 1) {
    throw new TargetUnavailableError(
      matches.length > 1
        ? `${prefix} matches several commits of the current branch`
        : `${prefix} is not a commit of the current branch since the mainline`,
    );
  }
  return match;
};

const finish = (params: {
  readonly worktree: string;
  readonly branch: string | null;
  readonly label: string;
  readonly ends: { readonly old: string; readonly new: string };
  readonly revisions: { readonly old: string; readonly new: string };
  readonly display: readonly FileDiff[];
  readonly graph: Graph;
}): Omit<LoadedTarget, 'generated' | 'fingerprint'> => {
  const untrackableReason =
    params.graph.kind === 'precondition-failed' ? params.graph.reason : undefined;
  const resolver = new BirthResolver(params.graph.kind === 'ok' ? params.graph.nodes : []);
  const { files, violations } = buildDisplay(params.display, resolver, params.ends, {
    untrackable: untrackableReason !== undefined,
  });
  return {
    worktree: params.worktree,
    branch: params.branch,
    label: params.label,
    ends: params.ends,
    revisions: params.revisions,
    files,
    violations,
    untrackableReason,
  };
};
