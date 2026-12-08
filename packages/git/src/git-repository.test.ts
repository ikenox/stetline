import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { GitFixture, lines } from '../test-support/git-fixture';
import { nodeRunner } from '../test-support/node-runner';
import { GitRepository } from './git-repository';

let repo: GitFixture;
let git: GitRepository;

beforeEach(() => {
  repo = new GitFixture();
  git = new GitRepository(nodeRunner, repo.dir);
});

afterEach(() => {
  repo.dispose();
});

describe('GitRepository', () => {
  test('the data directory is under the common git directory, shared by working trees', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    const common = repo.git('rev-parse', '--path-format=absolute', '--git-common-dir');
    expect(await git.dataDirectory()).toBe(`${common}/kaiko`);
    const other = `${repo.dir}-worktree`;
    repo.git('worktree', 'add', '--quiet', '-b', 'other', other);
    try {
      expect(await new GitRepository(nodeRunner, other).dataDirectory()).toBe(`${common}/kaiko`);
    } finally {
      repo.git('worktree', 'remove', '--force', other);
    }
  });

  test('root and head', async () => {
    const sha = repo.commit('one', { 'a.ts': ['a'] });
    expect(await git.head()).toBe(sha);
    expect(await git.root()).toBe(repo.git('rev-parse', '--show-toplevel'));
  });

  test('branch names the checked-out branch, or null on a detached HEAD', async () => {
    const sha = repo.commit('one', { 'a.ts': ['a'] });
    repo.git('checkout', '--quiet', '-b', 'feature');
    expect(await git.branch()).toBe('feature');
    repo.git('checkout', '--quiet', '--detach', sha);
    expect(await git.branch()).toBeNull();
  });

  test('commits lists commits with their parents from the oldest', async () => {
    const base = repo.commit('base', { 'a.ts': ['a'] });
    const one = repo.commit('one', { 'a.ts': ['b'] });
    const two = repo.commit('two', { 'a.ts': ['c'] });
    expect(await git.commits(base, two)).toEqual([
      { sha: one, parents: [base] },
      { sha: two, parents: [one] },
    ]);
    expect(await git.commits(two, two)).toEqual([]);
  });

  test('diff detects renames', async () => {
    const one = repo.commit('one', { 'old.ts': lines('l', 20) });
    const two = repo.commit('two', { 'old.ts': null, 'new.ts': [...lines('l', 20), 'extra'] });
    const diff = await git.diff(one, two);
    expect(diff.kind === 'known' && diff.files[0]).toMatchObject({
      oldPath: 'old.ts',
      newPath: 'new.ts',
      status: 'renamed',
    });
  });

  test('diff is unknown for a missing object', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    expect((await git.diff('0000000000000000000000000000000000000000', 'HEAD')).kind).toBe(
      'unknown',
    );
  });

  test('ancestry', async () => {
    const base = repo.commit('base', { 'a.ts': ['a'] });
    const left = repo.commit('left', { 'a.ts': ['l'] });
    repo.git('checkout', '--quiet', '-b', 'other', base);
    const right = repo.commit('right', { 'a.ts': ['r'] });
    expect(await git.ancestry(base, left)).toBe('ancestor');
    expect(await git.ancestry(left, base)).toBe('descendant');
    expect(await git.ancestry(left, left)).toBe('identical');
    expect(await git.ancestry(left, right)).toBe('diverged');
  });

  test('hasCommit', async () => {
    const sha = repo.commit('one', { 'a.ts': ['a'] });
    expect(await git.hasCommit(sha)).toBe(true);
    expect(await git.hasCommit('1111111111111111111111111111111111111111')).toBe(false);
  });

  test('equal contents give the same tree', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    repo.write({ 'a.ts': ['x'] });
    const first = await git.snapshot();
    expect(await git.snapshot()).toBe(first);
  });
});
