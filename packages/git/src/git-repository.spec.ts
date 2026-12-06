import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { GitFixture, lines } from '../test-support/git-fixture';
import { nodeRunner } from '../test-support/node-runner';
import { GitRepository, MainlineUnknownError, snapshotRef } from './git-repository';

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
  test('root and head', async () => {
    const sha = repo.commit('one', { 'a.ts': ['a'] });
    expect(await git.head()).toBe(sha);
    expect(await git.root()).toBe(repo.git('rev-parse', '--show-toplevel'));
  });

  test('REQ-GIT-MAINLINE: mainline is the remote default branch', async () => {
    const sha = repo.commit('one', { 'a.ts': ['a'] });
    repo.setMainline(sha);
    expect(await git.mainline()).toBe(sha);
  });

  test('REQ-GIT-MAINLINE: mainline prefers kaiko.mainline from the configuration', async () => {
    const first = repo.commit('one', { 'a.ts': ['a'] });
    repo.setMainline(repo.commit('two', { 'a.ts': ['b'] }));
    repo.git('branch', 'trunk', first);
    repo.git('config', 'kaiko.mainline', 'trunk');
    expect(await git.mainline()).toBe(first);
  });

  test('REQ-GIT-MAINLINE: mainline is never guessed when unknown', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    await expect(git.mainline()).rejects.toThrow(MainlineUnknownError);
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

  test('REQ-GIT-DIFF: diff parses git output regardless of the user configuration', async () => {
    const one = repo.commit('one', { 'a.ts': lines('a', 3) });
    repo.git('config', 'diff.noprefix', 'true');
    repo.git('config', 'diff.mnemonicPrefix', 'true');
    const two = repo.commit('two', { 'a.ts': ['a1', 'A2', 'a3'], 'b c.ts': ['x'] });
    const diff = await git.diff(one, two);
    expect(diff.kind === 'known' && diff.files.map((file) => [file.oldPath, file.newPath])).toEqual(
      [
        ['a.ts', 'a.ts'],
        [null, 'b c.ts'],
      ],
    );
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

  test('REQ-GIT-READ-ONLY: writes the working tree with untracked files and leaves the index alone', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    repo.write({ 'a.ts': ['changed'], 'untracked.ts': ['u'] });
    const statusBefore = repo.git('status', '--porcelain');
    const tree = await git.snapshot();
    expect(repo.git('ls-tree', '--name-only', tree).split('\n')).toEqual(['a.ts', 'untracked.ts']);
    expect(repo.git('show', `${tree}:a.ts`)).toBe('changed');
    expect(repo.git('status', '--porcelain')).toBe(statusBefore);
  });

  test('REQ-GIT-UNTRACKED: does not include ignored files', async () => {
    repo.commit('one', { '.gitignore': ['ignored.ts'] });
    repo.write({ 'ignored.ts': ['secret'] });
    const tree = await git.snapshot();
    expect(repo.git('ls-tree', '--name-only', tree)).toBe('.gitignore');
  });

  test('equal contents give the same tree', async () => {
    repo.commit('one', { 'a.ts': ['a'] });
    repo.write({ 'a.ts': ['x'] });
    const first = await git.snapshot();
    expect(await git.snapshot()).toBe(first);
  });

  test('REQ-GIT-READ-ONLY: retains and releases a snapshot with a ref outside branches and tags', async () => {
    const head = repo.commit('one', { 'a.ts': ['a'] });
    repo.write({ 'a.ts': ['x'] });
    const tree = await git.snapshot();
    await git.retain({ tree, head });
    expect(repo.git('rev-parse', snapshotRef({ tree, head }))).toBe(tree);
    expect(snapshotRef({ tree, head }).startsWith('refs/kaiko/')).toBe(true);
    await git.release({ tree, head });
    expect(repo.git('for-each-ref', 'refs/kaiko/')).toBe('');
  });
});
