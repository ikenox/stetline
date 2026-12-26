import { targetOfPullRequest } from '@stetline/application';
import type { TargetSpec } from '@stetline/application';
import { GitRepository } from '@stetline/git';
import { GhPullRequests } from '@stetline/github';

import { nodeCommandRunner } from './node-command-runner';

/** A pull request to take the target and the base from. */
export type FromPullRequest = {
  readonly number: number;
  /** Whether to take its branch as it is on the remote, rather than locally. */
  readonly remote: boolean;
};

/**
 * Where to open the target of a pull request of the repository of `cwd`, on GitHub, and what to
 * show there (REQ-APP-TARGET-FROM-PR). Throws when the pull request does not give one.
 */
export const findPullRequestTarget = async (
  cwd: string,
  from: FromPullRequest,
): Promise<{ readonly dir: string; readonly spec: TargetSpec }> => {
  const { worktree, spec } = await targetOfPullRequest(
    new GitRepository(nodeCommandRunner, cwd),
    new GhPullRequests(nodeCommandRunner, cwd),
    from.number,
    from.remote,
  );
  return { dir: worktree ?? cwd, spec };
};
