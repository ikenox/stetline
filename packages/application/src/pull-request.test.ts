import { describe, expect, test } from 'vitest';

import type { LocalRepository, PullRequest, PullRequests, RefLookup } from './ports';
import { pullRequestOf } from './pull-request';
import type { TargetPlace } from './target';

const pr = (number: number, state: PullRequest['state']): PullRequest => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/o/r/pull/${number}`,
  state,
});

/**
 * A repository whose only working methods are `ref` and `remoteBranch`, from tables: a ref not in
 * `remote` has no name on a remote.
 */
const repository = (
  refs: Readonly<Record<string, RefLookup>>,
  remote: Readonly<Record<string, string>> = {},
): LocalRepository => {
  const unused = () => Promise.reject(new Error('not used'));
  return {
    root: unused,
    branch: unused,
    head: unused,
    mainline: unused,
    commit: unused,
    ref: (name) => Promise.resolve(refs[name] ?? { kind: 'missing' }),
    unpushed: unused,
    remoteBranch: (ref) => Promise.resolve(remote[ref] ?? null),
    mergeBase: unused,
    commits: unused,
    snapshot: unused,
    snapshotDiffers: unused,
    retain: unused,
    release: unused,
    diff: unused,
    ancestry: unused,
    hasCommit: unused,
    readBlob: unused,
    generated: unused,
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
  };
  return { asked, pullRequests };
};

const worktree = (branch: string | null): TargetPlace => ({
  kind: 'worktree',
  worktree: '/repo',
  branch,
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
    expect(await pullRequestOf(local, pullRequests, worktree('feature'), 'origin/main')).toEqual(
      pr(7, 'open'),
    );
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
    const failing: PullRequests = { find: () => Promise.reject(new Error('gh is not there')) };
    await expect(pullRequestOf(local, failing, worktree('feature'), 'origin/main')).rejects.toThrow(
      'gh is not there',
    );
  });
});
