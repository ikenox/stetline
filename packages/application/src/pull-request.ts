import type { LocalRepository, PullRequest, PullRequests } from './ports';
import { TargetUnavailableError } from './target';
import type { TargetPlace, TargetSpec } from './target';

const LOCAL_BRANCH = 'refs/heads/';
const REMOTE_BRANCH = 'refs/remotes/';

/**
 * A branch's name on its remote, for a full ref (REQ-APP-PULL-REQUEST): the remote's name of it,
 * or for a local branch without an upstream on a remote, its own name. Null for a ref that is not
 * a branch, or a remote-tracking ref of no configured remote.
 */
const onRemote = async (local: LocalRepository, ref: string): Promise<string | null> =>
  (await local.remoteBranch(ref)) ??
  (ref.startsWith(LOCAL_BRANCH) ? ref.slice(LOCAL_BRANCH.length) : null);

/** The full ref of a target's branch, or null for a working tree with a detached HEAD. */
const targetRef = (target: TargetPlace): string | null => {
  if (target.kind === 'branch') {
    return target.ref;
  }
  return target.branch === null ? null : `${LOCAL_BRANCH}${target.branch}`;
};

/**
 * The pull request of a target into its base (REQ-APP-PULL-REQUEST): of those from the target's
 * branch into the base's branch, the newest open one, or else the newest one. Null when there is
 * none, when the target is a detached HEAD, or when the base is not a branch. Throws when the
 * pull requests cannot be looked up. `unpulled` is whether the target lacks commits of it
 * (REQ-APP-UNPULLED).
 */
export const pullRequestOf = async (
  local: LocalRepository,
  pullRequests: PullRequests,
  target: TargetPlace,
  base: string,
): Promise<(PullRequest & { readonly unpulled: boolean }) | null> => {
  const ref = targetRef(target);
  const baseRef = await local.ref(base);
  if (ref === null || baseRef.kind !== 'ref') {
    return null;
  }
  const [head, into] = await Promise.all([onRemote(local, ref), onRemote(local, baseRef.ref)]);
  if (head === null || into === null) {
    return null;
  }
  const newestFirst = [...(await pullRequests.find(head, into))].sort(
    (a, b) => b.number - a.number,
  );
  const found = newestFirst.find((pr) => pr.state === 'open') ?? newestFirst[0];
  return found === undefined
    ? null
    : { ...found, unpulled: !(await holds(local, target.commit, found.commit)) };
};

/** Whether `commit`, which may not be there locally, is in the history of `tip`. */
const holds = async (local: LocalRepository, tip: string, commit: string): Promise<boolean> =>
  (await local.hasCommit(commit)) &&
  ['identical', 'ancestor'].includes(await local.ancestry(commit, tip));

/** What to review for a pull request, and where. */
export type PullRequestTarget = {
  /** The working tree to open; null when the target is a branch, of any of the repository's. */
  readonly worktree: string | null;
  readonly spec: TargetSpec;
};

/**
 * The target and the base a pull request stands for: its head branch as it is locally
 * (REQ-APP-TARGET-FROM-PR), or with `remote`, as last fetched (REQ-APP-TARGET-FROM-PR-REMOTE).
 * Throws when they are not one of each (REQ-APP-TARGET-FROM-PR-UNKNOWN).
 */
export const targetOfPullRequest = async (
  local: LocalRepository,
  pullRequests: PullRequests,
  number: number,
  remote: boolean,
): Promise<PullRequestTarget> => {
  const name = `pull request #${number}`;
  const pr = await pullRequests.branches(number).catch((error: unknown) => {
    const why = error instanceof Error ? error.message : String(error);
    throw new TargetUnavailableError(`could not look up ${name}: ${why}`);
  });
  if (pr.fromFork) {
    throw new TargetUnavailableError(`${name} is from a fork, which is not supported`);
  }
  const base = (await trackingBranch(local, pr.base, `the base of ${name}`)).slice(
    REMOTE_BRANCH.length,
  );
  if (remote) {
    const ref = await trackingBranch(local, pr.head, `the branch of ${name}`);
    const tip = await local.commit(ref);
    if (tip.kind !== 'commit' || tip.sha !== pr.commit) {
      throw new TargetUnavailableError(
        `${ref.slice(REMOTE_BRANCH.length)} is not at the last commit of ${name}; run git fetch`,
      );
    }
    return { worktree: null, spec: { base, target: { kind: 'branch', name: ref } } };
  }
  const branches = await local.localBranches(pr.head);
  const [branch] = branches;
  if (branch === undefined) {
    throw new TargetUnavailableError(
      `there is no local branch for ${pr.head}, the branch of ${name}; use the remote option to review it as it is on the remote`,
    );
  }
  if (branches.length > 1) {
    const refs = branches.map((each) => each.ref.slice(LOCAL_BRANCH.length)).join(', ');
    throw new TargetUnavailableError(
      `several local branches are for ${pr.head}, the branch of ${name}: ${refs}; give the branch or the working tree instead`,
    );
  }
  const [worktree] = branch.worktrees;
  if (worktree === undefined) {
    return { worktree: null, spec: { base, target: { kind: 'branch', name: branch.ref } } };
  }
  if (branch.worktrees.length > 1) {
    throw new TargetUnavailableError(
      `the branch of ${name} is checked out in several working trees: ${branch.worktrees.join(', ')}; give the working tree instead`,
    );
  }
  return { worktree, spec: { base, target: { kind: 'worktree' } } };
};

/** The full ref of the one remote-tracking branch of the branch `name`, which is `what`. */
const trackingBranch = async (
  local: LocalRepository,
  name: string,
  what: string,
): Promise<string> => {
  const refs = await local.trackingBranches(name);
  const [ref] = refs;
  if (ref === undefined) {
    throw new TargetUnavailableError(
      `there is no remote-tracking branch for ${name}, ${what}; run git fetch`,
    );
  }
  if (refs.length > 1) {
    const names = refs.map((each) => each.slice(REMOTE_BRANCH.length)).join(', ');
    throw new TargetUnavailableError(
      `${name}, ${what}, is on several remotes: ${names}; give the base and the branch or the working tree instead`,
    );
  }
  return ref;
};
