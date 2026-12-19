import type { LocalRepository, PullRequest, PullRequests } from './ports';
import type { TargetPlace } from './target';

const LOCAL_BRANCH = 'refs/heads/';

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
 * pull requests cannot be looked up.
 */
export const pullRequestOf = async (
  local: LocalRepository,
  pullRequests: PullRequests,
  target: TargetPlace,
  base: string,
): Promise<PullRequest | null> => {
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
  return newestFirst.find((pr) => pr.state === 'open') ?? newestFirst[0] ?? null;
};
