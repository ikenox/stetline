import { describe, expect, test } from 'vitest';

import type {
  LocalBranch,
  LocalRepository,
  PullRequest,
  PullRequestBranches,
  PullRequests,
  RefLookup,
} from './ports';
import { pullRequestOf, targetOfPullRequest } from './pull-request';
import { TargetUnavailableError } from './target';
import type { TargetPlace } from './target';

const TIP = 'c'.repeat(40);
const NEWER = 'd'.repeat(40);

const pr = (number: number, state: PullRequest['state']): PullRequest => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/o/r/pull/${number}`,
  state,
  commit: TIP,
});

/**
 * A repository that has the commit `TIP` alone, and whose only other working methods are `ref` and
 * `remoteBranch`, from tables (a ref not in `remote` has no name on a remote), and those in `more`.
 */
const repository = (
  refs: Readonly<Record<string, RefLookup>>,
  remote: Readonly<Record<string, string>> = {},
  more: Partial<LocalRepository> = {},
): LocalRepository => {
  const unused = () => Promise.reject(new Error('not used'));
  return {
    root: unused,
    branch: unused,
    head: unused,
    mainline: unused,
    commit: unused,
    ref: (name) => Promise.resolve(refs[name] ?? { kind: 'missing' }),
    localBranches: unused,
    trackingBranches: unused,
    unpushed: unused,
    remoteBranch: (ref) => Promise.resolve(remote[ref] ?? null),
    mergeBase: unused,
    commits: unused,
    snapshot: unused,
    snapshotDiffers: unused,
    retain: unused,
    release: unused,
    diff: unused,
    ancestry: (a, b) => Promise.resolve(a === b ? 'identical' : 'diverged'),
    hasCommit: (sha) => Promise.resolve(sha === TIP),
    readBlob: unused,
    generated: unused,
    ...more,
  };
};

/** Pull requests from a table by `head..base`, which records what it was asked. */
const host = (table: Readonly<Record<string, readonly PullRequest[]>> = {}) => {
  const asked: string[] = [];
  const pullRequests: PullRequests = {
    find: (head, base) => {
      asked.push(`${head}..${base}`);
      return Promise.resolve(table[`${head}..${base}`] ?? []);
    },
    branches: () => Promise.reject(new Error('not used')),
  };
  return { asked, pullRequests };
};

const worktree = (branch: string | null): TargetPlace => ({
  kind: 'worktree',
  worktree: '/repo',
  branch,
  commit: TIP,
  uncommitted: false,
  unpushed: false,
});

const ORIGIN_MAIN: Readonly<Record<string, RefLookup>> = {
  'origin/main': { kind: 'ref', ref: 'refs/remotes/origin/main' },
};
const ON_REMOTE = { 'refs/remotes/origin/main': 'main' };

describe('pullRequestOf', () => {
  test('REQ-APP-PULL-REQUEST: looks up the branches by their names on the remote', async () => {
    const { asked, pullRequests } = host({ 'pushed..main': [pr(7, 'open')] });
    const local = repository(ORIGIN_MAIN, { ...ON_REMOTE, 'refs/heads/feature': 'pushed' });
    expect(await pullRequestOf(local, pullRequests, worktree('feature'), 'origin/main')).toEqual({
      ...pr(7, 'open'),
      unpulled: false,
    });
    expect(asked).toEqual(['pushed..main']);
  });

  test('REQ-APP-PULL-REQUEST: a local branch without an upstream on a remote goes by its own name', async () => {
    const { asked, pullRequests } = host();
    const local = repository({ main: { kind: 'ref', ref: 'refs/heads/main' } });
    expect(await pullRequestOf(local, pullRequests, worktree('feature'), 'main')).toBeNull();
    expect(asked).toEqual(['feature..main']);
  });

  test("REQ-APP-PULL-REQUEST: a branch target goes by its ref's name on the remote", async () => {
    const { asked, pullRequests } = host();
    const local = repository(ORIGIN_MAIN, {
      ...ON_REMOTE,
      'refs/remotes/origin/feature': 'feature',
    });
    const target: TargetPlace = {
      kind: 'branch',
      repository: '/repo',
      branch: 'origin/feature',
      ref: 'refs/remotes/origin/feature',
      commit: 'c'.repeat(40),
      unpushed: false,
    };
    await pullRequestOf(local, pullRequests, target, 'origin/main');
    expect(asked).toEqual(['feature..main']);
  });

  test('REQ-APP-PULL-REQUEST: the newest open pull request, or else the newest', async () => {
    const local = repository(ORIGIN_MAIN, ON_REMOTE);
    const find = async (found: readonly PullRequest[]) =>
      (
        await pullRequestOf(
          local,
          host({ 'feature..main': found }).pullRequests,
          worktree('feature'),
          'origin/main',
        )
      )?.number;
    expect(await find([pr(3, 'merged'), pr(1, 'open'), pr(2, 'open')])).toBe(2);
    expect(await find([pr(1, 'merged'), pr(3, 'closed'), pr(2, 'merged')])).toBe(3);
    expect(await find([])).toBeUndefined();
  });

  test('REQ-APP-PULL-REQUEST: none for a detached HEAD, or a base that is not a branch', async () => {
    const { asked, pullRequests } = host();
    const local = repository(
      {
        ...ORIGIN_MAIN,
        v1: { kind: 'ref', ref: 'refs/tags/v1' },
        HEAD: { kind: 'ref', ref: 'HEAD' },
        abc: { kind: 'not-a-ref' },
        both: { kind: 'ambiguous' },
      },
      ON_REMOTE,
    );
    expect(await pullRequestOf(local, pullRequests, worktree(null), 'origin/main')).toBeNull();
    for (const base of ['v1', 'HEAD', 'abc', 'both', 'missing']) {
      expect(await pullRequestOf(local, pullRequests, worktree('feature'), base)).toBeNull();
    }
    expect(asked).toEqual([]);
  });

  test('a failure to look the pull requests up is thrown', async () => {
    const local = repository(ORIGIN_MAIN, ON_REMOTE);
    const failing: PullRequests = {
      ...host().pullRequests,
      find: () => Promise.reject(new Error('gh is not there')),
    };
    await expect(pullRequestOf(local, failing, worktree('feature'), 'origin/main')).rejects.toThrow(
      'gh is not there',
    );
  });

  test('REQ-APP-UNPULLED: tells whether the last commit of the pull request is in the history of the target', async () => {
    const unpulled = async (commit: string, more: Partial<LocalRepository> = {}) =>
      (
        await pullRequestOf(
          repository(ORIGIN_MAIN, ON_REMOTE, more),
          host({ 'feature..main': [{ ...pr(1, 'open'), commit }] }).pullRequests,
          worktree('feature'),
          'origin/main',
        )
      )?.unpulled;
    expect(await unpulled(TIP)).toBe(false);
    // Not fetched, then fetched.
    expect(await unpulled(NEWER)).toBe(true);
    const fetched = { hasCommit: () => Promise.resolve(true) };
    for (const [ancestry, expected] of [
      ['ancestor', false],
      ['descendant', true],
      ['diverged', true],
    ] as const) {
      expect(await unpulled(NEWER, { ...fetched, ancestry: () => Promise.resolve(ancestry) })).toBe(
        expected,
      );
    }
  });
});

describe('targetOfPullRequest', () => {
  const FEATURE: LocalBranch = { ref: 'refs/heads/feature', worktrees: [] };

  /** The target of pull request 7, from `feature` into `main`, both on `origin` unless told. */
  const find = (
    options: {
      readonly remote?: boolean;
      readonly pr?: Partial<PullRequestBranches>;
      readonly branches?: readonly LocalBranch[];
      readonly tracking?: Readonly<Record<string, readonly string[]>>;
      readonly tip?: string;
    } = {},
  ) => {
    const tracking = options.tracking ?? {};
    const local = repository(
      {},
      {},
      {
        localBranches: (name) =>
          Promise.resolve(name === 'feature' ? (options.branches ?? [FEATURE]) : []),
        trackingBranches: (name) =>
          Promise.resolve(tracking[name] ?? [`refs/remotes/origin/${name}`]),
        commit: () => Promise.resolve({ kind: 'commit', sha: options.tip ?? TIP }),
      },
    );
    const pullRequests: PullRequests = {
      ...host().pullRequests,
      branches: (number) =>
        number === 7
          ? Promise.resolve({
              head: 'feature',
              base: 'main',
              commit: TIP,
              fromFork: false,
              ...options.pr,
            })
          : Promise.reject(new Error(`asked for ${number}`)),
    };
    return targetOfPullRequest(local, pullRequests, 7, options.remote ?? false);
  };

  test('REQ-APP-TARGET-FROM-PR: the working tree of the local branch, or else the branch', async () => {
    expect(await find({ branches: [{ ...FEATURE, worktrees: ['/there'] }] })).toEqual({
      worktree: '/there',
      spec: { base: 'origin/main', target: { kind: 'worktree' } },
    });
    // The local branch is taken as it is, though it is not at the last commit.
    expect(await find({ pr: { commit: NEWER } })).toEqual({
      worktree: null,
      spec: { base: 'origin/main', target: { kind: 'branch', name: 'refs/heads/feature' } },
    });
  });

  test('REQ-APP-TARGET-FROM-PR-REMOTE: the remote-tracking branch, whatever is there locally', async () => {
    expect(await find({ remote: true, branches: [{ ...FEATURE, worktrees: ['/there'] }] })).toEqual(
      {
        worktree: null,
        spec: {
          base: 'origin/main',
          target: { kind: 'branch', name: 'refs/remotes/origin/feature' },
        },
      },
    );
  });

  test('REQ-APP-TARGET-FROM-PR-UNKNOWN: says why there is not one target and one base', async () => {
    const both = (name: string) => [`refs/remotes/origin/${name}`, `refs/remotes/fork/${name}`];
    for (const [options, why] of [
      [{ pr: { fromFork: true } }, 'from a fork'],
      [{ branches: [] }, 'no local branch for feature'],
      [
        { branches: [FEATURE, { ref: 'refs/heads/other', worktrees: [] }] },
        'several local branches are for feature, the branch of pull request #7: feature, other',
      ],
      [{ branches: [{ ...FEATURE, worktrees: ['/a', '/b'] }] }, 'working trees: /a, /b'],
      [{ tracking: { main: [] } }, 'no remote-tracking branch for main'],
      [{ tracking: { main: both('main') } }, 'several remotes: origin/main, fork/main'],
      [{ remote: true, tracking: { feature: [] } }, 'run git fetch'],
      [{ remote: true, tracking: { feature: both('feature') } }, 'several remotes'],
      [{ remote: true, tip: NEWER }, 'origin/feature is not at the last commit'],
    ] as const) {
      const found = find(options);
      await expect(found).rejects.toThrow(TargetUnavailableError);
      await expect(found).rejects.toThrow(why);
    }
    await expect(
      targetOfPullRequest(
        repository({}),
        { ...host().pullRequests, branches: () => Promise.reject(new Error('gh is not there')) },
        7,
        false,
      ),
    ).rejects.toThrow('could not look up pull request #7: gh is not there');
  });
});
